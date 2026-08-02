# Database per service + CQRS no saga lab — decisões e por quê

Complementa `docs/CONTEXT.md`. Dá banco próprio a `payment-service` e
`inventory-service` (as duas partes do saga cujo estado de negócio importa) e
cria `order-projection`, o lado de leitura CQRS que materializa os 7 tópicos
do saga numa view consultável por `orderId`. `fraud-service` e `3ds-service`
continuam sem banco — são simuladores de provider sem estado de negócio
próprio.

## Por que só 2 dos 6 serviços ganham banco

`database per service` não significa "todo serviço tem um banco" — significa
"todo serviço que tem estado próprio é dono exclusivo dele". Nem todo serviço
tem estado: `fraud-service`/`3ds-service` só decidem aprovado/recusado na
hora, sem nada pra persistir. Dar banco a eles seria infra sem ganho de
aprendizado.

## Estoque real: `UPDATE ... WHERE quantity > 0` em vez de `Math.random()`

`inventory-service` trocou `Math.random() < 0.3` por um decremento condicional
atômico (`UPDATE stock SET quantity = quantity - 1 WHERE sku = $1 AND
quantity > 0`). O lock de linha do Postgres nessa instrução resolve a
concorrência sozinho — duas requisições disputando a última unidade
serializam aqui, sem precisar de `SELECT ... FOR UPDATE` nem transação
explícita. É a diferença entre simular "fora de estoque" e ter,de fato, um
estoque que se esgota.

## `order-projection`: fatos aditivos, não uma máquina de estados

Cada evento consumido faz upsert só das SUAS colunas em `order_status`
(`payment_id`/`payment_processed_at`, `inventory_failed_reason`/
`inventory_failed_at`, etc.) — nunca um campo `status` único sobrescrito a
cada mensagem. O status "atual" é **derivado na leitura**
(`order-projection/index.js`), a partir de quais colunas estão preenchidas.
Isso torna a projeção tolerante a entrega fora de ordem entre os 7 tópicos
(cada um consumido em seu próprio loop de polling, com seu próprio
`groupId`) sem exigir nenhuma garantia de ordenação entre eles.

## Idempotência: a lição que o próprio experimento forçou a aprender

Antes deste trabalho, nem `payment-service` nem `inventory-service`
persistiam nada — uma redelivery (sempre possível sob at-least-once) só
gerava log duplicado, invisível. Assim que passaram a escrever em banco, uma
redelivery virou corrupção de dado real: o mesmo `orderId` recebendo fatos de
duas execuções diferentes do handler.

Duas rodadas de correção, ambas descobertas rodando o lab de verdade, não por
inspeção de código:

1. **Guarda por `order_id` antes de processar** — `SELECT ... WHERE order_id
   = $1`; se já existe, loga `*.replayed` e retorna sem re-processar. Simples,
   mas só funciona se TODO desfecho grava uma linha.
2. **`payments` grava também as recusas** (`fraud_declined`, `3ds_declined`),
   não só `processed`. A primeira versão só gravava sucesso — uma redelivery
   de um pedido que tinha sido recusado não encontrava nada, então rodava
   fraude/3DS de novo, e como as duas são `Math.random()`, a segunda tentativa
   podia dar um resultado diferente da primeira. Só é possível dizer "esse
   pedido já foi decidido" se toda decisão (não só a favorável) for
   persistida.

Verificado sob restart real (não só teoricamente): disparar pedidos e
reiniciar `payment-service`/`inventory-service` no meio do fluxo repetidas
vezes gera dezenas de reprocessamentos genuínos (capturados nos logs como
`order.created.replayed` / `payment.processed.replayed`) e, mesmo assim, zero
`order_id` duplicado em `payments` ou `reservations` ao final.

## Gap conhecido, não corrigido aqui: bug real do Pandaproxy, não do nosso código

O mesmo teste de stress (restart no meio do fluxo) expôs um segundo problema,
oposto ao de redelivery: uma mensagem publicada em `payment.processed`
enquanto `inventory-service` estava reiniciando nunca foi consumida — o
worker novo retomou de um offset posterior ao dela, pulando-a.

Investigado até a causa raiz (não só documentado como suspeita): é um bug
**conhecido e em aberto no próprio Pandaproxy do Redpanda**, não uma falha em
`consumeTopic` — [redpanda-data/redpanda#12772](https://github.com/redpanda-data/redpanda/issues/12772)
descreve exatamente o sintoma espelhado (o de duplicação): uma nova instância
de consumidor que reconecta no mesmo `group` não respeita o offset já
commitado e volta a ler de um ponto errado. Testado manualmente contra o
broker deste lab (`POST .../offsets` com body vazio responde `204` e commita
normalmente; o endpoint de commit explícito por offset — `{"offsets":
[...]}` — nem aceita o body, retornando `422 parse error`), confirmando que o
problema está na camada do broker HTTP, não na chamada que o cliente faz.

Corrigir de verdade significaria trocar o transporte de "polling via REST
Proxy" para um cliente Kafka nativo (`kafkajs`) — o que contradiz a decisão
de design original do lab, documentada em `docs/CONTEXT.md`: rodar em Node
puro, com `http`/`fetch` nativos, sem framework escondendo a mecânica de
propagação do `trace_id`. Decisão consciente: **não mexer agora** —
idempotência (a correção que este documento já cobre acima) resolve a
duplicação, que é o caso mais comum; perda de mensagem por esse bug
específico fica registrada como limitação conhecida da stack escolhida, não
como pendência deste trabalho. Trocar de transporte, ou construir um job de
reconciliação por cima do que existe, são experimentos do próprio tamanho
deste — não um ajuste pontual.

# Fase 3 — Decisões de design e por quê

Notas de estudo complementares ao `spec_payment_microservices_project.md`. Cada item
aqui é uma decisão que valia a pena explicar em voz alta, não só codar. Ver também o
adendo em `docs/fase1-decisoes.md` sobre structured logging + request ID, que foi
implementado retroativamente como pré-requisito desta fase (o request ID vira o
`correlationId` do evento).

## Kafka vs RabbitMQ — por que RabbitMQ aqui

RabbitMQ é uma **fila clássica**: uma mensagem é consumida e desaparece da fila (modelo
"smart broker, dumb consumer" — o broker decide quem recebe o quê). Kafka é um **log
distribuído**: eventos ficam retidos por um período configurável e podem ser relidos do
zero por um novo consumidor (modelo "dumb broker, smart consumer" — o consumidor decide
de onde ler). Isso muda o que você ganha de graça: com Kafka, um consumidor novo pode
"voltar no tempo" e reprocessar o histórico inteiro; com RabbitMQ, se a fila não existia
quando o evento foi publicado, ele se foi. É por isso que a fila deste consumidor precisa
ser declarada e durável *antes* de qualquer publicação (ver seção sobre fila abaixo) — é
o RabbitMQ compensando, por configuração, o que o Kafka dá por padrão.

## Exchange topic, não fanout

O diagrama de arquitetura final da spec já mostra 3 consumidores diferentes (Fraude,
Reembolsos, Notificações) pendurados no mesmo broker. Cada um vai querer reagir a um tipo
de evento diferente (`payment.created` agora; `payment.refunded`, `payment.fraud_flagged`
depois). Um exchange **topic** com routing keys (`payment.<verbo>`) permite que cada
consumidor faça bind só na routing key que importa pra ele. Um exchange **fanout**
entregaria toda mensagem pra toda fila vinculada, sem distinção — funcionaria pra esta
fase (só existe um consumidor), mas exigiria migrar o exchange inteiro assim que a Fase 4
chegasse. Configurar o exchange certo agora não é over-engineering: é o próprio desenho
que a spec já define, só antecipado no tipo do exchange.

## Fila durável, com nome explícito, declarada antes de consumir

`notifications.payment-created` é durável (sobrevive a restart do broker) e tem nome
fixo (não é uma fila anônima/exclusiva que o RabbitMQ geraria e destruiria sozinho ao
desconectar o consumidor). Isso é o que faz o critério de pronto da fase funcionar: matar
o consumidor, publicar um evento, religar o consumidor, e ele processa o evento perdido.
Se a fila fosse anônima, ela deixaria de existir no instante em que o consumidor caísse —
e um exchange topic, sem nenhuma fila vinculada, **descarta silenciosamente** qualquer
mensagem publicada nesse meio-tempo (não existe pra onde rotear). A fila durável e
nomeada é o que dá ao RabbitMQ um lugar pra guardar a mensagem enquanto ninguém está
ouvindo.

Tanto a API (implicitamente, publicando) quanto o `notification-service` declaram o
exchange (`assertExchange`) — declaração no amqplib é idempotente, não recria se já
existe, então não importa qual serviço sobe primeiro. Só o consumidor declara e vincula a
fila, porque só ele sabe que quer receber `payment.created`.

## Mensagens persistentes (`persistent: true`)

Marca cada mensagem publicada pra ser gravada em disco pelo RabbitMQ, não só mantida em
memória. Sem isso, um restart do broker perderia mensagens ainda não entregues mesmo com
a fila durável — "fila durável" protege a *existência* da fila; "mensagem persistente"
protege o *conteúdo* dela.

## Ack manual + `prefetch(1)`

Ack automático confirmaria a mensagem no instante em que ela chega ao consumidor, antes
de qualquer processamento — se o processo morresse no meio, a mensagem já estaria
perdida (nunca reentregue, apesar de nunca ter sido processada de verdade). Ack manual
(`channel.ack` só depois que `handlePaymentCreatedEvent` retorna) é o que implementa
**at-least-once** de verdade: uma mensagem não confirmada volta pra fila e é reentregue.
É exatamente por isso que a spec exige um consumidor idempotente — não por precaução
genérica, mas porque o próprio mecanismo de confiabilidade do broker garante reentregas
ocasionais.

`channel.prefetch(1)` limita quantas mensagens não confirmadas o RabbitMQ empurra de uma
vez pra este consumidor — sem isso, um consumidor lento acumularia um monte de mensagens
"em voo" ao mesmo tempo, o que atrasa quem viria depois na fila (fair dispatch).

## `eventId` vs `correlationId` — dois IDs, dois propósitos

Fácil de confundir, então vale grifar: `eventId` identifica **esta mensagem específica**
(o consumidor usa isso pra deduplicar processamento repetido causado por at-least-once —
"já vi este eventId, não processo de novo"). `correlationId` identifica **a transação de
negócio inteira** (o mesmo requestId que já aparece no log da API desde a Fase 1) — é o
que permite, olhando os logs de dois serviços diferentes, saber que aquela linha na API e
aquela linha no notification-service são sobre o mesmo pagamento. Um evento reentregue
duas vezes tem `eventId` igual nas duas entregas e `correlationId` igual também — mas só
o `eventId` é usado pra decidir "processo ou ignoro".

## Não publica evento em replay de idempotência

Se a `Idempotency-Key` repete com o mesmo corpo, o `PaymentService.createPayment` retorna
`replayed: true` e **não** chama o publisher. Nenhum pagamento novo foi criado — publicar
de novo geraria uma notificação duplicada pro cliente por uma ação que, do ponto de vista
de negócio, já tinha acontecido. Isso estende a idempotência construída na Fase 1 (que
evita criar dois pagamentos) pros efeitos colaterais dessa criação (não evita só o dado
duplicado no banco, evita a notificação duplicada também).

## Dual write problem (assumido, não resolvido nesta fase)

O insert no MySQL e o publish no RabbitMQ não são atômicos — não existe uma transação que
cubra os dois sistemas ao mesmo tempo. Se o processo cair entre o insert e o publish (ou
se o publish falhar por qualquer motivo), o pagamento existe no banco mas o evento nunca
sai, e não há retry automático. A solução completa é o **Outbox Pattern**: gravar o
evento como uma linha numa tabela "outbox" na MESMA transação SQL do pagamento, e ter um
processo separado (relay) lendo essa tabela e publicando no broker com retry — só marca
a linha como "publicada" depois de confirmar. Isso transforma dois writes não-atômicos
(banco + broker) em um write atômico (banco) seguido de uma etapa que pode falhar e ser
retentada sem duplicar o efeito visível pro negócio. Não implementado agora porque é mais
apropriado para a Fase 4, que já introduz Saga e consistência eventual como conceitos
centrais — aqui, a decisão consciente é: se o publish falhar, logamos o erro
(`PaymentService.publishPaymentCreated`) mas não derrubamos a resposta HTTP 201, porque o
pagamento já foi persistido de verdade e falhar a resposta por causa da notificação seria
pior.

## Dedup em memória no consumidor (limitação assumida)

O `notification-service` deduplica por `eventId` num `Set` em memória
(`src/index.ts`). Isso reseta toda vez que o processo reinicia — não é resiliente o
bastante pra produção, mas é suficiente pra *demonstrar* o conceito de idempotência nesta
fase, já que a spec pede um consumidor simples aqui. Dedup persistente faz mais sentido a
partir da Fase 4, quando o serviço de Reembolsos já vai ter um banco de dados próprio de
qualquer forma.

## Validação do evento com Zod no consumidor

O mesmo raciocínio da validação de entrada HTTP da API (Zod no corpo do POST) se aplica a
uma mensagem vinda de uma fila: é entrada não confiável, pode estar corrompida ou de uma
versão antiga do payload. `notification-service/src/messaging/event.schema.ts` valida a
mensagem antes de processá-la; se falhar (JSON quebrado ou schema errado), o resultado é
`nack` **sem requeue** — devolver pra fila só causaria um "poison message" reentregue pra
sempre, já que aquele conteúdo nunca vai se tornar válido sozinho. Uma Dead-Letter Queue
de verdade (o jeito correto de isolar esse caso) é conceito da Fase 6.

## Sem pacote de contrato compartilhado entre API e consumidor

`PAYMENTS_EXCHANGE`, `PAYMENT_CREATED_ROUTING_KEY` e o shape do evento estão duplicados
(um em `src/messaging/events.ts` na API, outro em
`notification-service/src/messaging/constants.ts` +
`notification-service/src/messaging/event.schema.ts`). Um pacote compartilhado
resolveria a duplicação, mas é over-engineering pro tamanho deste estudo — e também
esconderia um problema real de microsserviços de verdade: dois serviços implantados e
versionados separadamente, publicados/consumidos por times diferentes, quase nunca
compartilham código de contrato tão facilmente assim. A dívida é real e está documentada
aqui de propósito: se um lado mudar sem avisar o outro, a falha só aparece em runtime.

## Estrutura de pastas: monorepo com um serviço por pasta

`notification-service/` é uma pasta nova na raiz do repo, irmã da API existente — a API
de pagamento não foi movida pra dentro de uma subpasta, pra não gerar churn no que já
estava pronto e documentado (Fase 1). Isso estabelece o padrão que as Fases 4 e 5 vão
repetir (Reembolsos, Fraude em Go): cada serviço com seu próprio `package.json`,
`Dockerfile` e testes, todos orquestrados pelo `docker-compose.yml` da raiz.

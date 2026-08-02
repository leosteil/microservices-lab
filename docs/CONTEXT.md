# Saga Choreography Lab — Contexto e motivação

## Por que este projeto existe

Este laboratório nasceu de um processo real de transição de carreira: 8 anos de
experiência sólida em PHP e sistemas monolíticos (incluindo o core de pagamentos da
EBANX — 3D Secure, refund engines, integrações com adquirentes), buscando entrada no
mercado internacional para vagas que exigem domínio prático de arquitetura de
microsserviços — um domínio em que a experiência é forte em conceito, mas ainda sem
mão na massa em produção.

O objetivo não é decorar definições para passar em entrevista. É construir intuição
real sobre onde exatamente a complexidade aparece quando você sai de um processo único
(monólito) para múltiplos serviços independentes — e este projeto ataca especificamente
o ponto onde essa intuição estava faltando: **observability em sistemas distribuídos**.

## O ponto de partida: o que já era intuição sólida

Antes deste lab, o entendimento sobre Saga Pattern já incluía, por raciocínio próprio
(sem ter implementado ainda):

- **2PC (Two-Phase Commit)**: entendimento de que troca escalabilidade por consistência
  forte, e por que isso não escala em sistemas distribuídos de alto volume.
- **Saga via Orchestration**: identificação correta do risco de single point of failure
  no orchestrator central.
- **Saga via Choreography**: identificação correta do problema de dual-write (escrever
  no banco local e publicar o evento não são atômicos — a mesma classe de problema que
  o Outbox Pattern resolve).

Esses três pontos já demonstravam raciocínio maduro sobre trade-offs de consistência
distribuída — a lacuna real estava um passo à frente: **depois que o Saga está rodando
em produção, como você descobre o que deu errado, em qual serviço, e por quê?**

## A analogia real que disparou o entendimento

No trabalho atual (EBANX), mesmo sendo um monólito, cada transação de pagamento chama
múltiplos serviços externos via HTTP síncrono (3DS, NT, antifraude). Cada chamada HTTP
original recebe um ID, e toda chamada subsequente dentro daquele fluxo carrega o mesmo
ID — permitindo reconstruir o trace completo no OpenSearch.

Isso é, na prática, um **Correlation ID / Trace ID** — o mesmo conceito central de
distributed tracing em microsserviços. A diferença não é o conceito, é o transporte:

| No monólito hoje (EBANX) | Em Saga via Choreography |
|---|---|
| Chamadas síncronas, mesmo processo | Eventos assíncronos, processos diferentes |
| ID propagado via header HTTP, dentro da mesma execução | ID precisa ser serializado no payload/header da mensagem |
| Quem chama sabe quem vai responder | Quem publica não sabe quem vai consumir |
| Falha = exception na própria call stack | Falha pode ser silenciosa: mensagem nunca consumida, ou consumida mas o serviço esquece de repropagar o ID |

Esse último ponto da tabela é o motivo de existir este laboratório: **em Choreography,
manter a rastreabilidade é responsabilidade ativa de cada serviço, não uma garantia da
arquitetura.** Se um serviço esquecer de repropagar o `trace_id`, o rastro se perde
naquele ponto exato, e nada avisa isso automaticamente — ao contrário de Orchestration,
onde o orchestrator (Temporal, Step Functions) centraliza estado e trace por construção.

## O que o laboratório demonstra

```
Order Service --(order.created)--> Payment Service --(payment.processed)--> Inventory Service --(inventory.reserved)--> Shipping Service
```

Um Saga via Choreography completo, rodando com ferramentas próximas de produção:

- **Redpanda** (compatível com protocolo Kafka) como message broker — sem Zookeeper,
  leve o suficiente para rodar local, mas comportando-se como Kafka real via REST
  (Pandaproxy), evitando a necessidade de compilar `ext-rdkafka` no PHP.
- **OpenSearch + Dashboards** como log store centralizado — deliberadamente a mesma
  stack já usada no dia a dia profissional, para que a busca por `trace_id` seja
  transferência direta de um hábito já automático.
- **Redpanda Console** para inspecionar tópicos e mensagens brutas, equivalente a
  ferramentas de observability de broker em produção.
- Quatro serviços em **Node.js** puro (sem framework, usando `http` nativo e `fetch`
  global), para que a mecânica de geração e propagação do `trace_id` fique visível, sem
  abstração de framework escondendo o "onde" e o "quando" isso acontece — e como
  ganho colateral, uma primeira mão prática no modelo assíncrono do Node, que é
  relevante para o mesmo tipo de vaga internacional visado neste processo.

O `payment-service` decline ~20% dos pedidos de propósito — não é ruído, é para gerar
tanto sagas completos quanto sagas quebrados, e permitir comparar os dois no
OpenSearch: como fica o rastro de um saga bem-sucedido versus um que falhou no meio.

## Experimentos propositais de quebra

O README técnico do projeto já sugere dois cenários de falha controlada:

1. Remover a chamada `publishEvent(...)` de um serviço no meio da cadeia — simula
   exatamente o cenário descrito na tabela acima: o trace "esfria" porque ninguém
   avisa que ele parou de ser propagado.
2. Remover o `trace_id` do payload de um evento — simula perda de correlação por erro
   de implementação, não por falha de infraestrutura.

Ambos os cenários respondem, na prática, a uma pergunta de entrevista real trabalhada
neste processo: *"um cliente reclama que fez um pedido, o pagamento foi cobrado, mas o
pedido nunca apareceu como confirmado — como você investigaria isso, e o que você
implementaria para que o próximo incidente leve 5 minutos ao invés de 2 horas?"*

## Próximos passos naturais

- **Distributed tracing visual**: plugar `@opentelemetry/sdk-node` e Jaeger por cima do
  que já existe, para ver o saga como waterfall visual em vez de correlacionar linha por
  linha no OpenSearch — mais próximo do que ferramentas como Datadog/New Relic
  oferecem em produção.
- **Comparação lado a lado com Orchestration**: implementar o mesmo fluxo de negócio
  usando Temporal como orchestrator, para comparar diretamente a diferença de esforço
  de observability entre os dois modelos — não em teoria, em código rodando.
- **Circuit breaker e retry policies**: introduzir falhas de rede simuladas entre os
  serviços para observar como Choreography se comporta sob instabilidade, e onde
  padrões como Outbox Pattern se encaixariam para resolver o problema de dual-write já
  identificado antes deste laboratório.

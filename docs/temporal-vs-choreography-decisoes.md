# Temporal (Orchestration) vs Saga Choreography — decisões e por quê

Complementa `docs/CONTEXT.md`, que já apontava esta comparação como próximo passo
natural depois do tracing distribuído com Jaeger. Aqui o mesmo fluxo de negócio
(`order → payment[fraud+3ds] → inventory → shipping`, com compensação em caso de
falha de estoque) roda duas vezes: uma via Choreography (`order-service`,
`payment-service`, `inventory-service`, `shipping-service` reagindo a eventos no
Redpanda) e outra via Orchestration (`order-saga-temporal`, um workflow Temporal
explícito). As duas escrevem no mesmo OpenSearch (`saga-logs`) e no mesmo Jaeger, pra
que a comparação seja sobre o modelo de execução, não sobre stacks de observability
diferentes.

## Por que Go, e não mais um serviço Node

O `spec_payment_microservices_project.md` já tinha "Concorrência (Go vs Node)" como
conceito pendente da Fase 5. Em vez de abrir uma quinta linguagem no repo sem ligação
com o que falta aprender, este experimento usa o item que já estava na lista. Bônus:
o SDK do Temporal nasceu Go-first (o próprio Temporal nasceu na Uber, em Go), então é
o SDK mais maduro pra aprender a API "de verdade" antes de eventualmente portar pra
outra linguagem.

## Por que `temporal server start-dev`, e não um cluster completo

Um cluster Temporal de produção normalmente roda com Postgres/Cassandra +
Elasticsearch por trás. Pra um lab local, isso é peso desnecessário — exatamente o
mesmo raciocínio que já levou à escolha de Redpanda em vez de Kafka+Zookeeper
completo. `temporal server start-dev` sobe um server auto-contido (persistência
sqlite em memória) com a mesma API gRPC e a mesma Web UI, então o comportamento
observado é real, só a topologia de infraestrutura por trás é que é simplificada.

## Onde mora cada coisa: `internal/telemetry` como porta manual do JS

Não existe forma de compartilhar `services/common/telemetry.js` com um serviço Go —
`internal/telemetry/telemetry.go` é uma reimplementação deliberada dos mesmos três
contratos (`LogEvent`, `EmitSpan`, `PostJSON`) escrevendo no mesmo índice
`saga-logs` e no mesmo endpoint OTLP do Jaeger. É a mesma situação (e a mesma decisão
consciente) já documentada em `docs/fase3-decisoes.md` sobre não ter um pacote de
contrato compartilhado entre a API e o `notification-service` — só que agora a
fronteira é entre duas linguagens, não só dois deploys separados. Se o formato do
documento OpenSearch mudar de um lado, o outro lado não é avisado — é dívida real,
documentada de propósito.

## Compensação: evento vs código

Este é o contraste central do experimento:

- **Choreography**: `payment-service` roda uma segunda subscription
  (`inventory.reservation_failed`, grupo `payment-service-compensator`) inteiramente
  separada da subscription principal — a compensação é *reativa*, um serviço que não
  tem ideia de que está "compensando" nada, só reagindo a mais um evento.
- **Orchestration**: `internal/saga/workflow.go` chama `ReserveInventory` e, se
  `Reserved == false`, chama `ReversePayment` explicitamente, no mesmo bloco de
  código — a compensação é *visível na leitura do workflow*, sem precisar reconstruir
  o fluxo a partir de qual serviço assina qual tópico.

Nenhum dos dois é "mais certo" — o trade-off é o de sempre: Choreography desacopla
(inventory-service não precisa saber que payment-service existe) às custas de
legibilidade do fluxo ponta a ponta; Orchestration torna o fluxo óbvio de ler às
custas de o workflow (e, por extensão, o Temporal Server) virar quem conhece todos os
passos.

## `Reserved: false` não é erro

`ReserveInventory` retorna `Reserved: false` como resultado normal, não como
`error` — se fosse erro, a política de retry automático do Temporal tentaria de novo
uma reserva que não tem motivo pra ter sucesso na próxima tentativa (não é falha
transiente de rede, é uma decisão de negócio). Mesmo raciocínio que já existe em
`payment-service/consumer.js`: uma recusa de fraude ou de 3DS não lança exceção,
só retorna `approved: false` / `authenticated: false` e o fluxo decide o que fazer.

## Retry automático já resolve metade do próximo passo cogitado no CONTEXT.md

`docs/CONTEXT.md` cogitava "circuit breaker e retry policies" como próximo passo
depois deste. Rodando o Temporal, isso já vem embutido de graça pro lado
Orchestration: toda `ActivityOptions` tem uma política de retry padrão (backoff
exponencial) pra falhas reais (`error`, não recusa de negócio) — é o tipo de
mecanismo que, do lado Choreography, teria que ser escrito à mão em cada consumidor.
Não é motivo pra achar que Choreography "perde" — é só mais um ponto concreto de
comparação de esforço entre os dois modelos, que é exatamente o objetivo deste
experimento.

## Taxas de falha duplicadas de propósito

`inventoryFailureRate = 0.3` em `internal/saga/activities.go` é a mesma constante de
`inventory-service/consumer.js` (`RESERVATION_FAILURE_RATE`), duplicada manualmente
em vez de compartilhada — sem isso, os dois modelos teriam probabilidades diferentes
de cair no caminho de compensação, o que tornaria a comparação enviesada. `fraud-
service` e `3ds-service`, por outro lado, **não** são replicados — são chamados de
verdade via HTTP pelas Activities em Go, porque já são serviços de rede reais e
reusá-los (em vez de duplicar a lógica de recusa) elimina uma fonte de divergência
gratuita entre os dois modelos.

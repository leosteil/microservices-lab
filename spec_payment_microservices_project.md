# Spec de estudo — Simulador de Gateway de Pagamentos (Microsserviços + Cloud)

**Objetivo do projeto**: portfólio pessoal que combina seu domínio real de pagamentos
(3DS, refunds, brand mandates, chargebacks — adquirido no EBANX) com uma stack nova
(Go) e infraestrutura cloud hands-on, algo que você nunca operou diretamente.

**Objetivo deste documento**: não é um plano de implementação para outra pessoa (ou IA)
executar — é um roteiro de estudo. Cada fase lista o que construir e, mais importante,
os conceitos que essa construção deveria te obrigar a entender de verdade. Use como
checklist: se você terminou a fase mas não consegue explicar os conceitos listados em
voz alta, a fase não está completa.

**Não-objetivos**: não é para virar produto real, não precisa suportar escala de
produção, não precisa cobrir 100% de edge cases de pagamento — o objetivo é profundidade
de aprendizado, não robustez comercial.

---

## Visão geral da arquitetura final

```
Cliente → API de pagamento (síncrona)
             │
             ▼
     Broker de mensagens (assíncrono)
             │
   ┌─────────┼─────────┐
   ▼         ▼         ▼
Fraude/3DS  Reembolsos  Notificações
```

Tudo containerizado, com uma versão local (Docker Compose) e uma versão cloud (AWS),
observabilidade ponta a ponta e pipeline de CI/CD.

---

## Fase 1 — API de pagamento (local)

**Escopo**: endpoint REST que recebe uma "intenção de pagamento", valida, persiste e
retorna um status. Roda local via Docker, sem broker ainda.

**Stack sugerida**: Node.js/TypeScript (seu forte — prove que a base é sólida antes de
introduzir a stack nova em outro serviço).

**Conceitos para dominar**:
- Idempotency keys — por que todo endpoint de criação de pagamento precisa aceitar uma
  chave de idempotência e o que fazer quando a mesma chave chega duas vezes.
- Design de contrato REST: códigos de status coerentes, versionamento de API, paginação
  se houver listagem.
- Autenticação de API (API key ou JWT) e por que isso é diferente de autenticação de
  usuário final.
- Testes automatizados de contrato (o que garante que a API não quebra silenciosamente).
- **Structured logging desde o dia um**: toda requisição gera log em JSON com um
  identificador próprio (request ID), mesmo antes de existir um segundo serviço. Não é
  antecipar a Fase 7 — é evitar o hábito de logar string solta que você teria que
  reescrever depois. Esse ID vira a base do correlation ID quando o evento cruzar
  serviços na Fase 3.

**Critério de pronto**: você consegue explicar, sem olhar código, por que idempotência
importa especificamente em pagamentos (o que acontece sem ela num retry de rede), e
consegue mostrar um log em JSON de uma requisição real com esse identificador.

---

## Fase 2 — Deploy da API na AWS (ECS Fargate + ALB + Terraform)

**Escopo**: subir *só* essa API na AWS, isolado do resto — primeiro contato com nuvem
sem misturar com mensageria.

**Recursos AWS**: VPC (subnet pública + privada), Internet Gateway, NAT Gateway,
Security Groups, ECR, ECS Cluster (Fargate), Task Definition, IAM (Execution Role +
Task Role), Application Load Balancer + Target Group + Listener, ECS Service.

**Conceitos para dominar**:
- **IAM**: diferença entre a role que a AWS usa pra *rodar* seu container (Execution
  Role) e a role que sua *aplicação* usa em runtime (Task Role) — e por que a segunda
  deve começar vazia (menor privilégio).
- **VPC pública vs privada**: por que o ALB tem IP público e a task não; o papel do NAT
  Gateway em dar saída à internet sem dar entrada.
- **Security Groups como firewall**: a task só aceita tráfego do security group do ALB,
  nunca de `0.0.0.0/0`.
- **IaC com Terraform**: por que declarar infraestrutura em código em vez de clicar no
  console — reprodutibilidade, revisão em PR, `terraform destroy` limpo.
- **Health checks**: como o ALB decide se uma task está saudável e tira do ar as que não
  estão.

**Estrutura de módulos Terraform sugerida**: `network/`, `ecr/`, `iam/`, `alb/`, `ecs/`.

**Cuidado com custo**: NAT Gateway e ALB cobram por hora ligados. Destrua o ambiente
(`terraform destroy`) ao final de cada sessão de estudo.

**Critério de pronto**: `curl` no DNS do ALB responde 200, os logs aparecem no
CloudWatch, e você consegue desenhar de memória o caminho da requisição da internet até
o container.

---

## Fase 3 — Mensageria assíncrona (local)

**Escopo**: introduzir um broker (Kafka ou RabbitMQ) rodando em Docker, com a API de
pagamento publicando um evento ao final de cada requisição bem-sucedida, e um primeiro
consumidor simples (Notificações) reagindo a esse evento.

**Conceitos para dominar**:
- **Kafka (log distribuído) vs RabbitMQ (fila clássica)** — diferença de modelo mental:
  Kafka retém o histórico de eventos e permite releitura; RabbitMQ consome e descarta.
- **At-least-once delivery**: o broker pode entregar a mesma mensagem mais de uma vez —
  todo consumidor precisa ser idempotente por causa disso, não por acaso.
- **Correlation ID**: o request ID que você já loga desde a Fase 1 passa a viajar dentro
  do evento publicado, e cada consumidor propaga o mesmo identificador nos próprios logs
  — assim uma transação fica rastreável através de todos os serviços, não só dentro da
  API. Sem isso, debugar é impossível num sistema distribuído.
- **Consumer groups** (se Kafka): como múltiplas instâncias do mesmo serviço dividem o
  trabalho sem processar a mesma mensagem duas vezes.

**Critério de pronto**: você consegue matar o consumidor de notificações, publicar um
evento, religar o consumidor, e ele processa o evento perdido — sem intervenção manual.

---

## Fase 4 — Serviço de Reembolsos

**Escopo**: segundo consumidor, que reage a eventos de reembolso e precisa manter estado
próprio (banco de dados dedicado a esse serviço).

**Conceitos para dominar**:
- **Database per service**: por que cada microsserviço tem seu próprio banco, e o
  problema que isso cria (não dá mais para fazer um JOIN entre dados de serviços
  diferentes).
- **Padrão Saga**: como garantir que uma operação que atravessa múltiplos serviços
  (debitar o reembolso + notificar o cliente) fique consistente sem uma transação de
  banco tradicional. Estude tanto saga coreografada (via eventos) quanto orquestrada
  (um serviço coordenador).
- **Consistência eventual**: aceitar que o sistema fica temporariamente "inconsistente"
  entre serviços, e desenhar UX/logs cientes disso.
- **Compensating transactions**: o que fazer quando uma etapa da saga falha depois que
  outra já foi aplicada (ex.: reembolso registrado mas notificação falhou — como
  reverter ou reprocessar).

**Critério de pronto**: você consegue explicar um cenário de falha no meio de uma saga e
como o sistema se recupera, sem inventar a resposta na hora — porque já pensou nisso ao
construir.

---

## Fase 5 — Serviço de Fraude/3DS (stack nova)

**Escopo**: terceiro consumidor, dessa vez em Go — o serviço onde você prova domínio de
uma stack fora do Node, aplicado a um domínio que você já entende profundamente.

**Conceitos para dominar**:
- Modelo de concorrência da linguagem nova (goroutines/channels em Go) comparado ao
  event loop do Node — isso é o que recrutador testa em entrevista técnica de "stack
  nova".
- Comunicação síncrona vs assíncrona aplicada a um caso real: por que uma checagem de
  fraude não pode bloquear o usuário esperando, mesmo sendo logicamente "antes" da
  aprovação.
- Testes automatizados na linguagem nova — não é só "aprender a sintaxe", é aprender a
  cultura de testes daquele ecossistema.

**Critério de pronto**: o serviço builda, testa e roda via CI sem você copiar código de
tutorial — você escreveu sabendo o porquê de cada parte.

---

## Fase 6 — Migrar mensageria para AWS gerenciada (SNS + SQS)

**Escopo**: trocar o Kafka/RabbitMQ self-hosted por SNS (fan-out) + SQS (filas por
consumidor) na AWS.

**Conceitos para dominar**:
- **SNS + SQS fan-out pattern**: um tópico SNS publica para múltiplas filas SQS, uma por
  consumidor — o equivalente gerenciado do "todo mundo recebe o evento".
- **Dead-letter queue (DLQ)**: o que acontece quando um consumidor falha repetidamente
  em processar uma mensagem — ela vai para uma fila separada em vez de sumir ou travar a
  fila principal.
- **IAM entre serviços**: cada consumidor recebe uma policy que só permite ler da fila
  dele — o princípio de menor privilégio aplicado entre serviços, não só entre você e a
  AWS.
- Trade-off gerenciado vs self-hosted: o que você ganhou (não administra cluster) e o
  que perdeu (menos controle fino sobre retenção/replay que o Kafka self-hosted dava).

**Critério de pronto**: você consegue explicar por que SNS+SQS juntos resolvem o mesmo
problema que Kafka sozinho resolve, e por que a AWS os separa em dois serviços.

---

## Fase 7 — Observabilidade

**Escopo**: formalizar e centralizar em ferramentas cloud o que os serviços já vêm
fazendo desde a Fase 1 (logs estruturados) e a Fase 3 (correlation ID propagado entre
serviços) — aqui você adiciona métricas agregadas e tracing distribuído visual por cima
disso.

**Conceitos para dominar**:
- **Structured logging**: logs em JSON com campos consistentes (correlation ID, serviço,
  timestamp) em vez de strings soltas — o que torna logs pesquisáveis em escala. Se você
  seguiu a Fase 1 à risca, esse hábito já existe; aqui o trabalho é garantir que os 4
  serviços usem o mesmo formato.
- **CloudWatch Logs + Metrics**: onde os logs de containers Fargate vão parar por padrão
  e como criar um alarme simples (ex.: taxa de erro acima de X%).
- **AWS X-Ray (tracing distribuído)**: a versão gerenciada e visual do correlation ID —
  você vê o caminho completo de uma transação através de todos os serviços, com latência
  de cada etapa.
- **Diferença entre log, métrica e trace**: quando usar cada um (log = o que aconteceu
  em detalhe; métrica = agregado numérico ao longo do tempo; trace = o caminho de uma
  requisição específica).

**Critério de pronto**: você consegue pegar um ID de transação e reconstruir, só com as
ferramentas de observabilidade, o caminho completo dela pelos 4 serviços — sem olhar
código.

---

## Fase 8 — CI/CD

**Escopo**: pipeline que builda, testa e faz deploy automaticamente a cada push.

**Conceitos para dominar**:
- **GitHub Actions**: workflow que builda a imagem Docker, roda os testes, publica no
  ECR e atualiza o ECS Service.
- **Ambientes** (mesmo que só dev/staging simulados): por que você não aponta CI direto
  pra "produção" sem etapa intermediária, mesmo em projeto pessoal.
- **Rollback**: como reverter um deploy ruim rapidamente — ECS suporta isso trocando a
  revisão da task definition.

**Critério de pronto**: um `git push` sobe uma mudança até o ambiente rodando na AWS sem
nenhum passo manual seu.

---

## Fase 9 (stretch, opcional) — Kubernetes/EKS

Só depois que as fases acima estiverem sólidas. Kubernetes é uma competência operacional
separada de "entender cloud" — migrar o que já roda em Fargate para EKS te ensina o que
o ECS estava escondendo de você (scheduling, service discovery, ConfigMaps/Secrets,
autoscaling horizontal via HPA).

---

## Matriz de conceitos (checklist rápido)

| Conceito | Onde aparece | Domino? |
|---|---|---|
| Idempotency keys | Fase 1, 6 | ☐ |
| REST design / versionamento | Fase 1 | ☐ |
| IAM (least privilege) | Fase 2, 6 | ☐ |
| VPC pública/privada | Fase 2 | ☐ |
| IaC (Terraform) | Fase 2 | ☐ |
| Kafka vs RabbitMQ | Fase 3 | ☐ |
| At-least-once delivery | Fase 3 | ☐ |
| Structured logging | Fase 1, 7 | ☐ |
| Correlation ID | Fase 1, 3, 7 | ☐ |
| Database per service | Fase 4 | ☐ |
| Padrão Saga | Fase 4 | ☐ |
| Consistência eventual | Fase 4 | ☐ |
| Compensating transactions | Fase 4 | ☐ |
| Concorrência (Go vs Node) | Fase 5 | ☐ |
| SNS + SQS fan-out | Fase 6 | ☐ |
| Dead-letter queue | Fase 6 | ☐ |
| Tracing distribuído (X-Ray) | Fase 7 | ☐ |
| CI/CD com rollback | Fase 8 | ☐ |

---

## Como usar este documento

Não tente fazer as 9 fases em sequência contínua sem pausa — cada fase é
autossuficiente o bastante para ficar dias ou semanas nela. Ao terminar uma fase, volte
à matriz de conceitos e marque só o que você consegue explicar em voz alta sem consultar
nada. O que ficar sem marcar é sinal de que vale voltar e aprofundar antes de avançar.

**Ordem alternativa (adiar custo de AWS)**: as Fases 3, 4 e 5 não dependem da Fase 2 —
elas rodam inteiramente sobre o Docker Compose da Fase 1. Se você quer primeiro fechar
toda a arquitetura de microsserviços local antes de abrir conta de custo na AWS, siga
**1 → 3 → 4 → 5** e só depois entre no bloco cloud **2 → 6 → 7 → 8** (nessa ordem, porque
6, 7 e 8 pressupõem a API já rodando em ECS, que é o que a Fase 2 constrói). Isso
concentra o tempo de NAT Gateway/ALB ligados num único período de estudo em vez de
espalhar por todo o roteiro.

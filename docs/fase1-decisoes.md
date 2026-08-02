# Fase 1 — Decisões de design e por quê

Notas de estudo complementares ao `spec_payment_microservices_project.md`. Cada item
aqui é uma decisão que valia a pena explicar em voz alta, não só codar.

## Idempotência

- A chave (`Idempotency-Key`) é obrigatória no header, não no body — é uma
  preocupação de **transporte** (evitar reprocessar o mesmo request num retry de rede),
  não uma regra de negócio do pagamento. Por isso é validada num middleware próprio
  (`requireIdempotencyKey`), separado do schema Zod que valida o conteúdo do pagamento.
- Sem idempotência: um cliente que sofre timeout numa requisição de pagamento e
  reenvia (comportamento normal de retry) criaria **dois pagamentos reais** pro mesmo
  intento. É o motivo pelo qual toda API de pagamento de verdade (Stripe, por exemplo)
  exige isso.
- A unicidade é garantida pela `UNIQUE` constraint em `payments.idempotency_key` no
  banco — **não** por um `SELECT` prévio na aplicação. Duas requisições concorrentes
  com a mesma chave podem ambas passar pelo `SELECT` antes de qualquer uma inserir
  (check-then-act clássico); o `PaymentService.createPayment` trata a falha de
  `INSERT` por chave duplicada como "alguém já criou, vou buscar e tratar como replay" —
  só o banco pode arbitrar essa corrida de forma segura.
- Reusar a mesma chave com um payload **diferente** é erro de uso do cliente, não
  replay legítimo — por isso guardamos um hash (`request_hash`) do corpo original e
  comparamos; se não bater, respondemos 409 em vez de silenciosamente aceitar ou
  silenciosamente retornar o pagamento errado.
- No replay, respondemos com o mesmo 201 e um header `Idempotent-Replay: true` (mesmo
  padrão que a Stripe usa) — o cliente ainda recebe "sucesso, seu pagamento existe", mas
  consegue distinguir "acabei de criar" de "isso já existia" se precisar.

## Contrato REST

- Path versionado (`/api/v1/payments`): versionamento de API não é sobre prever
  mudanças futuras específicas, é sobre ter, desde o dia 1, um jeito de fazer uma
  mudança que quebra contrato sem quebrar clientes existentes.
- Envelope de erro consistente (`{ "error": { "code", "message" } }`) em todos os
  caminhos de falha — um cliente de API só consegue tratar erros programaticamente se
  o formato for previsível, não uma string solta ou uma estrutura diferente por rota.
- `amountCents` como inteiro, não float: dinheiro em ponto flutuante acumula erro de
  arredondamento binário. É a mesma razão pela qual sistemas de pagamento reais nunca
  guardam "R$ 10,50" como `10.50`.

## Autenticação

- API Key (header `X-Api-Key`) comparada contra um segredo fixo, não JWT. Autenticação
  de API máquina-a-máquina é conceitualmente diferente de autenticação de usuário
  final: não há sessão, não há "login", a chave identifica o **cliente da API** (ex.:
  o time de checkout que integrou), não uma pessoa — então uma comparação simples de
  string é suficiente e não faria sentido ter expiração por sessão aqui.
- `/health` fica fora da autenticação de propósito: é o endpoint que o health check
  do ALB/ECS (Fase 2) vai chamar, e a infraestrutura de orquestração não tem — nem
  deveria ter — a chave de negócio.

## Arquitetura em camadas

- `Controller → Service → Repository` como classes, com dependência indo de cima pra
  baixo e composição manual das instâncias em `routes/payments.routes.ts` (sem
  framework de DI — não se justifica pro tamanho desta app).
- O `PaymentService` depende da **interface** `IPaymentRepository`, não da classe
  concreta — é o que permite o teste unitário trocar a implementação real (MySQL) por
  um fake em memória sem precisar de banco.
- Middlewares (`apiKeyAuth`, `requireIdempotencyKey`, `errorHandler`) são **funções**,
  não classes: o contrato do Express é `(req, res, next) => void`, sem estado nem
  dependências a injetar — envolver isso numa classe não ganharia nada.
- Métodos do `PaymentController` são **arrow functions como propriedades de classe**
  (não métodos no prototype): o Express chama `controller.create(req, res, next)` como
  referência solta, sem contexto de `this` — um método comum perderia o binding da
  instância.

## Testes

- **Unitário** (`payment.service.test.ts`): `PaymentService` + `FakePaymentRepository`
  em memória. Zero I/O, roda em qualquer lugar sem env vars, cobre a lógica de
  idempotência incluindo a simulação da race condition.
- **Contrato** (`payments.contract.test.ts`): supertest batendo no `app` real
  (`src/app.ts`, que nunca chama `.listen()` — só isso já é o que torna o app
  testável) contra o MySQL real do docker-compose. Roda **dentro do container**
  (`docker compose run --rm api npm test`), porque a config assume `DB_HOST=db`, que só
  resolve dentro da rede do docker compose.
- `tsconfig.test.json` existe porque `tsconfig.json` tem `rootDir: "src"`, e o
  TypeScript recusa compilar arquivos fora do rootDir — erro comum na primeira vez que
  se configura Jest com TS num projeto que já tinha um tsconfig de build.

## Structured logging + Request ID (adicionado retroativamente, ao iniciar a Fase 3)

A spec já pedia isso desde o dia 1 (seção "Structured logging desde o dia um"), mas a
implementação inicial só tinha `console.log` solto. Fechado antes de começar a Fase 3
porque o request ID daqui é literalmente o dado que vira `correlationId` no evento
publicado — sem ele, não existe o que propagar entre serviços.

- **`pino`**, não Winston: JSON estruturado é o formato nativo dele (nenhum formatter pra
  configurar). `logger.child({ requestId })` cria um logger derivado que já inclui esse
  campo em toda linha, sem repetir manualmente em cada `log.info(...)`.
- O middleware `requestId` (`src/middlewares/requestId.ts`) é o **primeiro** da cadeia,
  antes até do `express.json()` — se o parse do body falhar, o erro ainda precisa cair no
  `errorHandler` com um requestId anexado.
- Política de geração: se o chamador já mandou um header `X-Request-Id`, ele é reusado
  (permite que uma cadeia de serviços propague o mesmo ID de ponta a ponta); só gera um
  novo com `randomUUID()` quando não vem nenhum. A API sempre devolve o ID usado no header
  de resposta, pro cliente conseguir correlacionar do lado dele também.
- **Propagação explícita, não `AsyncLocalStorage`**: o `PaymentService` não recebe `req` —
  só tipos de domínio, o que permite testá-lo com um repositório fake sem Express nem
  HTTP. `AsyncLocalStorage` evitaria ter que passar o `requestId` como parâmetro por toda
  a cadeia de chamadas, mas esconde de onde o valor vem — mais "mágico". Mantivemos o
  estilo já usado no projeto (DI explícita, sem framework escondendo dependências) e
  passamos o `requestId` como parâmetro explícito do controller pro service, que é o mesmo
  valor que vira `correlationId` no evento publicado na Fase 3.

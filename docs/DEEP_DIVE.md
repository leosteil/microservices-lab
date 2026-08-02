# Deep Dive: Sagas, Tracing, and Architecture Trade-offs

This is the long-form technical reference for the [main README](../README.md). It covers both saga implementations in detail, the event contract, failure/compensation scenarios, data ownership, the CQRS read model, and day-to-day operational notes.

## Why This Project Exists

This lab is not a toy CRUD exercise. It is designed to answer interview-level questions with code and evidence:

- How do you model distributed payment flows without a global transaction?
- How do you investigate incidents when multiple services are involved?
- What changes when moving from Choreography to Orchestration?
- How do you make at-least-once delivery safe with idempotency?

The intent is to show not only implementation, but also engineering reasoning and trade-off awareness. For the personal/career motivation behind the project, see [CONTEXT.md](CONTEXT.md).

## What Is Implemented Today

- Event-driven saga flow using Redpanda (Kafka API compatible)
- Temporal workflow implementation of the same business DAG
- Fraud and 3DS synchronous checks inside the payment step
- Compensation flow when inventory reservation fails
- Per-service persistence in PostgreSQL
- Order projection API (CQRS read side)
- OpenSearch centralized logs for trace reconstruction
- Jaeger spans emitted in OTLP format

## Two Saga Styles in the Same Repo

The same business journey is implemented in two models so you can compare complexity and observability effort side by side.

### 1) Choreography (Event-Driven)

Flow:

1. Order Service publishes `order.created`
2. Payment Service consumes and runs Fraud + 3DS checks
3. Payment Service publishes either `payment.processed` or `payment.failed`
4. Inventory Service consumes `payment.processed` and publishes `inventory.reserved` or `inventory.reservation_failed`
5. Shipping Service consumes `inventory.reserved` and publishes `shipping.scheduled`
6. Payment Service compensator consumes `inventory.reservation_failed` and publishes `payment.reversed`

### 2) Orchestration (Temporal)

Flow is encoded as an explicit workflow with activities:

1. CheckFraud
2. Authenticate3DS
3. ChargePayment
4. ReserveInventory
5. ReversePayment (if inventory fails)
6. ScheduleShipping (if inventory succeeds)

Temporal gives a first-class execution history and built-in retry semantics for true transient failures.

## Try the Choreography Flow

Create an order:

```bash
curl -s -X POST http://localhost:8001/orders | jq
```

Expected response shape:

```json
{
  "orderId": "...",
  "traceId": "..."
}
```

Query projected status:

```bash
curl -s http://localhost:8005/orders/<orderId> | jq
```

Typical status values from the projection:

- pending
- processing
- declined
- failed
- failed_and_reversed
- completed

## Try the Temporal Flow

Start a Temporal-managed order:

```bash
curl -s -X POST http://localhost:8004/orders | jq
```

Expected response shape:

```json
{
  "orderId": "...",
  "traceId": "...",
  "workflowId": "order-saga-...",
  "runId": "..."
}
```

Then inspect execution in Temporal UI at http://localhost:8233.

## Observability Walkthrough

### OpenSearch Logs

1. Open Dashboards at http://localhost:5601
2. Create an index pattern for `saga-logs*`
3. Search by `traceId` to reconstruct one transaction end-to-end

### Jaeger Traces

1. Open Jaeger at http://localhost:16686
2. Select one service (for example `payment-service`)
3. Filter and inspect the span tree with `parentSpanId` relationships

## Event Topics

Topics initialized at boot:

- `order.created`
- `payment.processed`
- `payment.failed`
- `inventory.reserved`
- `inventory.reservation_failed`
- `payment.reversed`
- `shipping.scheduled`

## Failure and Compensation Scenarios

The lab intentionally creates both happy-path and failure-path traces:

- Fraud rejection rate: about 15%
- 3DS rejection rate: about 10%
- Inventory reservation failure rate: about 30% in the Temporal path
- Inventory stock is finite in the choreography path (initial quantity 50)

Important outcomes to inspect:

- `payment.failed` after fraud or 3DS rejection
- `inventory.reservation_failed` leading to `payment.reversed`

## Data Ownership and Idempotency Notes

- `payment-service` owns the `payments` table and writes one row per order decision
- `inventory-service` owns `stock` and `reservations` tables
- `order-projection` owns the query-side `order_status` table
- Consumers use idempotency guards to stay safe under at-least-once redelivery

This setup intentionally reflects realistic microservice boundaries where no cross-service SQL joins are allowed.

## CQRS Read Model

The projection worker consumes all seven saga topics and upserts additive facts into `order_status`.

The query API derives the current order status from which timestamps and fields exist, instead of trusting one mutable status field. This is resilient to out-of-order event arrival across topics.

## Useful Commands

Start:

```bash
cd services
docker compose up --build
```

Stop and remove containers:

```bash
cd services
docker compose down
```

Follow one service's logs:

```bash
cd services
docker compose logs -f payment-service
```

Restart one service:

```bash
cd services
docker compose restart inventory-service
```

## Troubleshooting

- If order APIs answer but events do not move, check Redpanda Console topic traffic first.
- If logs are missing, verify OpenSearch health at http://localhost:9200/_cluster/health.
- If traces are missing, verify the Jaeger OTLP receiver on port 4318 is reachable.
- If projection queries return 404 for a new order, wait a moment and retry (eventual consistency).
- If containers fail at startup, run `docker compose down` and then `docker compose up --build` again.

## Learning Roadmap in This Repo

The repository was planned as a phase-based study path. Main references:

- Vision and phased goals: [spec_payment_microservices_project.md](../spec_payment_microservices_project.md)
- Current narrative and motivation: [CONTEXT.md](CONTEXT.md)
- Choreography design decisions: [fase3-decisoes.md](fase3-decisoes.md)
- Temporal vs Choreography analysis: [temporal-vs-choreography-decisoes.md](temporal-vs-choreography-decisoes.md)
- Database-per-service and CQRS decisions: [database-per-service-cqrs-decisoes.md](database-per-service-cqrs-decisoes.md)

---

If you are evaluating this repository as part of a hiring process, open this doc after running a few orders and compare observed traces with the design decisions above. The goal is transparent engineering reasoning, not only working code.

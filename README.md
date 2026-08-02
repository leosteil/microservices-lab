# Microservices Lab: Payment Sagas, Distributed Tracing & Architecture Trade-offs

**A hands-on payment-processing system implementing the same business flow two ways — event-driven Choreography and Temporal Orchestration — with full distributed tracing so every decision is inspectable, not just described.**

[![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=nodedotjs&logoColor=white)](#tech-stack)
[![Go](https://img.shields.io/badge/Go-Temporal_Worker-00ADD8?logo=go&logoColor=white)](#tech-stack)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](#tech-stack)
[![Redpanda](https://img.shields.io/badge/Streaming-Redpanda_(Kafka_API)-E30613?logo=apachekafka&logoColor=white)](#tech-stack)
[![Temporal](https://img.shields.io/badge/Orchestration-Temporal-000000?logo=temporal&logoColor=white)](#tech-stack)
[![Jaeger](https://img.shields.io/badge/Tracing-Jaeger_(OTLP)-66CFE3?logo=jaeger&logoColor=white)](#tech-stack)
[![OpenSearch](https://img.shields.io/badge/Logs-OpenSearch-005EB8?logo=opensearch&logoColor=white)](#tech-stack)
[![PostgreSQL](https://img.shields.io/badge/DB-PostgreSQL_per--service-4169E1?logo=postgresql&logoColor=white)](#tech-stack)

<p align="center">
  <img src="docs/assets/demo.gif" alt="Demo: an order moving through the saga, visible live in Jaeger, OpenSearch and Temporal UI" width="850" />
</p>
<p align="center"><em>📸 Placeholder — see <a href="docs/assets/README.md">docs/assets/README.md</a> for what to capture and where it goes.</em></p>

## Why This Exists

Built after 8 years working on payment systems inside a monolith (fraud checks, 3DS, refund flows) to close a specific gap: **going from monolith to distributed systems, the hard part isn't drawing the boxes — it's figuring out what happened when three services touched one transaction and something went wrong.**

Instead of a tutorial CRUD app, this repo implements a realistic payment saga end-to-end, twice, so the trade-offs between architectural styles are something you can run and observe, not just read about.

## What This Demonstrates

- **Distributed transaction modeling** — Saga pattern via Choreography (events) and Orchestration (Temporal), same business logic, two consistency strategies
- **Production-style observability** — correlation IDs and OpenTelemetry spans propagated across 7 services, queryable in Jaeger and OpenSearch
- **Idempotency under at-least-once delivery** — consumers guard against duplicate processing, a real requirement once you leave request/response
- **CQRS** — a read-model projection that derives order status from event facts instead of trusting one mutable field
- **Database-per-service boundaries** — no cross-service SQL joins, each service owns its data
- **Payment-domain depth** — fraud checks, 3DS, compensation on inventory failure — not a placeholder domain

## Architecture

```mermaid
flowchart LR
    A[Client] --> B[Order Service API\nPOST /orders]
    B --> C[(Redpanda)]
    C --> D[Payment Service]
    D --> E[Fraud Service]
    D --> F[3DS Service]
    D --> C
    C --> G[Inventory Service]
    G --> C
    C --> H[Shipping Service]
    C --> I[Order Projection Worker]
    I --> J[(Projection DB)]
    K[Order Projection API\nGET /orders/:id] --> J

    B --> L[(OpenSearch)]
    D --> L
    E --> L
    F --> L
    G --> L
    H --> L
    I --> L

    B --> M[(Jaeger)]
    D --> M
    E --> M
    F --> M
    G --> M
    H --> M
```

Full breakdown of both saga styles, event topics, and failure scenarios: **[docs/DEEP_DIVE.md](docs/DEEP_DIVE.md)**

## How to Demo This in 5 Minutes

```bash
git clone git@github.com:leosteil/microservices-lab.git
cd microservices-lab/services
docker compose up --build
```

Wait ~30-45s for everything to report healthy, then:

**1. Fire an order through the event-driven saga**
```bash
curl -s -X POST http://localhost:8001/orders | jq
```

**2. Fire the same journey through Temporal orchestration**
```bash
curl -s -X POST http://localhost:8004/orders | jq
```

**3. Watch it happen, live, in three places**

| Tool | URL | What you'll see |
|---|---|---|
| Jaeger | http://localhost:16686 | Span waterfall across all 5 services for one request |
| Temporal UI | http://localhost:8233 | The explicit workflow execution history, with retries |
| OpenSearch Dashboards | http://localhost:5601 | Search `saga-logs*` by `traceId`, reconstruct the whole story |

**4. Check the outcome**
```bash
curl -s http://localhost:8005/orders/<orderId> | jq
```

**5. Break something on purpose**
```bash
docker compose stop inventory-service
curl -s -X POST http://localhost:8001/orders | jq   # create a new order while it's down
docker compose start inventory-service
```
Watch `payment.reversed` show up as the compensation flow kicks in — this is the actual test of whether the saga does what it claims.

## Tech Stack

| Layer | Choice |
|---|---|
| Choreography services | Node.js 20, built-in `http`/`fetch`, no framework |
| Orchestration worker | Go + Temporal |
| Event broker | Redpanda (Kafka API compatible) |
| Database | PostgreSQL, one instance per service |
| Logs | OpenSearch + OpenSearch Dashboards |
| Tracing | Jaeger, OTLP |
| Local infra | Docker Compose |

## Repository Structure

```text
.
├── docs/                    Design decisions, deep dive, motivation
└── services/
    ├── docker-compose.yml
    ├── common/
    ├── order-service/
    ├── payment-service/
    ├── inventory-service/
    ├── shipping-service/
    ├── fraud-service/
    ├── 3ds-service/
    ├── order-projection/
    └── order-saga-temporal/
```

## Read More

- **[docs/DEEP_DIVE.md](docs/DEEP_DIVE.md)** — full technical breakdown: both saga flows, event topics, failure/compensation scenarios, data ownership, CQRS internals, troubleshooting, useful commands
- **[docs/CONTEXT.md](docs/CONTEXT.md)** — the motivation and career context behind this project
- **[docs/temporal-vs-choreography-decisoes.md](docs/temporal-vs-choreography-decisoes.md)** — Temporal vs. Choreography trade-off analysis
- **[docs/fase3-decisoes.md](docs/fase3-decisoes.md)** — Choreography design decisions
- **[docs/database-per-service-cqrs-decisoes.md](docs/database-per-service-cqrs-decisoes.md)** — database-per-service and CQRS decisions

## What's Next

- Automated integration tests covering both saga modes
- Load scenarios to compare behavior under concurrency
- Infrastructure-as-code for a cloud deployment phase (ECS/Fargate, managed messaging)
- Service-level metrics dashboards and alerts

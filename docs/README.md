# Saga Choreography Lab

Local environment to see Correlation ID propagation in a Saga via Choreography, using
tools close to production: Redpanda (Kafka-compatible), Redpanda Console, and OpenSearch
+ Dashboards for centralized logs.

Services are implemented in **Node.js** — deliberately using the built-in `http` module
and global `fetch` (Node 20+), no framework, so both the saga mechanics and Node's async
model stay visible without abstraction hiding them.

## Flow

```
Order Service --(order.created)--> Payment Service --(payment.processed)--> Inventory Service --(inventory.reserved)--> Shipping Service
```

Each service reads the `trace_id` from the incoming event and republishes it in the next
one. There is no central coordinator — if a service forgets to propagate it, the trace
breaks at that exact point.

## Suggested structure

```
services/
  common/telemetry.js       shared logEvent / publishEvent / consumeTopic helpers
  order-service/index.js    HTTP entrypoint (node:http), starts the saga
  payment-service/consumer.js
  inventory-service/consumer.js
  shipping-service/consumer.js
docker-compose.yml           Redpanda, Redpanda Console, OpenSearch, Dashboards, 4 services
```

Each service container runs `node:20-slim`, mounts its own folder plus `services/common`,
and starts with `node index.js` (order-service, exposes an HTTP port) or
`node consumer.js` (the other three, background consumer loops).

## Building it — talking points to keep in mind

- **Telemetry helper** (`common/telemetry.js`): `logEvent()` POSTs a JSON doc to
  `http://opensearch:9200/saga-logs/_doc`. `publishEvent()` POSTs to Redpanda's REST
  proxy (`http://redpanda:8082/topics/{topic}`, content-type
  `application/vnd.kafka.json.v2+json`). `consumeTopic()` creates a consumer instance via
  the same REST proxy, subscribes to a topic, and polls `/records` in a loop — this is
  the part where Node's event loop makes a genuinely different (and arguably more
  natural) fit than PHP's blocking `sleep()` loop.
- **order-service**: a plain `http.createServer()` handling `POST /orders` — generate a
  `trace_id` (e.g. `crypto.randomUUID()`), log it, publish `order.created`.
- **payment/inventory/shipping-service**: each calls `consumeTopic()` once at startup
  with a handler function; payment-service should randomly decline ~20% of orders to
  produce both complete and broken sagas worth comparing later.

## Run it

```bash
docker compose up --build
```

Wait ~30s for Redpanda and OpenSearch to be ready, then trigger a saga:

```bash
curl -X POST http://localhost:8001/orders
```

Run it a few times to get both full and partial (declined) sagas.

## Where to look

- **Redpanda Console** — http://localhost:8080 — see topics (`order.created`,
  `payment.processed`, `payment.failed`, `inventory.reserved`, `shipping.scheduled`),
  inspect message payloads, confirm the `trace_id` is present in each one.
- **OpenSearch Dashboards** — http://localhost:5601 — create an index pattern for
  `saga-logs*`, then search `trace_id: <value>` (use the trace_id returned by the curl
  call above). You'll see the full path of that specific order across all four services,
  ordered by timestamp — exactly like debugging a real incident.
- **Container logs** — `docker compose logs -f payment-service` etc., to watch consumers
  processing events live.

## What to try breaking

- Skip the `publishEvent(...)` call in one consumer — trigger a new order, and watch the
  trace go cold in OpenSearch right after that service consumed the event but never
  republished. That's the exact failure mode Choreography is exposed to.
- Drop `trace_id` from the payload in one `publishEvent` call — see how it becomes
  impossible to correlate that step back to the original order.

## Next step (not included here)

Real production setups usually add distributed tracing on top of this (Jaeger via
OpenTelemetry), so you get a visual waterfall of the whole saga instead of manually
correlating log lines. Worth a second pass once this version feels natural — the
`@opentelemetry/api` + `@opentelemetry/sdk-node` packages are the standard starting
point for Node.

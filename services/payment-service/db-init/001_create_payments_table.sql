-- Executado automaticamente pelo Postgres apenas na primeira inicialização de um
-- volume vazio (docker-entrypoint-initdb.d). O container payment-db não declara
-- volume nomeado de propósito, então isso roda a cada `docker compose up` limpo.
-- order_id is UNIQUE, not just indexed: it's what makes the order.created
-- consumer idempotent against at-least-once redelivery (see consumer.js) —
-- without it, reprocessing the same order.created message twice (a redelivery
-- is always possible, by design of the broker's delivery guarantee) would
-- insert a second payment row for the same order under a fresh random id.
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL UNIQUE,
  status VARCHAR(20) NOT NULL,   -- 'processed' | 'reversed' | 'fraud_declined' | '3ds_declined'
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

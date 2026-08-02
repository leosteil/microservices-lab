-- Sem volume nomeado no inventory-db de propósito: o estoque reseta a cada
-- `docker compose down` + `up`, o que mantém os experimentos de esgotamento de
-- estoque repetíveis sem precisar de um endpoint de reset manual.
CREATE TABLE IF NOT EXISTS stock (
  sku VARCHAR(50) PRIMARY KEY,
  quantity INT NOT NULL
);

INSERT INTO stock (sku, quantity) VALUES ('default-sku', 50)
  ON CONFLICT (sku) DO NOTHING;

-- order_id UNIQUE for the same reason as payments.order_id: makes the
-- payment.processed consumer idempotent, so a redelivered message can't
-- decrement stock twice for what is really one reservation attempt.
CREATE TABLE IF NOT EXISTS reservations (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL UNIQUE,
  payment_id UUID NOT NULL,
  sku VARCHAR(50) NOT NULL,
  status VARCHAR(20) NOT NULL,   -- 'reserved' | 'failed'
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

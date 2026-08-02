-- Cada coluna é preenchida por um único tipo de evento do saga (ver
-- order-projection/consumer.js) — fatos aditivos, nunca um "status" único
-- sobrescrito a cada mensagem. É o que torna a projeção tolerante a eventos
-- chegando fora de ordem entre os 7 tópicos consumidos.
CREATE TABLE IF NOT EXISTS order_status (
  order_id UUID PRIMARY KEY,
  trace_id UUID,

  order_created_at TIMESTAMPTZ,

  fraud_approved BOOLEAN,
  fraud_checked_at TIMESTAMPTZ,

  threeds_authenticated BOOLEAN,
  threeds_checked_at TIMESTAMPTZ,

  payment_id UUID,
  payment_processed_at TIMESTAMPTZ,
  payment_failed_reason TEXT,
  payment_failed_at TIMESTAMPTZ,

  reservation_id UUID,
  inventory_reserved_at TIMESTAMPTZ,
  inventory_failed_reason TEXT,
  inventory_failed_at TIMESTAMPTZ,

  payment_reversal_id UUID,
  payment_reversed_at TIMESTAMPTZ,

  shipment_id UUID,
  shipping_scheduled_at TIMESTAMPTZ,

  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

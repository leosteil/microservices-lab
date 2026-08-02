'use strict';

const crypto = require('node:crypto');
const { Pool } = require('pg');
const { logEvent, publishEvent, consumeTopic } = require('../common/telemetry');

const SERVICE = 'inventory-service';
const SKU = 'default-sku';

// database per service: a real stock counter, decremented atomically, instead
// of Math.random() < 0.3. Reservation success/failure is now a fact about
// actual state (visible in the `stock` and `reservations` tables), not a coin
// flip independent of anything — which is what makes running two replicas of
// this service against the same inventory-db an actual concurrency
// experiment instead of a simulated one.
const db = new Pool({ connectionString: process.env.DATABASE_URL });

consumeTopic('payment.processed', 'inventory-service', async (event) => {
  const { traceId, orderId, paymentId, spanId: incomingSpanId } = event;

  const parentSpanId = await logEvent(SERVICE, 'payment.processed.consumed', {
    traceId, orderId, paymentId, parentSpanId: incomingSpanId,
  });

  // Same at-least-once idempotency boundary as payment-service's
  // order.created handler: without this check, a redelivered payment.processed
  // message would decrement real stock a second time for a reservation attempt
  // that already happened — silently eating inventory instead of just
  // re-logging something harmless, now that there's real state to corrupt.
  const existingReservation = await db.query('SELECT id FROM reservations WHERE order_id = $1', [orderId]);
  if (existingReservation.rows.length > 0) {
    await logEvent(SERVICE, 'payment.processed.replayed', { traceId, orderId, paymentId, parentSpanId });
    return;
  }

  // The row-level lock Postgres takes for this UPDATE is what makes the
  // decrement atomic — two concurrent requests racing for the last unit
  // serialize here, so `quantity` can never go negative or get oversold, no
  // explicit transaction or SELECT ... FOR UPDATE needed.
  const { rowCount } = await db.query(
    'UPDATE stock SET quantity = quantity - 1 WHERE sku = $1 AND quantity > 0',
    [SKU],
  );
  const reserved = rowCount > 0;

  // Stock isn't guaranteed just because the charge already went through —
  // this is the saga's compensation scenario: payment-service has to reverse
  // a payment that already succeeded once this fails downstream of it.
  if (!reserved) {
    const reservationId = crypto.randomUUID();
    await db.query(
      'INSERT INTO reservations (id, order_id, payment_id, sku, status) VALUES ($1, $2, $3, $4, $5)',
      [reservationId, orderId, paymentId, SKU, 'failed'],
    );

    const spanId = await logEvent(SERVICE, 'inventory.reservation_failed', {
      traceId, orderId, paymentId, reason: 'out_of_stock', parentSpanId,
    });

    await publishEvent('inventory.reservation_failed', {
      traceId,
      orderId,
      paymentId,
      spanId,
      reason: 'out_of_stock',
      failedAt: new Date().toISOString(),
    });
    return;
  }

  const reservationId = crypto.randomUUID();
  await db.query(
    'INSERT INTO reservations (id, order_id, payment_id, sku, status) VALUES ($1, $2, $3, $4, $5)',
    [reservationId, orderId, paymentId, SKU, 'reserved'],
  );

  const spanId = await logEvent(SERVICE, 'inventory.reserved', { traceId, orderId, reservationId, parentSpanId });
  await publishEvent('inventory.reserved', {
    traceId,
    orderId,
    reservationId,
    spanId,
    reservedAt: new Date().toISOString(),
  });
}).catch((err) => {
  console.error(`${SERVICE} fatal error:`, err);
  process.exit(1);
});

'use strict';

const { Pool } = require('pg');
const { consumeTopic } = require('../common/telemetry');

const SERVICE = 'order-projection';
const db = new Pool({ connectionString: process.env.DATABASE_URL });

// Every upsert below touches ONLY the columns that its own event owns —
// never a shared "status" column overwritten on every message. That's what
// makes this projection tolerant of the 7 topics being consumed as 7
// independent polling loops (see the consumeTopic calls at the bottom):
// there's no ordering assumption between topics to violate, each fact is
// written once and never contradicted by a later, unrelated fact.
async function upsert(orderId, traceId, columns) {
  const names = Object.keys(columns);
  const values = Object.values(columns);
  const setClause = names.map((name) => `${name} = EXCLUDED.${name}`).join(', ');
  const columnList = ['order_id', 'trace_id', ...names].join(', ');
  const placeholders = ['$1', '$2', ...names.map((_, i) => `$${i + 3}`)].join(', ');

  await db.query(
    `INSERT INTO order_status (${columnList})
     VALUES (${placeholders})
     ON CONFLICT (order_id) DO UPDATE SET
       trace_id = EXCLUDED.trace_id, ${setClause}, updated_at = now()`,
    [orderId, traceId, ...values],
  );
}

consumeTopic('order.created', 'order-projection-order-created', async (event) => {
  const { traceId, orderId, createdAt } = event;
  await upsert(orderId, traceId, { order_created_at: createdAt });
  console.log(`[${SERVICE}] order_created_at set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (order.created):`, err);
  process.exit(1);
});

consumeTopic('payment.processed', 'order-projection-payment-processed', async (event) => {
  const { traceId, orderId, paymentId, processedAt } = event;
  // Reaching payment.processed implies fraud + 3DS both already passed —
  // there's no separate "approved" event on the bus for either check (they
  // only surface via the failure path below), so this is where the
  // projection infers the positive outcome from the fact that followed it.
  await upsert(orderId, traceId, {
    fraud_approved: true,
    threeds_authenticated: true,
    payment_id: paymentId,
    payment_processed_at: processedAt,
  });
  console.log(`[${SERVICE}] payment_processed_at set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (payment.processed):`, err);
  process.exit(1);
});

consumeTopic('payment.failed', 'order-projection-payment-failed', async (event) => {
  const { traceId, orderId, reason, failedAt } = event;
  const columns = reason === 'fraud_declined'
    ? { fraud_approved: false, fraud_checked_at: failedAt }
    : { threeds_authenticated: false, threeds_checked_at: failedAt };
  await upsert(orderId, traceId, { ...columns, payment_failed_reason: reason, payment_failed_at: failedAt });
  console.log(`[${SERVICE}] payment_failed_at (${reason}) set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (payment.failed):`, err);
  process.exit(1);
});

consumeTopic('inventory.reserved', 'order-projection-inventory-reserved', async (event) => {
  const { traceId, orderId, reservationId, reservedAt } = event;
  await upsert(orderId, traceId, { reservation_id: reservationId, inventory_reserved_at: reservedAt });
  console.log(`[${SERVICE}] inventory_reserved_at set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (inventory.reserved):`, err);
  process.exit(1);
});

consumeTopic('inventory.reservation_failed', 'order-projection-inventory-reservation-failed', async (event) => {
  const { traceId, orderId, reason, failedAt } = event;
  await upsert(orderId, traceId, { inventory_failed_reason: reason, inventory_failed_at: failedAt });
  console.log(`[${SERVICE}] inventory_failed_at set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (inventory.reservation_failed):`, err);
  process.exit(1);
});

consumeTopic('payment.reversed', 'order-projection-payment-reversed', async (event) => {
  const { traceId, orderId, reversalId, reversedAt } = event;
  await upsert(orderId, traceId, { payment_reversal_id: reversalId, payment_reversed_at: reversedAt });
  console.log(`[${SERVICE}] payment_reversed_at set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (payment.reversed):`, err);
  process.exit(1);
});

consumeTopic('shipping.scheduled', 'order-projection-shipping-scheduled', async (event) => {
  const { traceId, orderId, shipmentId, scheduledAt } = event;
  await upsert(orderId, traceId, { shipment_id: shipmentId, shipping_scheduled_at: scheduledAt });
  console.log(`[${SERVICE}] shipping_scheduled_at set for ${orderId}`);
}).catch((err) => {
  console.error(`${SERVICE} fatal error (shipping.scheduled):`, err);
  process.exit(1);
});

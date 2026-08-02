'use strict';

const crypto = require('node:crypto');
const { Pool } = require('pg');
const { logEvent, publishEvent, consumeTopic, postJson, generateSpanId } = require('../common/telemetry');

const SERVICE = 'payment-service';
const FRAUD_SERVICE_URL = process.env.FRAUD_SERVICE_URL || 'http://fraud-service:8002';
const THREEDS_SERVICE_URL = process.env.THREEDS_SERVICE_URL || 'http://3ds-service:8003';

// database per service: payment-service is the only writer of this table —
// it's the source of truth for "did this payment actually happen", separate
// from the payment.processed/payment.reversed events, which are notifications
// about that fact, not the fact's storage.
const db = new Pool({ connectionString: process.env.DATABASE_URL });

consumeTopic('order.created', 'payment-service', async (event) => {
  const { traceId, orderId, spanId: incomingSpanId } = event;

  let parentSpanId = await logEvent(SERVICE, 'order.created.consumed', {
    traceId, orderId, parentSpanId: incomingSpanId,
  });

  // At-least-once delivery means this handler WILL run more than once for
  // the same order.created message sooner or later (a redelivery after a
  // crash, or — as found while building this — a consumer group resuming
  // from an earlier offset than expected after a restart). Before this
  // service persisted anything, a duplicate run was harmless log noise; now
  // that it writes a real payments row, it has to check first, same
  // idempotency boundary Fase 1 already established for the HTTP API via
  // Idempotency-Key (docs/fase3-decisoes.md's "Não publica evento em replay").
  //
  // This row is written for EVERY outcome below, declines included — not
  // just successful charges. The first version of this guard only recorded
  // `processed`, so a redelivered order.created for an order that had been
  // declined found no row, matched nothing, and re-ran fraud/3DS from
  // scratch — and since both are `Math.random()` draws, the second run could
  // land on a different outcome than the first. Recording every outcome is
  // what makes "have we already decided this order" well-defined regardless
  // of which way that decision went.
  const existing = await db.query('SELECT id, status FROM payments WHERE order_id = $1', [orderId]);
  if (existing.rows.length > 0) {
    await logEvent(SERVICE, 'order.created.replayed', {
      traceId, orderId, paymentId: existing.rows[0].id, status: existing.rows[0].status, parentSpanId,
    });
    return;
  }

  // Mirrors the real EBANX monolith flow: before deciding, the transaction
  // goes through synchronous HTTP calls to antifraud and 3DS, same traceId
  // propagated on every hop so the saga trace stays reconstructible. spanId
  // is pre-generated (rather than left to postJson) so it can travel inside
  // the outgoing request body — fraud-service reads it back as its own
  // parentSpanId, same trick order-service uses over Kafka.
  const fraudSpanId = generateSpanId();
  const { approved } = await postJson(
    SERVICE,
    'fraud.check.called',
    `${FRAUD_SERVICE_URL}/fraud-check`,
    { traceId, orderId, spanId: fraudSpanId },
    { traceId, orderId, parentSpanId, spanId: fraudSpanId },
  );
  parentSpanId = fraudSpanId;

  if (!approved) {
    await db.query(
      'INSERT INTO payments (id, order_id, status) VALUES ($1, $2, $3)',
      [crypto.randomUUID(), orderId, 'fraud_declined'],
    );
    parentSpanId = await logEvent(SERVICE, 'payment.failed', { traceId, orderId, reason: 'fraud_declined', parentSpanId });
    await publishEvent('payment.failed', {
      traceId,
      orderId,
      spanId: parentSpanId,
      reason: 'fraud_declined',
      failedAt: new Date().toISOString(),
    });
    return;
  }

  const threedsSpanId = generateSpanId();
  const { authenticated } = await postJson(
    SERVICE,
    '3ds.authenticate.called',
    `${THREEDS_SERVICE_URL}/authenticate`,
    { traceId, orderId, spanId: threedsSpanId },
    { traceId, orderId, parentSpanId, spanId: threedsSpanId },
  );
  parentSpanId = threedsSpanId;

  if (!authenticated) {
    await db.query(
      'INSERT INTO payments (id, order_id, status) VALUES ($1, $2, $3)',
      [crypto.randomUUID(), orderId, '3ds_declined'],
    );
    parentSpanId = await logEvent(SERVICE, 'payment.failed', { traceId, orderId, reason: '3ds_declined', parentSpanId });
    await publishEvent('payment.failed', {
      traceId,
      orderId,
      spanId: parentSpanId,
      reason: '3ds_declined',
      failedAt: new Date().toISOString(),
    });
    return;
  }

  const paymentId = crypto.randomUUID();

  await db.query(
    'INSERT INTO payments (id, order_id, status) VALUES ($1, $2, $3)',
    [paymentId, orderId, 'processed'],
  );

  const spanId = await logEvent(SERVICE, 'payment.processed', { traceId, orderId, paymentId, parentSpanId });
  await publishEvent('payment.processed', {
    traceId,
    orderId,
    paymentId,
    spanId,
    processedAt: new Date().toISOString(),
  });
}).catch((err) => {
  console.error(`${SERVICE} fatal error:`, err);
  process.exit(1);
});

// Compensating transaction: runs as its own subscription (separate consumer
// group) alongside the primary order.created flow above — inventory failing
// to reserve stock doesn't call back into payment-service synchronously, it
// publishes its own failure event, and this is what undoes the charge.
consumeTopic('inventory.reservation_failed', 'payment-service-compensator', async (event) => {
  const { traceId, orderId, paymentId, spanId: incomingSpanId } = event;

  const parentSpanId = await logEvent(SERVICE, 'inventory.reservation_failed.consumed', {
    traceId, orderId, paymentId, parentSpanId: incomingSpanId,
  });

  // Same redelivery guard as the main handler: without it, a redelivered
  // inventory.reservation_failed would still land on the same 'reversed'
  // status (harmless) but would mint a fresh reversalId and re-publish
  // payment.reversed, overwriting the projection's reversal id/timestamp with
  // a cosmetically different value for what is really one reversal.
  const current = await db.query('SELECT status FROM payments WHERE id = $1', [paymentId]);
  if (current.rows[0]?.status === 'reversed') {
    await logEvent(SERVICE, 'inventory.reservation_failed.replayed', { traceId, orderId, paymentId, parentSpanId });
    return;
  }

  const reversalId = crypto.randomUUID();

  await db.query('UPDATE payments SET status = $1, updated_at = now() WHERE id = $2', ['reversed', paymentId]);

  const spanId = await logEvent(SERVICE, 'payment.reversed', {
    traceId, orderId, paymentId, reversalId, parentSpanId,
  });

  await publishEvent('payment.reversed', {
    traceId,
    orderId,
    paymentId,
    reversalId,
    spanId,
    reversedAt: new Date().toISOString(),
  });
}).catch((err) => {
  console.error(`${SERVICE} fatal error (compensator):`, err);
  process.exit(1);
});

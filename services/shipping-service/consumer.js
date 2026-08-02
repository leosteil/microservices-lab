'use strict';

const crypto = require('node:crypto');
const { logEvent, publishEvent, consumeTopic } = require('../common/telemetry');

const SERVICE = 'shipping-service';

consumeTopic('inventory.reserved', 'shipping-service', async (event) => {
  const { traceId, orderId, reservationId, spanId: incomingSpanId } = event;

  const parentSpanId = await logEvent(SERVICE, 'inventory.reserved.consumed', {
    traceId, orderId, reservationId, parentSpanId: incomingSpanId,
  });

  const shipmentId = crypto.randomUUID();

  const spanId = await logEvent(SERVICE, 'shipping.scheduled', { traceId, orderId, shipmentId, parentSpanId });
  await publishEvent('shipping.scheduled', {
    traceId,
    orderId,
    shipmentId,
    spanId,
    scheduledAt: new Date().toISOString(),
  });
}).catch((err) => {
  console.error(`${SERVICE} fatal error:`, err);
  process.exit(1);
});

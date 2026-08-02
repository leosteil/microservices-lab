'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { publishEvent, respondJson, generateSpanId } = require('../common/telemetry');

const PORT = process.env.PORT || 8001;
const SERVICE = 'order-service';

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200);
    res.end('ok');
    return;
  }

  if (req.method === 'POST' && req.url === '/orders') {
    const startedAt = Date.now();
    const traceId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    // Generated ahead of the publish (rather than left to logEvent) so the
    // exact same spanId that ends up on the order.created span is the one
    // embedded in the Kafka payload — payment-service reads it back as its
    // parentSpanId, which is what turns the trace into a call tree.
    const spanId = generateSpanId();

    try {
      await publishEvent('order.created', {
        traceId,
        orderId,
        spanId,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      await respondJson(SERVICE, 'order.created.publish_failed', {
        req,
        reqBody: null,
        res,
        status: 502,
        startedAt,
        body: { error: 'failed to publish order.created' },
        fields: { traceId, orderId, error: err.message },
      });
      return;
    }

    await respondJson(SERVICE, 'order.created', {
      req,
      reqBody: null,
      res,
      status: 201,
      startedAt,
      body: { orderId, traceId },
      fields: { traceId, orderId, spanId },
    });
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`${SERVICE} listening on :${PORT}`);
});

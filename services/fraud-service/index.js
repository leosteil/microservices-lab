'use strict';

const http = require('node:http');
const { callExternalProvider, readJsonBody, respondJson, generateSpanId } = require('../common/telemetry');

const PORT = process.env.PORT || 8002;
const SERVICE = 'fraud-service';
const REJECT_RATE = 0.15;

async function handleFraudCheck(req, res) {
  const startedAt = Date.now();
  const body = await readJsonBody(req);
  const { traceId, orderId, spanId: parentSpanId } = body;

  // Pre-generated so it can be this handler's own span (spanning the whole
  // request, same as its startedAt) while also being the parent of the
  // provider call nested inside it — a real-duration span can't correctly be
  // a *child* of something that only covers part of its own timeframe.
  const spanId = generateSpanId();

  try {
    await callExternalProvider(
      SERVICE,
      'fraud.check.provider_called',
      { traceId, orderId, provider: 'fraud-bureau-fake' },
      { traceId, orderId, parentSpanId: spanId },
    );
  } catch (err) {
    await respondJson(SERVICE, 'fraud.check.failed', {
      req,
      reqBody: body,
      res,
      status: 502,
      startedAt,
      body: { error: 'fraud provider unreachable' },
      fields: { traceId, orderId, error: err.message, parentSpanId, spanId },
    });
    return;
  }

  const approved = Math.random() >= REJECT_RATE;

  await respondJson(SERVICE, 'fraud.checked', {
    req,
    reqBody: body,
    res,
    status: 200,
    startedAt,
    body: { approved },
    fields: { traceId, orderId, approved, parentSpanId, spanId },
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200);
    res.end('ok');
    return;
  }

  if (req.method === 'POST' && req.url === '/fraud-check') {
    await handleFraudCheck(req, res);
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`${SERVICE} listening on :${PORT}`);
});

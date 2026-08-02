'use strict';

const http = require('node:http');
const { callExternalProvider, readJsonBody, respondJson, generateSpanId } = require('../common/telemetry');

const PORT = process.env.PORT || 8003;
const SERVICE = '3ds-service';
const REJECT_RATE = 0.1;

async function handleAuthenticate(req, res) {
  const startedAt = Date.now();
  const body = await readJsonBody(req);
  const { traceId, orderId, spanId: parentSpanId } = body;

  // Same reasoning as fraud-service: pre-generated so this handler's own
  // (real-duration) span can be the *parent* of the provider call nested
  // inside it, instead of the other way around.
  const spanId = generateSpanId();

  try {
    await callExternalProvider(
      SERVICE,
      '3ds.authentication.provider_called',
      { traceId, orderId, provider: 'acs-fake' },
      { traceId, orderId, parentSpanId: spanId },
    );
  } catch (err) {
    await respondJson(SERVICE, '3ds.authentication.failed', {
      req,
      reqBody: body,
      res,
      status: 502,
      startedAt,
      body: { error: '3ds provider unreachable' },
      fields: { traceId, orderId, error: err.message, parentSpanId, spanId },
    });
    return;
  }

  const authenticated = Math.random() >= REJECT_RATE;

  await respondJson(SERVICE, '3ds.authenticated', {
    req,
    reqBody: body,
    res,
    status: 200,
    startedAt,
    body: { authenticated },
    fields: { traceId, orderId, authenticated, parentSpanId, spanId },
  });
}

// A real 3DS Server (e.g. Netcetera's) exposes several endpoints beyond
// authentication — versioning, challenge request/response, challenge-cancelled,
// plus RReq/RRes webhooks — see
// https://3dss.netcetera.com/3dsserver/doc/2.14.1.2/integration-manual/.
// Only authentication is implemented; this table is where the others get
// added later, each as its own handler, without touching the server below.
const routes = {
  'POST /authenticate': handleAuthenticate,
};

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200);
    res.end('ok');
    return;
  }

  const handler = routes[`${req.method} ${req.url}`];

  if (!handler) {
    res.writeHead(404);
    res.end();
    return;
  }

  await handler(req, res);
});

server.listen(PORT, () => {
  console.log(`${SERVICE} listening on :${PORT}`);
});

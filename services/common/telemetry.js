'use strict';

const crypto = require('node:crypto');

const OPENSEARCH_URL = process.env.OPENSEARCH_URL || 'http://opensearch:9200';
const REDPANDA_REST_URL = process.env.REDPANDA_REST_URL || 'http://redpanda:8082';
const EXTERNAL_PROVIDER_URL = process.env.EXTERNAL_PROVIDER_URL || 'https://httpbin.org/post';
const JAEGER_OTLP_URL = process.env.JAEGER_OTLP_URL || 'http://jaeger:4318/v1/traces';

function generateSpanId() {
  return crypto.randomBytes(8).toString('hex');
}

// Resolves this event's own spanId (caller-supplied, so it can be embedded in
// an outgoing Kafka/HTTP payload ahead of time, or freshly generated) and
// returns it so callers can chain it forward as the next step's parentSpanId.
async function logEvent(service, event, fields = {}) {
  const spanId = fields.spanId || generateSpanId();
  const doc = { service, event, timestamp: new Date().toISOString(), ...fields, spanId };

  console.log(`[${service}] ${event}`, fields);

  try {
    const res = await fetch(`${OPENSEARCH_URL}/saga-logs/_doc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(doc),
    });

    if (!res.ok) {
      console.error(`[${service}] OpenSearch rejected log: ${res.status} ${await res.text()}`);
    }
  } catch (err) {
    console.error(`[${service}] failed to reach OpenSearch:`, err.message);
  }

  await emitSpan(service, event, doc);

  return spanId;
}

const SPAN_META_KEYS = new Set([
  'service', 'event', 'timestamp', 'traceId', 'spanId', 'parentSpanId', 'spanStartedAt', 'spanKind',
]);

// Every saga's traceId is a UUID (16 bytes) and OTel trace IDs are also 16
// bytes, so the existing traceId becomes the trace ID as-is (dashes
// stripped) — no separate tracing identity to wire through the saga on top
// of the one it already carries. parentSpanId (propagated the same way
// traceId already is — via the request/event payload) is what turns the
// flat per-trace span list into an actual call tree in Jaeger.
async function emitSpan(service, name, fields) {
  const traceId = fields && fields.traceId;

  if (!traceId) return;

  const startMs = fields.spanStartedAt || Date.now();
  const endMs = Date.now();

  const attributes = Object.entries(fields)
    .filter(([key, value]) => !SPAN_META_KEYS.has(key) && value !== null && typeof value !== 'object')
    .map(([key, value]) => ({ key, value: { stringValue: String(value) } }));

  const span = {
    traceId: traceId.replace(/-/g, ''),
    spanId: fields.spanId,
    ...(fields.parentSpanId ? { parentSpanId: fields.parentSpanId } : {}),
    name,
    kind: fields.spanKind || 1, // default SPAN_KIND_INTERNAL
    startTimeUnixNano: (BigInt(startMs) * 1000000n).toString(),
    endTimeUnixNano: (BigInt(endMs) * 1000000n).toString(),
    attributes,
  };

  try {
    const res = await fetch(JAEGER_OTLP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resourceSpans: [{
          resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
          scopeSpans: [{ scope: { name: 'saga-lab' }, spans: [span] }],
        }],
      }),
    });

    if (!res.ok) {
      console.error(`[${service}] Jaeger rejected span: ${res.status} ${await res.text()}`);
    }
  } catch (err) {
    console.error(`[${service}] failed to reach Jaeger:`, err.message);
  }
}

async function publishEvent(topic, payload) {
  const res = await fetch(`${REDPANDA_REST_URL}/topics/${topic}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.kafka.json.v2+json' },
    body: JSON.stringify({ records: [{ value: payload }] }),
  });

  if (!res.ok) {
    throw new Error(`publishEvent failed for topic "${topic}": ${res.status} ${await res.text()}`);
  }
}

// Polls the topic forever via Redpanda's Kafka REST proxy (Pandaproxy),
// committing offsets only after the handler resolves — mirrors manual-ack
// semantics so a crash mid-handler causes a redelivery, not a silent drop.
async function consumeTopic(topic, groupId, handler) {
  const instanceName = `${groupId}-${crypto.randomUUID()}`;

  const createRes = await fetch(`${REDPANDA_REST_URL}/consumers/${groupId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.kafka.v2+json' },
    body: JSON.stringify({
      name: instanceName,
      format: 'json',
      'auto.offset.reset': 'earliest',
      'auto.commit.enable': 'false',
    }),
  });

  if (!createRes.ok) {
    throw new Error(`Failed to create consumer instance for "${topic}": ${createRes.status} ${await createRes.text()}`);
  }

  const { base_uri: baseUri } = await createRes.json();

  const subscribeRes = await fetch(`${baseUri}/subscription`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.kafka.v2+json' },
    body: JSON.stringify({ topics: [topic] }),
  });

  if (!subscribeRes.ok) {
    throw new Error(`Failed to subscribe to "${topic}": ${subscribeRes.status} ${await subscribeRes.text()}`);
  }

  console.log(`Subscribed to "${topic}" as ${instanceName}, polling...`);

  for (;;) {
    try {
      const res = await fetch(`${baseUri}/records?timeout=5000`, {
        headers: { Accept: 'application/vnd.kafka.json.v2+json' },
      });

      if (!res.ok) {
        console.error(`Poll on "${topic}" failed: ${res.status} ${await res.text()}`);
        await sleep(2000);
        continue;
      }

      const records = await res.json();

      for (const record of records) {
        await handler(record.value);
      }

      if (records.length > 0) {
        await fetch(`${baseUri}/offsets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/vnd.kafka.v2+json' },
        });
      }
    } catch (err) {
      console.error(`Error polling "${topic}":`, err.message);
      await sleep(2000);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Headers as an array of {name, value} instead of an object — an object would
// hand OpenSearch a new dynamic field per distinct header name across all
// services and blow up the index mapping.
function headersToArray(headers) {
  if (!headers) return [];

  const entries = typeof headers.entries === 'function' ? headers.entries() : Object.entries(headers);

  return Array.from(entries, ([name, value]) => ({ name, value }));
}

function safeJsonParse(text) {
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function readJsonBody(req) {
  let raw = '';

  for await (const chunk of req) raw += chunk;

  return raw ? JSON.parse(raw) : {};
}

// Logs one document per HTTP exchange, with `request` and `response` as their
// own nested JSON objects (method/url/headers/body, and status/headers/body)
// instead of flat fields that would collide between the two directions or
// bury the actual body under an ambiguous shared key. Called once, after the
// response is decided, so request and response never split into separate
// log entries for the same exchange. `startedAt` (captured by the caller
// before it started doing work) gives the emitted span its real duration
// instead of a zero-width point-in-time marker.
async function respondJson(service, event, { req, reqBody, res, status, body, fields = {}, startedAt }) {
  const responseHeaders = { 'Content-Type': 'application/json' };

  const spanId = await logEvent(service, event, {
    ...fields,
    spanStartedAt: startedAt,
    spanKind: 2, // SPAN_KIND_SERVER
    request: {
      method: req.method,
      url: req.url,
      headers: headersToArray(req.headers),
      body: reqBody,
    },
    response: {
      status,
      headers: headersToArray(responseHeaders),
      body,
    },
  });

  res.writeHead(status, responseHeaders);
  res.end(JSON.stringify(body));

  return spanId;
}

// Client-side counterpart of respondJson: fires an outgoing call and logs the
// full exchange (request + response, each its own nested object) in a single
// entry once the response has arrived, with the call's real duration. Returns
// the response body merged with the spanId this call was logged under, so the
// caller can chain it forward as the next step's parentSpanId.
async function postJson(service, event, url, payload, fields = {}) {
  const startedAt = Date.now();
  const requestHeaders = { 'Content-Type': 'application/json' };

  const res = await fetch(url, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(payload),
  });

  const rawBody = await res.text();
  const parsedBody = safeJsonParse(rawBody);

  const spanId = await logEvent(service, event, {
    ...fields,
    spanStartedAt: startedAt,
    spanKind: 3, // SPAN_KIND_CLIENT
    request: {
      method: 'POST',
      url,
      headers: headersToArray(requestHeaders),
      body: payload,
    },
    response: {
      status: res.status,
      headers: headersToArray(res.headers),
      body: parsedBody,
    },
  });

  if (!res.ok) {
    throw new Error(`postJson ${url} failed: ${res.status} ${rawBody}`);
  }

  const result = parsedBody && typeof parsedBody === 'object' ? parsedBody : {};

  return { ...result, spanId };
}

// Stands in for a real third-party integration (3DS ACS, antifraud bureau, etc).
// Both fake provider services hit this same public echo endpoint so their calls
// show up as genuine outbound HTTP in traces, without depending on a real vendor.
async function callExternalProvider(service, event, payload, fields = {}) {
  return postJson(service, event, EXTERNAL_PROVIDER_URL, payload, fields);
}

module.exports = {
  logEvent,
  publishEvent,
  consumeTopic,
  callExternalProvider,
  postJson,
  headersToArray,
  readJsonBody,
  respondJson,
  generateSpanId,
};

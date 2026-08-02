'use strict';

const http = require('node:http');
const { Pool } = require('pg');

const PORT = process.env.PORT || 8005;
const SERVICE = 'order-projection';
const db = new Pool({ connectionString: process.env.DATABASE_URL });

// The whole point of this read model: derive "where is this order right now"
// from which columns are populated, instead of trusting a single stored
// status field that some event handler might have set out of order.
function deriveStatus(row) {
  if (row.shipping_scheduled_at) return 'completed';
  if (row.payment_reversed_at) return 'failed_and_reversed';
  if (row.inventory_failed_at) return 'failed';
  if (row.payment_processed_at) return 'processing';
  if (row.payment_failed_at) return 'declined';
  if (row.order_created_at) return 'pending';
  return 'unknown';
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200);
    res.end('ok');
    return;
  }

  const match = req.method === 'GET' && req.url.match(/^\/orders\/([0-9a-fA-F-]{36})$/);

  if (match) {
    const orderId = match[1];

    try {
      const { rows } = await db.query('SELECT * FROM order_status WHERE order_id = $1', [orderId]);

      res.writeHead(rows.length ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows.length ? { status: deriveStatus(rows[0]), ...rows[0] } : { error: 'order not found' }));
    } catch (err) {
      console.error(`[${SERVICE}] query failed:`, err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal error' }));
    }
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`${SERVICE} listening on :${PORT}`);
});

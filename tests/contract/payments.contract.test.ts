import request from "supertest";
import { randomUUID } from "crypto";
import { app } from "../../src/app";
import { pool } from "../../src/db";

const apiKey = process.env.API_KEY as string;

/**
 * Teste de contrato: importa o `app` (sem listen, ver src/app.ts) e bate nele via
 * supertest, contra o MySQL real do docker-compose. Isso responde a pergunta do spec —
 * "o que garante que a API não quebra silenciosamente" — porque valida o que um cliente
 * de verdade veria: status code, headers e formato do JSON, não implementação interna.
 *
 * Precisa rodar com o banco no ar (`docker compose up -d db`) e as mesmas env vars do
 * container (API_KEY, DB_HOST=db) — por isso o jeito recomendado de rodar isto é dentro
 * do container (`docker compose run --rm api npm test`), não direto no host, já que
 * `DB_HOST=db` só resolve dentro da rede do docker compose.
 */
describe("POST /api/v1/payments (contract)", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("rejects requests without an API key", async () => {
    const res = await request(app)
      .post("/api/v1/payments")
      .set("Idempotency-Key", randomUUID())
      .send({ amountCents: 1000, currency: "BRL" });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects requests without an Idempotency-Key header", async () => {
    const res = await request(app)
      .post("/api/v1/payments")
      .set("X-Api-Key", apiKey)
      .send({ amountCents: 1000, currency: "BRL" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("IDEMPOTENCY_KEY_MISSING");
  });

  it("rejects an invalid body", async () => {
    const res = await request(app)
      .post("/api/v1/payments")
      .set("X-Api-Key", apiKey)
      .set("Idempotency-Key", randomUUID())
      .send({ amountCents: -5, currency: "XX" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("creates a payment, replays on a repeated key, and conflicts on a reused key with a different body", async () => {
    const idempotencyKey = randomUUID();
    const body = { amountCents: 2500, currency: "BRL", description: "assinatura mensal" };

    const created = await request(app)
      .post("/api/v1/payments")
      .set("X-Api-Key", apiKey)
      .set("Idempotency-Key", idempotencyKey)
      .send(body);

    expect(created.status).toBe(201);
    expect(created.body.status).toBe("pending");
    expect(created.headers["idempotent-replay"]).toBeUndefined();
    expect(created.headers["x-request-id"]).toBeTruthy();

    const replay = await request(app)
      .post("/api/v1/payments")
      .set("X-Api-Key", apiKey)
      .set("Idempotency-Key", idempotencyKey)
      .send(body);

    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(created.body.id);
    expect(replay.headers["idempotent-replay"]).toBe("true");

    const conflict = await request(app)
      .post("/api/v1/payments")
      .set("X-Api-Key", apiKey)
      .set("Idempotency-Key", idempotencyKey)
      .send({ ...body, amountCents: 999 });

    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    const fetched = await request(app)
      .get(`/api/v1/payments/${created.body.id}`)
      .set("X-Api-Key", apiKey);

    expect(fetched.status).toBe(200);
    expect(fetched.body.id).toBe(created.body.id);
  });

  it("echoes back a caller-supplied X-Request-Id instead of generating a new one", async () => {
    const callerRequestId = randomUUID();

    const res = await request(app)
      .get(`/api/v1/payments/${randomUUID()}`)
      .set("X-Api-Key", apiKey)
      .set("X-Request-Id", callerRequestId);

    expect(res.headers["x-request-id"]).toBe(callerRequestId);
  });

  it("returns 404 for an unknown payment id", async () => {
    const res = await request(app)
      .get(`/api/v1/payments/${randomUUID()}`)
      .set("X-Api-Key", apiKey);

    expect(res.status).toBe(404);
  });
});

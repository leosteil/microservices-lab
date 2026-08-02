import pino from "pino";
import { randomUUID } from "crypto";
import { handlePaymentCreatedEvent } from "../../src/handler";

// Logger real do pino, mas escrevendo pra um destino silencioso — queremos os efeitos
// colaterais de log de verdade rodando (é parte do que estamos testando), só não
// poluindo a saída do test runner.
const silentLogger = pino({ level: "silent" });

function validEventBuffer(overrides: Partial<{ eventId: string; correlationId: string }> = {}) {
  const event = {
    eventId: overrides.eventId ?? randomUUID(),
    eventType: "payment.created" as const,
    occurredAt: new Date().toISOString(),
    correlationId: overrides.correlationId ?? "req-1",
    data: { paymentId: randomUUID(), amountCents: 1000, currency: "BRL", status: "pending" },
  };
  return Buffer.from(JSON.stringify(event));
}

describe("handlePaymentCreatedEvent", () => {
  it("acks a well-formed, never-seen event", () => {
    const seen = new Set<string>();

    const result = handlePaymentCreatedEvent(validEventBuffer(), seen, silentLogger);

    expect(result).toEqual({ outcome: "ack" });
  });

  it("marks the event id as seen after processing it", () => {
    const seen = new Set<string>();
    const eventId = randomUUID();

    handlePaymentCreatedEvent(validEventBuffer({ eventId }), seen, silentLogger);

    expect(seen.has(eventId)).toBe(true);
  });

  it("acks (without reprocessing) a duplicate event id — simulates at-least-once redelivery", () => {
    const seen = new Set<string>();
    const eventId = randomUUID();
    const buffer = validEventBuffer({ eventId });

    const first = handlePaymentCreatedEvent(buffer, seen, silentLogger);
    const second = handlePaymentCreatedEvent(buffer, seen, silentLogger);

    expect(first).toEqual({ outcome: "ack" });
    expect(second).toEqual({ outcome: "ack" });
  });

  it("nacks without requeue on malformed JSON (poison message, not a transient failure)", () => {
    const seen = new Set<string>();
    const garbage = Buffer.from("{not valid json");

    const result = handlePaymentCreatedEvent(garbage, seen, silentLogger);

    expect(result).toEqual({ outcome: "nack", requeue: false });
  });

  it("nacks without requeue when the payload doesn't match the expected event schema", () => {
    const seen = new Set<string>();
    const wrongShape = Buffer.from(JSON.stringify({ hello: "world" }));

    const result = handlePaymentCreatedEvent(wrongShape, seen, silentLogger);

    expect(result).toEqual({ outcome: "nack", requeue: false });
  });
});

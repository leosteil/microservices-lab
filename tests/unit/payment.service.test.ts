import { PaymentService } from "../../src/services/payment.service";
import { IPaymentRepository } from "../../src/repositories/payment.repository";
import { Payment } from "../../src/types/payment";
import { IdempotencyConflictError } from "../../src/errors/domain-errors";
import { CreatePaymentInput } from "../../src/validation/payment.schema";
import { IEventPublisher } from "../../src/messaging/eventPublisher";
import { PAYMENT_CREATED_ROUTING_KEY } from "../../src/messaging/events";

/**
 * Fake em memória, não mock de biblioteca: o Service só conhece a interface
 * IPaymentRepository, então substituir a implementação real por esta aqui não exige
 * nenhuma configuração de framework de mock — é só outra classe que satisfaz o
 * contrato. Isso é o ganho concreto de programar contra interface, não contra classe
 * concreta.
 */
class FakePaymentRepository implements IPaymentRepository {
  protected byIdempotencyKey = new Map<string, Payment>();
  protected byId = new Map<string, Payment>();

  async findByIdempotencyKey(key: string): Promise<Payment | null> {
    return this.byIdempotencyKey.get(key) ?? null;
  }

  async findById(id: string): Promise<Payment | null> {
    return this.byId.get(id) ?? null;
  }

  async insert(payment: Payment): Promise<void> {
    this.byIdempotencyKey.set(payment.idempotencyKey, payment);
    this.byId.set(payment.id, payment);
  }
}

/**
 * Simula a race condition real: entre o SELECT e o INSERT do PaymentService, outra
 * requisição "vence" e insere primeiro com a mesma Idempotency-Key. No banco real isso
 * apareceria como uma violação de UNIQUE constraint; aqui simulamos o mesmo efeito sem
 * precisar de duas conexões MySQL concorrentes de verdade.
 */
class RacyFakeRepository extends FakePaymentRepository {
  private raceAlreadyHappened = false;

  async insert(payment: Payment): Promise<void> {
    if (!this.raceAlreadyHappened) {
      this.raceAlreadyHappened = true;
      await super.insert({ ...payment, id: "winner-id" });
      const duplicateError = new Error("Duplicate entry") as Error & { code: string };
      duplicateError.code = "ER_DUP_ENTRY";
      throw duplicateError;
    }
    return super.insert(payment);
  }
}

/**
 * Mesmo espírito do FakePaymentRepository: PaymentService só conhece a interface
 * IEventPublisher, então este fake em memória grava os eventos publicados sem precisar
 * de um RabbitMQ real subindo durante o teste unitário.
 */
class FakeEventPublisher implements IEventPublisher {
  published: Array<{ routingKey: string; event: unknown }> = [];

  async publish(routingKey: string, event: unknown): Promise<void> {
    this.published.push({ routingKey, event });
  }
}

const validInput: CreatePaymentInput = {
  amountCents: 15000,
  currency: "BRL",
};

describe("PaymentService", () => {
  it("creates a new payment on the first request", async () => {
    const service = new PaymentService(new FakePaymentRepository(), new FakeEventPublisher());

    const { payment, replayed } = await service.createPayment(validInput, "key-1", "req-1");

    expect(replayed).toBe(false);
    expect(payment.status).toBe("pending");
    expect(payment.amountCents).toBe(15000);
  });

  it("publishes a payment.created event with the correlation id on the happy path", async () => {
    const publisher = new FakeEventPublisher();
    const service = new PaymentService(new FakePaymentRepository(), publisher);

    const { payment } = await service.createPayment(validInput, "key-1", "req-1");

    expect(publisher.published).toHaveLength(1);
    expect(publisher.published[0].routingKey).toBe(PAYMENT_CREATED_ROUTING_KEY);
    expect(publisher.published[0].event).toMatchObject({
      eventType: "payment.created",
      correlationId: "req-1",
      data: { paymentId: payment.id, amountCents: 15000 },
    });
  });

  it("replays the same payment when the idempotency key repeats with the same body", async () => {
    const service = new PaymentService(new FakePaymentRepository(), new FakeEventPublisher());

    const first = await service.createPayment(validInput, "key-1", "req-1");
    const second = await service.createPayment(validInput, "key-1", "req-2");

    expect(second.replayed).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
  });

  it("does not publish a new event on replay", async () => {
    const publisher = new FakeEventPublisher();
    const service = new PaymentService(new FakePaymentRepository(), publisher);

    await service.createPayment(validInput, "key-1", "req-1");
    await service.createPayment(validInput, "key-1", "req-2");

    expect(publisher.published).toHaveLength(1);
  });

  it("rejects reusing the same idempotency key with a different body", async () => {
    const service = new PaymentService(new FakePaymentRepository(), new FakeEventPublisher());
    await service.createPayment(validInput, "key-1", "req-1");

    await expect(
      service.createPayment({ ...validInput, amountCents: 99999 }, "key-1", "req-2")
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
  });

  it("treats a duplicate-key race as a replay when the winning insert matches", async () => {
    const service = new PaymentService(new RacyFakeRepository(), new FakeEventPublisher());

    const result = await service.createPayment(validInput, "key-1", "req-1");

    expect(result.replayed).toBe(true);
    expect(result.payment.id).toBe("winner-id");
  });

  it("does not fail payment creation when the event publisher throws", async () => {
    class FailingPublisher implements IEventPublisher {
      async publish(): Promise<void> {
        throw new Error("broker unreachable");
      }
    }
    const service = new PaymentService(new FakePaymentRepository(), new FailingPublisher());

    const { replayed } = await service.createPayment(validInput, "key-1", "req-1");

    expect(replayed).toBe(false);
  });
});

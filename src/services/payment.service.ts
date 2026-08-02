import { createHash, randomUUID } from "crypto";
import { CreatePaymentInput } from "../validation/payment.schema";
import { Payment } from "../types/payment";
import {
  IPaymentRepository,
  isDuplicateEntryError,
} from "../repositories/payment.repository";
import { IdempotencyConflictError } from "../errors/domain-errors";
import { IEventPublisher } from "../messaging/eventPublisher";
import { buildPaymentCreatedEvent, PAYMENT_CREATED_ROUTING_KEY } from "../messaging/events";
import { logger } from "../logger";

export interface CreatePaymentResult {
  payment: Payment;
  replayed: boolean;
}

/**
 * JSON.stringify com as chaves na mesma ordem sempre — o hash não pode depender da
 * ordem em que o cliente serializou o body, senão dois requests logicamente idênticos
 * teriam hashes diferentes e a checagem de idempotência ficaria inútil.
 */
// Exportada (não é só um detalhe interno) porque o teste unitário da corrida de
// idempotência precisa gerar o mesmo hash que o service geraria — duplicar essa lógica
// no teste correria o risco de divergir da implementação real e o teste passar mesmo
// com um bug de verdade no hashing.
export function hashRequest(input: CreatePaymentInput): string {
  const normalized = JSON.stringify({
    amountCents: input.amountCents,
    currency: input.currency,
    description: input.description ?? null,
  });
  return createHash("sha256").update(normalized).digest("hex");
}

export class PaymentService {
  constructor(
    private readonly repository: IPaymentRepository,
    private readonly eventPublisher: IEventPublisher
  ) {}

  async createPayment(
    input: CreatePaymentInput,
    idempotencyKey: string,
    correlationId: string
  ): Promise<CreatePaymentResult> {
    const requestHash = hashRequest(input);

    const existing = await this.repository.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      // Replay: nenhum pagamento novo foi criado, então nenhum evento novo é publicado.
      // Publicar de novo aqui violaria a própria idempotência que este método garante —
      // o consumidor (ex.: Notificações) reagiria como se fosse uma nova transação.
      return this.resolveExisting(existing, requestHash, idempotencyKey);
    }

    const payment: Payment = {
      id: randomUUID(),
      idempotencyKey,
      requestHash,
      amountCents: input.amountCents,
      currency: input.currency,
      description: input.description ?? null,
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    try {
      await this.repository.insert(payment);
    } catch (err) {
      // Duas requisições concorrentes com a mesma Idempotency-Key podem ambas passar
      // pelo findByIdempotencyKey acima antes de qualquer uma inserir (check-then-act
      // clássico). Quem garante unicidade de verdade é a constraint UNIQUE do banco;
      // quando ela dispara aqui, tratamos exatamente como se já tivéssemos achado o
      // registro na consulta inicial.
      if (isDuplicateEntryError(err)) {
        const winner = await this.repository.findByIdempotencyKey(idempotencyKey);
        if (winner) {
          return this.resolveExisting(winner, requestHash, idempotencyKey);
        }
      }
      throw err;
    }

    await this.publishPaymentCreated(payment, correlationId);

    return { payment, replayed: false };
  }

  /**
   * O insert no MySQL e o publish no RabbitMQ não são atômicos (o clássico "dual write
   * problem" de sistemas distribuídos) — não há transação que cubra os dois. Se o
   * publish falhar aqui, o pagamento já foi persistido de verdade; derrubar a resposta
   * HTTP por causa disso seria pior do que simplesmente perder a notificação desta vez.
   * Por isso logamos e seguimos, em vez de propagar o erro. A solução completa pra esse
   * gap é o Outbox Pattern (gravar o evento na mesma transação do pagamento e ter um
   * processo separado relendo e publicando com retry) — fora de escopo da Fase 3,
   * revisitado quando a Fase 4 introduzir Saga e consistência eventual.
   */
  private async publishPaymentCreated(payment: Payment, correlationId: string): Promise<void> {
    const event = buildPaymentCreatedEvent(payment, correlationId);
    try {
      await this.eventPublisher.publish(PAYMENT_CREATED_ROUTING_KEY, event);
    } catch (err) {
      logger.error({ err, correlationId, paymentId: payment.id }, "failed to publish payment.created event");
    }
  }

  async getPayment(id: string): Promise<Payment | null> {
    return this.repository.findById(id);
  }

  private resolveExisting(
    existing: Payment,
    requestHash: string,
    idempotencyKey: string
  ): CreatePaymentResult {
    if (existing.requestHash !== requestHash) {
      throw new IdempotencyConflictError(idempotencyKey);
    }
    return { payment: existing, replayed: true };
  }
}

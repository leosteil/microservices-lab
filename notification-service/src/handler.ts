import type { Logger } from "pino";
import { paymentCreatedEventSchema } from "./messaging/event.schema";

export type HandleOutcome =
  | { outcome: "ack" }
  // `requeue: false` é pra mensagem permanentemente inválida (JSON quebrado, schema
  // errado) — devolver pra fila só causaria um "poison message" reentregue pra sempre,
  // já que o conteúdo nunca vai passar a ser válido sozinho. Uma Dead-Letter Queue de
  // verdade (conceito da Fase 6) é o jeito correto de isolar esse caso; fora de escopo
  // aqui, então só descartamos.
  | { outcome: "nack"; requeue: false };

/**
 * Lógica pura: recebe o buffer bruto da mensagem, o Set de eventIds já processados
 * (deduplicação em memória) e um logger. Não conhece amqplib nem canal/conexão — é o
 * que permite testar sem broker real, no mesmo espírito de separar PaymentService de
 * PaymentRepository na API.
 *
 * NÃO cobre falha transitória no "processamento" em si (ex.: uma chamada de rede pra um
 * provedor de e-mail real que falha) — aqui "processar" é só logar, então essa falha não
 * existe neste estudo. Um consumidor de produção precisaria de um terceiro caminho,
 * `{ outcome: "nack", requeue: true }`, pra esse tipo de erro transitório.
 */
export function handlePaymentCreatedEvent(
  rawContent: Buffer,
  seenEventIds: Set<string>,
  baseLogger: Logger
): HandleOutcome {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent.toString("utf-8"));
  } catch (err) {
    baseLogger.error({ err }, "malformed event payload, discarding");
    return { outcome: "nack", requeue: false };
  }

  const result = paymentCreatedEventSchema.safeParse(parsedJson);
  if (!result.success) {
    baseLogger.error({ issues: result.error.issues }, "event failed schema validation, discarding");
    return { outcome: "nack", requeue: false };
  }

  const event = result.data;
  // Child logger com correlationId (a mesma requestId que já apareceu nos logs da API
  // na hora da criação do pagamento) e eventId — é isso que deixa uma transação
  // rastreável através dos serviços, o conceito central da Fase 3.
  const log = baseLogger.child({ correlationId: event.correlationId, eventId: event.eventId });

  if (seenEventIds.has(event.eventId)) {
    // At-least-once delivery: o RabbitMQ pode reentregar uma mensagem já confirmada
    // antes (ex.: reconexão logo após o ack, antes do broker registrar a confirmação).
    // Reconhecemos (ack) sem reprocessar — é o que "consumidor idempotente" significa
    // na prática, não só em teoria.
    log.info({ paymentId: event.data.paymentId }, "duplicate event id, skipping (already processed)");
    return { outcome: "ack" };
  }

  seenEventIds.add(event.eventId);
  log.info(
    {
      paymentId: event.data.paymentId,
      amountCents: event.data.amountCents,
      currency: event.data.currency,
    },
    "notification sent (simulated)"
  );
  return { outcome: "ack" };
}

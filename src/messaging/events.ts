import { randomUUID } from "crypto";
import { Payment } from "../types/payment";

/**
 * Nome do exchange e routing key são constantes compartilhadas "de fato" entre esta API
 * e o notification-service, mas não existe um pacote de contrato compartilhado entre os
 * dois (cada serviço é implantado e versionado separadamente, e um pacote compartilhado
 * seria over-engineering pro tamanho deste estudo). Isso é uma dívida real: se um dos
 * lados mudar o nome sem avisar o outro, a falha só aparece em runtime. Documentado em
 * docs/fase3-decisoes.md.
 */
export const PAYMENTS_EXCHANGE = "payments";
export const PAYMENT_CREATED_ROUTING_KEY = "payment.created";

export interface PaymentCreatedEvent {
  eventId: string;
  eventType: "payment.created";
  occurredAt: string;
  // O requestId da chamada HTTP que originou o evento — NÃO confundir com o `eventId`
  // acima. `eventId` identifica esta mensagem (usado pelo consumidor pra deduplicar
  // reentregas de at-least-once); `correlationId` identifica a transação de negócio
  // inteira, e é o mesmo valor que já aparece nos logs da API desde a Fase 1.
  correlationId: string;
  data: {
    paymentId: string;
    amountCents: number;
    currency: string;
    status: string;
  };
}

export function buildPaymentCreatedEvent(
  payment: Payment,
  correlationId: string
): PaymentCreatedEvent {
  return {
    eventId: randomUUID(),
    eventType: "payment.created",
    occurredAt: new Date().toISOString(),
    correlationId,
    data: {
      paymentId: payment.id,
      amountCents: payment.amountCents,
      currency: payment.currency,
      status: payment.status,
    },
  };
}

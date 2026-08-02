import { z } from "zod";

/**
 * Mesma ideia da validação de entrada HTTP da API (Zod no payload do POST /payments),
 * aplicada na outra ponta: uma mensagem que chega de uma fila é tão "entrada não
 * confiável" quanto um body de requisição — pode estar corrompida, de uma versão
 * antiga do evento, ou vir de um publisher com bug. Confiar cegamente no shape do JSON
 * só porque "veio do nosso próprio broker" é o mesmo erro que confiar num body HTTP só
 * porque "veio do nosso próprio frontend".
 */
export const paymentCreatedEventSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.literal("payment.created"),
  occurredAt: z.string(),
  correlationId: z.string(),
  data: z.object({
    paymentId: z.string(),
    amountCents: z.number().int(),
    currency: z.string(),
    status: z.string(),
  }),
});

export type PaymentCreatedEvent = z.infer<typeof paymentCreatedEventSchema>;

import { z } from "zod";

/**
 * amountCents é inteiro de propósito: dinheiro em ponto flutuante acumula erro de
 * arredondamento (0.1 + 0.2 !== 0.3 em binário). Moeda restrita a um enum pequeno é uma
 * simplificação de estudo — em produção seria uma tabela/lookup ISO 4217 completa.
 */
export const createPaymentSchema = z.object({
  amountCents: z.number().int().positive(),
  currency: z.enum(["BRL", "USD", "EUR"]),
  description: z.string().max(255).optional(),
});

export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;

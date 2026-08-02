import { NextFunction, Request, Response } from "express";
import { MissingIdempotencyKeyError } from "../errors/domain-errors";

/**
 * Fica num middleware separado da validação do Zod de propósito: Idempotency-Key é uma
 * preocupação de transporte HTTP (evitar reprocessar o mesmo request num retry de
 * rede), não uma regra do corpo de negócio do pagamento — não deveria viver no mesmo
 * schema que valida amountCents/currency.
 */
export function requireIdempotencyKey(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const key = req.header("Idempotency-Key");
  if (!key || key.trim().length === 0) {
    next(new MissingIdempotencyKeyError());
    return;
  }
  next();
}

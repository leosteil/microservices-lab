import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { DomainError } from "../errors/domain-errors";

/**
 * O Express identifica middleware de erro pela ARIDADE da função: exatamente 4
 * parâmetros (err, req, res, next). É um contrato implícito e nada óbvio vindo de
 * outras stacks — remover qualquer parâmetro (mesmo `_next` não usado) faz o Express
 * tratar isso como middleware normal, e ele nunca seria chamado.
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof ZodError) {
    req.log.warn({ err }, "validation error");
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Request body failed validation",
        details: err.issues,
      },
    });
    return;
  }

  if (err instanceof DomainError) {
    req.log.warn({ err }, "domain error");
    res.status(err.httpStatus).json({
      error: { code: err.code, message: err.message },
    });
    return;
  }

  // Erro não previsto: logamos o stack completo no servidor (com o requestId anexado
  // pelo child logger), mas nunca vazamos detalhe interno pro cliente (poderia expor
  // query SQL, path de arquivo, etc.).
  req.log.error({ err }, "unexpected error");
  res.status(500).json({
    error: { code: "INTERNAL_ERROR", message: "Unexpected server error" },
  });
}

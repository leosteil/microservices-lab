import { NextFunction, Request, Response } from "express";
import { env } from "../config/env";
import { UnauthorizedError } from "../errors/domain-errors";

/**
 * Autenticação de API (máquina-a-máquina) é diferente de autenticação de usuário
 * final: não há sessão, não há "login", a chave identifica o CLIENTE da API (ex.: o
 * time de checkout que integrou com este serviço), não uma pessoa. Por isso uma
 * comparação de string contra um segredo fixo é suficiente aqui — não faria sentido
 * expirar essa chave a cada request como se fosse uma sessão de usuário.
 */
export function apiKeyAuth(req: Request, _res: Response, next: NextFunction): void {
  const providedKey = req.header("X-Api-Key");
  if (providedKey !== env.apiKey) {
    next(new UnauthorizedError());
    return;
  }
  next();
}

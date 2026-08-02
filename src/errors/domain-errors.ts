/**
 * Erros de domínio carregam o status HTTP e o `code` que o cliente vê — assim o
 * errorHandler central não precisa de um switch gigante decidindo status por tipo de
 * erro: cada erro já sabe como deve aparecer na resposta.
 */
export abstract class DomainError extends Error {
  abstract readonly httpStatus: number;
  abstract readonly code: string;
}

export class UnauthorizedError extends DomainError {
  readonly httpStatus = 401;
  readonly code = "UNAUTHORIZED";

  constructor() {
    super("Missing or invalid API key");
  }
}

export class MissingIdempotencyKeyError extends DomainError {
  readonly httpStatus = 400;
  readonly code = "IDEMPOTENCY_KEY_MISSING";

  constructor() {
    super("Idempotency-Key header is required");
  }
}

export class IdempotencyConflictError extends DomainError {
  readonly httpStatus = 409;
  readonly code = "IDEMPOTENCY_CONFLICT";

  constructor(idempotencyKey: string) {
    super(
      `Idempotency-Key '${idempotencyKey}' was already used with a different request body`
    );
  }
}

export class PaymentNotFoundError extends DomainError {
  readonly httpStatus = 404;
  readonly code = "NOT_FOUND";

  constructor(id: string) {
    super(`Payment '${id}' not found`);
  }
}

import { NextFunction, Request, Response } from "express";
import { createPaymentSchema } from "../validation/payment.schema";
import { PaymentService } from "../services/payment.service";
import { PaymentNotFoundError } from "../errors/domain-errors";
import { Payment } from "../types/payment";

function toResponseBody(payment: Payment) {
  return {
    id: payment.id,
    status: payment.status,
    amountCents: payment.amountCents,
    currency: payment.currency,
    description: payment.description,
    createdAt: payment.createdAt.toISOString(),
  };
}

export class PaymentController {
  constructor(private readonly service: PaymentService) {}

  /**
   * Arrow function como propriedade de classe (não método no prototype): o Express
   * chama `controller.create(req, res, next)` sem contexto de `this` (é passada como
   * referência solta pro router), então um método normal perderia o binding da
   * instância. Arrow function fecha sobre o `this` do construtor e resolve isso sem
   * precisar de `.bind(this)` manual nas rotas.
   */
  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const input = createPaymentSchema.parse(req.body);
      // Garantido presente pelo middleware requireIdempotencyKey, montado antes desta
      // rota — se a ordem dos middlewares mudar, esse contrato quebra silenciosamente.
      const idempotencyKey = req.header("Idempotency-Key")!;

      const { payment, replayed } = await this.service.createPayment(
        input,
        idempotencyKey,
        req.id
      );

      if (replayed) {
        res.setHeader("Idempotent-Replay", "true");
      }
      res.status(201).json(toResponseBody(payment));
    } catch (err) {
      next(err);
    }
  };

  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const payment = await this.service.getPayment(req.params.id);
      if (!payment) {
        throw new PaymentNotFoundError(req.params.id);
      }
      res.status(200).json(toResponseBody(payment));
    } catch (err) {
      next(err);
    }
  };
}

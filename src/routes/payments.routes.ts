import { Router } from "express";
import { PaymentController } from "../controllers/payment.controller";
import { PaymentService } from "../services/payment.service";
import { PaymentRepository } from "../repositories/payment.repository";
import { requireIdempotencyKey } from "../middlewares/requireIdempotencyKey";
import { RabbitMqEventPublisher } from "../messaging/eventPublisher";
import { env } from "../config/env";

// Composição manual de dependências (sem container de DI): numa app deste tamanho,
// montar as camadas à mão no ponto de entrada das rotas é mais fácil de seguir do que
// introduzir um framework de injeção de dependência para um único caso de uso.
const paymentController = new PaymentController(
  new PaymentService(new PaymentRepository(), new RabbitMqEventPublisher(env.rabbitMqUrl))
);

export const paymentsRouter = Router();

paymentsRouter.post("/", requireIdempotencyKey, paymentController.create);
paymentsRouter.get("/:id", paymentController.getById);

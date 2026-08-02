import amqp from "amqplib";
import { env } from "./config/env";
import { logger } from "./logger";
import { handlePaymentCreatedEvent } from "./handler";
import {
  NOTIFICATIONS_QUEUE,
  PAYMENT_CREATED_ROUTING_KEY,
  PAYMENTS_EXCHANGE,
} from "./messaging/constants";

/**
 * Dedup em memória: reseta toda vez que este processo reinicia. Suficiente pra
 * DEMONSTRAR o conceito de consumidor idempotente nesta fase (a spec só pede um
 * consumidor simples aqui); não é resiliente o bastante pra produção — a Fase 4 já
 * introduz um serviço com banco de dados próprio, que é onde dedupe persistente faria
 * sentido de verdade.
 */
const seenEventIds = new Set<string>();

async function main(): Promise<void> {
  const connection = await amqp.connect(env.rabbitMqUrl);
  const channel = await connection.createChannel();

  // Ambos os lados (API e este consumidor) declaram o exchange: declaração no amqplib é
  // idempotente (não recria se já existe), então não importa qual serviço sobe primeiro.
  await channel.assertExchange(PAYMENTS_EXCHANGE, "topic", { durable: true });

  // Fila durável, nome explícito, vinculada ANTES de começar a consumir — precisa
  // existir mesmo com este processo parado, pra reter eventos publicados nesse meio
  // tempo (ver comentário em messaging/constants.ts).
  await channel.assertQueue(NOTIFICATIONS_QUEUE, { durable: true });
  await channel.bindQueue(NOTIFICATIONS_QUEUE, PAYMENTS_EXCHANGE, PAYMENT_CREATED_ROUTING_KEY);

  // Fair dispatch: não deixa o RabbitMQ empurrar todas as mensagens pendentes de uma vez
  // antes deste processo confirmar (ack) as anteriores.
  channel.prefetch(1);

  logger.info({ queue: NOTIFICATIONS_QUEUE }, "notification-service consuming");

  channel.consume(NOTIFICATIONS_QUEUE, (msg) => {
    // `msg` vem null quando o broker cancela o consumidor (ex.: fila deletada) — não é
    // uma mensagem de negócio pra processar.
    if (!msg) {
      return;
    }

    const result = handlePaymentCreatedEvent(msg.content, seenEventIds, logger);

    if (result.outcome === "ack") {
      // Ack manual (não automático): só confirma DEPOIS de processar. Se este processo
      // morrer entre receber e confirmar, a mensagem não confirmada volta pra fila e é
      // reentregue — é isso que implementa "at-least-once" de verdade, e é exatamente
      // por isso que handlePaymentCreatedEvent precisa ser idempotente.
      channel.ack(msg);
    } else {
      channel.nack(msg, false, result.requeue);
    }
  });
}

main().catch((err) => {
  logger.error({ err }, "notification-service failed to start");
  process.exit(1);
});

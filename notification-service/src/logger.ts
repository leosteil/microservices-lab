import pino from "pino";
import { env } from "./config/env";

/**
 * `.child({ service: ... })` em vez de `base: {...}` no construtor: `base` substitui os
 * campos default do pino (pid, hostname); child só adiciona um campo fixo em cima do
 * que já existe. O campo `service` é o que deixa, quando os 4 serviços da spec
 * estiverem rodando, óbvio de qual serviço veio cada linha de log agregado.
 */
export const logger = pino({ level: env.logLevel }).child({ service: "notification-service" });

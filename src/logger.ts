import pino from "pino";
import { env } from "./config/env";

/**
 * Instância base do pino: JSON estruturado é o formato nativo dela (nenhum formatter
 * pra configurar, ao contrário do Winston). Toda instância "filha" criada com
 * `.child({...})` herda os campos fixos passados ali em cada linha de log, sem precisar
 * repeti-los manualmente em cada chamada.
 */
export const logger = pino({ level: env.logLevel });

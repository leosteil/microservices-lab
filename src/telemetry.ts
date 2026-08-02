import { IncomingHttpHeaders } from "http";
import { env } from "./config/env";
import { logger } from "./logger";

const REDACTED = "[REDACTED]";
const SENSITIVE_HEADERS = new Set(["x-api-key", "authorization", "cookie", "set-cookie"]);

/**
 * Nunca gravar credenciais em texto puro num índice de log — X-Api-Key e afins saem
 * como "[REDACTED]" antes de virar documento no OpenSearch.
 *
 * Retorna uma string JSON em vez de objeto: como objeto, cada nome de header (host,
 * x-api-key, user-agent...) viraria um subcampo novo no mapping dinâmico do
 * OpenSearch — e como headers variam por cliente, isso explode o mapping do índice ao
 * longo do tempo. Como string, o campo fica fixo e o conteúdo continua legível.
 */
export function redactHeaders(headers: IncomingHttpHeaders | Record<string, unknown>): string {
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(headers)) {
    redacted[key] = SENSITIVE_HEADERS.has(key.toLowerCase()) ? REDACTED : value;
  }
  return JSON.stringify(redacted);
}

/**
 * Mesmo índice e mesmo formato de documento usados por services/common/telemetry.js
 * (service, event, timestamp, ...fields) — é o que permite buscar por `traceId` no
 * OpenSearch e ver, num só lugar, tanto a chamada HTTP no gateway quanto os eventos de
 * saga publicados pelos demais serviços.
 */
export async function logEvent(
  service: string,
  event: string,
  fields: Record<string, unknown> = {}
): Promise<void> {
  const doc = { service, event, timestamp: new Date().toISOString(), ...fields };

  try {
    const res = await fetch(`${env.opensearchUrl}/saga-logs/_doc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    });

    if (!res.ok) {
      logger.warn({ status: res.status, body: await res.text() }, "OpenSearch rejected log");
    }
  } catch (err) {
    logger.warn({ err }, "failed to reach OpenSearch");
  }
}

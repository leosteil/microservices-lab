import { randomUUID } from "crypto";
import { NextFunction, Request, Response } from "express";
import pino from "pino";
import { logger } from "../logger";
import { logEvent, redactHeaders } from "../telemetry";

const SERVICE = "payment-gateway-api";

// Estende o tipo do Express pra `req.id` e `req.log` serem reconhecidos em todo o
// resto do código sem precisar de `as any`.
declare global {
  namespace Express {
    interface Request {
      id: string;
      log: pino.Logger;
    }
  }
}

/**
 * Precisa ser o PRIMEIRO middleware da cadeia (antes até do `express.json()`): se o
 * parse do body falhar, ainda queremos um requestId disponível pro log desse erro.
 *
 * Reaproveita o `X-Request-Id` de entrada se o chamador já mandou um — é assim que,
 * quando esta API for chamada por outro serviço interno (ou por um API gateway que já
 * gera esse header), a cadeia inteira compartilha o mesmo identificador em vez de cada
 * camada criar o seu. Sem header de entrada, gera um novo com `randomUUID()`.
 */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header("X-Request-Id");
  const id = incoming && incoming.trim().length > 0 ? incoming : randomUUID();

  req.id = id;
  req.log = logger.child({ requestId: id });
  res.setHeader("X-Request-Id", id);

  const startedAt = process.hrtime.bigint();
  req.log.info({ method: req.method, path: req.originalUrl }, "request started");
  // traceId: mesmo nome de campo usado pelos demais serviços em saga-logs, pra permitir
  // buscar por um único traceId e ver a chamada HTTP junto com os eventos de saga que
  // ela disparou (quando o caller propaga o X-Request-Id adiante como traceId).
  //
  // req.body ainda não existe aqui (este middleware roda antes do express.json(), de
  // propósito), então o corpo da requisição só entra no evento "finished".
  void logEvent(SERVICE, "http.request.started", {
    traceId: id,
    method: req.method,
    path: req.originalUrl,
    reqHeaders: redactHeaders(req.headers),
  });

  // Express não expõe o corpo da resposta em lugar nenhum por padrão — intercepta
  // write/end pra capturar os chunks antes de repassá-los, só pra poder logar depois.
  const resChunks: Buffer[] = [];
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);

  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk && typeof chunk !== "function") {
      resChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return (originalWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof res.write;

  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (chunk && typeof chunk !== "function") {
      resChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return (originalEnd as (...a: unknown[]) => Response)(chunk, ...rest);
  }) as typeof res.end;

  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    req.log.info(
      { method: req.method, path: req.originalUrl, statusCode: res.statusCode, durationMs },
      "request finished"
    );
    void logEvent(SERVICE, "http.request.finished", {
      traceId: id,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs,
      reqBody: req.body,
      resHeaders: redactHeaders(res.getHeaders()),
      resBody: parseBody(Buffer.concat(resChunks)),
    });
  });

  next();
}

function parseBody(buf: Buffer): unknown {
  if (buf.length === 0) return undefined;
  const text = buf.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

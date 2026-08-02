import express from "express";
import { pool } from "./db";
import { paymentsRouter } from "./routes/payments.routes";
import { apiKeyAuth } from "./middlewares/apiKeyAuth";
import { errorHandler } from "./middlewares/errorHandler";
import { requestId } from "./middlewares/requestId";

/**
 * Monta o app SEM chamar `listen` — é o que permite o supertest (testes de contrato)
 * importar `app` e disparar requisições direto contra ele em memória, sem abrir uma
 * porta TCP de verdade.
 */
export const app = express();

// Primeiro middleware da cadeia, antes até do parse do body: se o JSON vier inválido,
// o erro precisa cair no errorHandler já com um requestId atribuído.
app.use(requestId);
app.use(express.json());

// /health fica fora do apiKeyAuth de propósito: é o endpoint que o health check do
// ALB/ECS (fase 2) e ferramentas de orquestração vão chamar, e eles não têm — nem
// deveriam ter — a chave de API de negócio.
app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ status: "ok", db: "up" });
  } catch (err) {
    res.status(503).json({ status: "degraded", db: "down" });
  }
});

app.use("/api/v1/payments", apiKeyAuth, paymentsRouter);

// Error handler é o ÚLTIMO app.use: um middleware de erro só captura o que é jogado
// (via `next(err)`) pelas rotas registradas ANTES dele. Se viesse antes das rotas,
// nunca seria alcançado.
app.use(errorHandler);

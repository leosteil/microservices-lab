/**
 * Falha rápido na inicialização se uma env var obrigatória não estiver setada (mesmo
 * padrão usado na API de pagamento, em src/config/env.ts).
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  rabbitMqUrl: requireEnv("RABBITMQ_URL"),
  logLevel: process.env.LOG_LEVEL ?? "info",
};

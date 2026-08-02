/**
 * Falha rápido na inicialização se uma env var obrigatória não estiver setada, em vez
 * de deixar `process.env.API_KEY` ser `undefined` e só descobrir isso quando alguém
 * tentar autenticar (ou pior: undefined === undefined passando a auth por acidente).
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  apiKey: requireEnv("API_KEY"),
  rabbitMqUrl: requireEnv("RABBITMQ_URL"),
  // Opcional de propósito: nível de log não é uma dependência crítica de boot como a
  // API_KEY — na ausência da env var, "info" é um default razoável, não um erro fatal.
  logLevel: process.env.LOG_LEVEL ?? "info",
  // Mesmo default usado pelos serviços em services/common/telemetry.js, pra não exigir
  // configuração extra em dev.
  opensearchUrl: process.env.OPENSEARCH_URL ?? "http://opensearch:9200",
};

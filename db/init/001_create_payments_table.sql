-- Executado automaticamente pelo MySQL apenas na primeira inicialização de um
-- volume vazio (mecanismo docker-entrypoint-initdb.d). Se o volume `db_data` já
-- existir de uma sessão anterior, este script NÃO roda de novo — é preciso
-- `docker compose down -v` para recriar o volume, ou aplicar o SQL manualmente.
CREATE TABLE IF NOT EXISTS payments (
  id CHAR(36) PRIMARY KEY,
  idempotency_key VARCHAR(255) NOT NULL UNIQUE,
  request_hash CHAR(64) NOT NULL,
  amount_cents BIGINT NOT NULL,
  currency CHAR(3) NOT NULL,
  description VARCHAR(255) NULL,
  status VARCHAR(20) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

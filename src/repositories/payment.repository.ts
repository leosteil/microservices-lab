import { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { pool } from "../db";
import { Payment } from "../types/payment";

interface PaymentRow extends RowDataPacket {
  id: string;
  idempotency_key: string;
  request_hash: string;
  amount_cents: number;
  currency: string;
  description: string | null;
  status: string;
  created_at: Date;
  updated_at: Date;
}

function toDomain(row: PaymentRow): Payment {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    amountCents: row.amount_cents,
    currency: row.currency,
    description: row.description,
    status: row.status as Payment["status"],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * O Service depende desta interface, não da classe concreta — é o que permite trocar
 * a implementação real por um fake em memória no teste unitário sem tocar MySQL.
 */
export interface IPaymentRepository {
  findByIdempotencyKey(idempotencyKey: string): Promise<Payment | null>;
  findById(id: string): Promise<Payment | null>;
  insert(payment: Payment): Promise<void>;
}

/** Código de erro do driver mysql2 para violação de UNIQUE/PRIMARY KEY. */
export function isDuplicateEntryError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ER_DUP_ENTRY"
  );
}

export class PaymentRepository implements IPaymentRepository {
  async findByIdempotencyKey(idempotencyKey: string): Promise<Payment | null> {
    const [rows] = await pool.query<PaymentRow[]>(
      "SELECT * FROM payments WHERE idempotency_key = ? LIMIT 1",
      [idempotencyKey]
    );
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findById(id: string): Promise<Payment | null> {
    const [rows] = await pool.query<PaymentRow[]>(
      "SELECT * FROM payments WHERE id = ? LIMIT 1",
      [id]
    );
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async insert(payment: Payment): Promise<void> {
    await pool.query<ResultSetHeader>(
      `INSERT INTO payments (id, idempotency_key, request_hash, amount_cents, currency, description, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        payment.id,
        payment.idempotencyKey,
        payment.requestHash,
        payment.amountCents,
        payment.currency,
        payment.description,
        payment.status,
      ]
    );
  }
}

export type PaymentStatus = "pending";

export interface Payment {
  id: string;
  idempotencyKey: string;
  requestHash: string;
  amountCents: number;
  currency: string;
  description: string | null;
  status: PaymentStatus;
  createdAt: Date;
  updatedAt: Date;
}

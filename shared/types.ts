export type Role = "owner" | "cashier";
export type Payment = "cash" | "qris" | "transfer";
export type Settings = {
  store_name: string; store_address: string; store_phone: string; receipt_footer: string;
  lang: "id" | "en"; tz: number; tax_rate: number; tax_inclusive: boolean;
  allow_negative: boolean; cashier_discount: number; lock_minutes: number;
};
export type User = { id: string; name: string; role: Role };
export type Product = {
  id: number; name: string; barcode: string; category: string; price: number; cost?: number;
  stock: number; min_stock: number; track_stock: number; archived: number; photo: string | null; sold: number;
};
export type SaleItem = { line: number; product_id: number; name: string; barcode: string; price: number; qty: number; total: number; cost?: number; shop_price?: number };
export type Sale = {
  id: string; number: string; user_name: string; created_at: number; qty: number; subtotal: number;
  discount: number; tax: number; tax_rate: number; tax_inclusive: number; total: number; payment: Payment;
  tendered: number; change_due: number; note: string; offline: number; flags: string;
  voided_at: number | null; voided_by: string | null; void_reason: string | null; items?: SaleItem[];
};
export type SaleInput = {
  id: string; created_at: number; offline: boolean; items: { id: number; qty: number; price: number }[];
  discount: { type: "amount" | "percent"; value: number }; payment: Payment; tendered: number; note: string; expected: number;
};
export type Move = { id: number; product_id: number; product: string; type: string; qty: number; balance: number; note: string; user_name: string; created_at: number };
export type Shift = {
  id: string; user_name: string; opened_at: number; opening_cash: number; closed_at: number | null;
  counted_cash: number | null; expected_cash: number | null; note: string; cash_sales?: number; cash_moves?: number;
};

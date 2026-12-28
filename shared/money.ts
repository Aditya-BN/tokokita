export type Discount = { type: "amount" | "percent"; value: number };
export type TaxRule = { rate: number; inclusive: boolean }; // rate in basis points: 11% = 1100
export type Line = { price: number; qty: number };

/** The same arithmetic runs in the browser (preview) and in the Worker (the figure that counts). */
export function totals(lines: Line[], discount: Discount, tax: TaxRule) {
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const raw = discount.type === "percent" ? Math.round((subtotal * discount.value) / 100) : discount.value;
  const off = Math.min(subtotal, Math.max(0, raw));
  const base = subtotal - off;
  const vat = tax.inclusive
    ? Math.round((base * tax.rate) / (10000 + tax.rate))
    : Math.round((base * tax.rate) / 10000);
  return { subtotal, discount: off, tax: vat, total: tax.inclusive ? base : base + vat };
}

export const rupiah = (n: number) =>
  (n < 0 ? "-" : "") + "Rp" + Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+$)/g, ".");
export const plain = (n: number) => (n < 0 ? "-" : "") + Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+$)/g, ".");

const ID = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas"];
function idWords(n: number): string {
  if (n < 12) return ID[n];
  if (n < 20) return `${ID[n - 10]} belas`;
  if (n < 100) return `${ID[Math.floor(n / 10)]} puluh ${idWords(n % 10)}`;
  if (n < 200) return `seratus ${idWords(n - 100)}`;
  if (n < 1000) return `${ID[Math.floor(n / 100)]} ratus ${idWords(n % 100)}`;
  if (n < 2000) return `seribu ${idWords(n - 1000)}`;
  for (const [size, word] of [[1e12, "triliun"], [1e9, "miliar"], [1e6, "juta"], [1e3, "ribu"]] as const)
    if (n >= size) return `${idWords(Math.floor(n / size))} ${word} ${idWords(n % size)}`;
  return "";
}
const EN = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function enWords(n: number): string {
  if (n < 20) return EN[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${EN[n % 10]}` : "");
  if (n < 1000) return `${EN[Math.floor(n / 100)]} hundred ${enWords(n % 100)}`;
  for (const [size, word] of [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]] as const)
    if (n >= size) return `${enWords(Math.floor(n / size))} ${word} ${enWords(n % size)}`;
  return "";
}
/** Amount in words, the "terbilang" line of a paper nota. */
export function inWords(n: number, lang: "id" | "en") {
  n = Math.abs(Math.round(n));
  const w = n === 0 ? (lang === "id" ? "nol" : "zero") : lang === "id" ? idWords(n) : enWords(n);
  return `${w.replace(/\s+/g, " ").trim()} rupiah`;
}

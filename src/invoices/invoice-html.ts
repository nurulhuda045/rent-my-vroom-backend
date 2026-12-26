import { escapeHtml } from '../notifications/templates/html-escape';

const money = (n: number) => `₹${Number(n).toFixed(2)}`;
const text = (v: unknown) => escapeHtml(v === null || v === undefined ? '' : String(v));
const date = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

/** Printable, self-contained HTML for an invoice (no external assets). */
export function renderInvoiceHtml(inv: {
  number: string;
  status: string;
  issuedAt: Date;
  seller: any;
  buyer: any;
  details: any;
  baseAmount: number;
  taxes: { name: string; ratePercent: number; amount: number }[];
  taxAmount: number;
  totalAmount: number;
}): string {
  const s = inv.seller ?? {};
  const b = inv.buyer ?? {};
  const d = inv.details ?? {};
  const taxRows = (inv.taxes ?? [])
    .map(
      (t) =>
        `<tr><td>${text(t.name)} @ ${text(t.ratePercent)}%</td><td class="r">${money(t.amount)}</td></tr>`,
    )
    .join('');

  const rentalLine = `${text(d.description)}: ${text(d.vehicle)}<br><span class="muted">${text(date(d.startDate))} to ${text(date(d.endDate))} · ${text(d.duration || `${d.days} day(s)`)}</span>`;
  const extras: { label: string; amount: number }[] = [
    ...(Array.isArray(d.extensions) ? d.extensions : []),
    ...(d.lateReturn ? [d.lateReturn] : []),
  ];
  // With extras, each line shows its tax-inclusive amount, then the taxable value.
  const rentalRows =
    extras.length === 0
      ? `<tr><td>${rentalLine}</td><td class="r">${money(inv.baseAmount)}</td></tr>`
      : [
          `<tr><td>${rentalLine}</td><td class="r">${money(inv.totalAmount - extras.reduce((sum, e) => sum + Number(e.amount), 0))}</td></tr>`,
          ...extras.map((e) => `<tr><td>${text(e.label)}</td><td class="r">${money(e.amount)}</td></tr>`),
          `<tr><td class="muted">Taxable value</td><td class="r">${money(inv.baseAmount)}</td></tr>`,
        ].join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${text(inv.number)}</title>
<style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111;max-width:720px;margin:24px auto;padding:0 16px}
h1{font-size:20px;margin:0}.muted{color:#666;font-size:13px}table{width:100%;border-collapse:collapse;margin-top:16px}
td,th{padding:8px 0;border-bottom:1px solid #eee;text-align:left;font-size:14px}.r{text-align:right}
.total td{font-weight:700;border-top:2px solid #111}.cols{display:flex;gap:24px;margin-top:16px}.cols>div{flex:1}
.stamp{color:#b00;font-weight:700}
</style></head><body>
<h1>Tax invoice</h1>
<div class="muted">Invoice no. ${text(inv.number)} · ${text(date(new Date(inv.issuedAt).toISOString()))}</div>
${inv.status === 'CANCELLED' ? '<p class="stamp">CANCELLED — this booking was refunded</p>' : ''}
<div class="cols">
<div><strong>From</strong><br>${text(s.businessName || s.name)}<br>${text(s.address)}<br>${s.gstNumber ? `GSTIN: ${text(s.gstNumber)}<br>` : ''}${text(s.phone)}</div>
<div><strong>Billed to</strong><br>${text(b.name)}<br>${text(b.phone)}<br>${text(b.email)}</div>
</div>
<table>
<tr><th>Description</th><th class="r">Amount</th></tr>
${rentalRows}
${taxRows}
<tr class="total"><td>Total (taxes included)</td><td class="r">${money(inv.totalAmount)}</td></tr>
</table>
<p class="muted">Paid online${d.paymentRef ? ` · ref ${text(d.paymentRef)}` : ''}${d.lateReturn ? '; late return paid at the counter' : ''}. Issued via Routrip on behalf of the merchant.</p>
</body></html>`;
}

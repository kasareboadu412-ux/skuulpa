/**
 * Turn MoMo statements and "payment received" SMS into payment rows.
 * Client-safe (no server imports) so the import dialog can preview rows.
 */

export type MomoNetwork = "momomtn" | "momovc" | "momo_at";

export interface MomoRow {
  /** Position in the import, for keys and error messages. */
  row: number;
  amount: number;
  /** YYYY-MM-DD, or null when the source didn't say. */
  date: string | null;
  reference: string;
  sender_name: string;
  sender_phone: string;
  transaction_id: string;
  network: MomoNetwork;
  /** The text the row came from, shown to the bursar when checking. */
  raw: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/** Ghana numbers to the local 0XXXXXXXXX form; "" when it isn't one. */
export function normalizePhone(input: string | null | undefined): string {
  const digits = String(input ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("233")) return "0" + digits.slice(3);
  if (digits.length === 10 && digits.startsWith("0")) return digits;
  if (digits.length === 9) return "0" + digits;
  return "";
}

function toAmount(s: string | undefined): number {
  if (!s) return NaN;
  const n = Number(String(s).replace(/[^\d.\-]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

/** Read the common date shapes in statements and SMS. Day comes before month (Ghana). */
export function parseDate(input: string | null | undefined): string | null {
  const s = String(input ?? "").trim();
  if (!s) return null;
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = s.match(/(\d{1,2})[\s-]*([A-Za-z]{3,9})[\s,-]*(\d{4})/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return valid(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
  m = s.match(/([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return valid(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
  return null;
}

function valid(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

function detectNetwork(text: string): MomoNetwork {
  if (/telecel|vodafone|vodacash/i.test(text)) return "momovc";
  if (/airteltigo|at money|airtel|tigo/i.test(text)) return "momo_at";
  return "momomtn";
}

function clean(s: string | undefined): string {
  return String(s ?? "").replace(/\s+/g, " ").replace(/^[\s:.\-–,]+|[\s:.\-–,]+$/g, "").trim();
}

// ─── SMS / pasted text ──────────────────────────────────────────────────────

/** Split pasted text into one chunk per message. */
function splitMessages(text: string): string[] {
  const blocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const out: string[] = [];
  for (const block of blocks) {
    const lines = block.split(/\n/).map((l) => l.trim()).filter(Boolean);
    // Lines that each hold a whole message (pasted one per line).
    const each = lines.filter((l) => /(received|credited|payment)/i.test(l) && /(GHS|GH₵|GHC|¢)\s*[\d,]+/i.test(l));
    if (lines.length > 1 && each.length === lines.length) out.push(...lines);
    else out.push(lines.join(" "));
  }
  return out;
}

const AMOUNT_RE = /(?:GHS|GH₵|GHC|¢|cedis?)\s*([\d,]+(?:\.\d{1,2})?)/gi;

function smsAmount(msg: string): number {
  // Prefer the amount next to "received"/"payment"; skip balances and fees.
  const near = msg.match(/(?:received|payment(?:\s+received)?\s+(?:of|for)|credited\s+with|deposit\s+of)\s*(?:of\s*)?(?:GHS|GH₵|GHC|¢)\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (near) return toAmount(near[1]);
  for (const m of msg.matchAll(AMOUNT_RE)) {
    const before = msg.slice(Math.max(0, (m.index ?? 0) - 25), m.index).toLowerCase();
    if (/balance|fee|charge|levy|e-?levy|tax/.test(before)) continue;
    return toAmount(m[1]);
  }
  return NaN;
}

function smsReference(msg: string): string {
  const m = msg.match(/\b(?:reference|ref|message|note|description|narration|purpose)\b\s*(?:no\.?)?\s*[:\-]?\s*(.+?)(?=\s*(?:\.\s|\.$|\bTransaction\b|\bTrans\b|\bTxn\b|\bFinancial\b|\bYour\b|\bCurrent\b|\bAvailable\b|\bNew balance\b|\bFee\b|\bE-?levy\b|\bDate\b|$))/i);
  return clean(m?.[1]);
}

function smsSender(msg: string): { name: string; phone: string } {
  const phone = normalizePhone(msg.match(/(?:\+?233|\b0)[25]\d{8}\b/)?.[0]);
  const m = msg.match(/\bfrom\s+(?:(?:\+?233|0)\d{9}\s*[-–,]?\s*)?([A-Za-z][A-Za-z .'\-]*?)(?=\s*(?:\(|,|\.\s|\.$|\bon\b|\bat\b|\bref|\breference\b|\bmessage\b|\btransaction\b|\bcurrent\b|\bwith\b|\bfor\b|\bto your\b|(?:\+?233|0)\d{9}|$))/i);
  let name = clean(m?.[1]);
  if (/^(your|the|momo|mobile money|account|wallet)$/i.test(name)) name = "";
  return { name, phone };
}

function smsTransactionId(msg: string): string {
  const m =
    msg.match(/\b(?:financial\s+)?trans(?:action)?\.?\s*id\b\s*[:\-]?\s*([A-Za-z0-9.\-]+)/i) ??
    msg.match(/\btxn\s*(?:id)?\s*[:\-]?\s*([A-Za-z0-9.\-]+)/i) ??
    msg.match(/^\s*([0-9]{8,}|[A-Z0-9]{10,})\s+confirmed/i);
  return clean(m?.[1]).replace(/\.$/, "");
}

/** Words in a message or a status column that mean the money did not arrive, or went back. */
const NOT_PAID_RE = /\b(?:fail(?:ed|ure)?|revers(?:ed|al)|declined|cancell?ed|pending|reject(?:ed)?|refund(?:ed)?|expired|unsuccessful|incomplete|in progress|aborted)\b/i;

/** Parse pasted MoMo "you have received" SMS (MTN, Telecel, AirtelTigo). */
export function parseMomoSms(text: string): { rows: MomoRow[]; skipped: string[] } {
  const rows: MomoRow[] = [];
  const skipped: string[] = [];
  for (const msg of splitMessages(text)) {
    // Only money coming in: "payment received", "you have received", "credited", "cash in".
    if (!/\b(received|credited|deposit(ed)?|cash\s*in)\b/i.test(msg)) {
      skipped.push(msg);
      continue;
    }
    const amount = smsAmount(msg);
    // A reversed or failed payment is no payment, whatever its reference says.
    const reference = smsReference(msg);
    if (NOT_PAID_RE.test(reference ? msg.replace(reference, "") : msg) || !(amount > 0)) {
      skipped.push(msg);
      continue;
    }
    const { name, phone } = smsSender(msg);
    rows.push({
      row: rows.length + 1,
      amount,
      date: parseDate(msg.match(/\b(?:on|date)\s*[:\-]?\s*([0-9A-Za-z ,/\-.]{6,20}?\d{2,4})/i)?.[1] ?? msg),
      reference,
      sender_name: name,
      sender_phone: phone,
      transaction_id: smsTransactionId(msg),
      network: detectNetwork(msg),
      raw: msg,
    });
  }
  return { rows, skipped };
}

// ─── CSV statements ─────────────────────────────────────────────────────────

/** RFC 4180-ish CSV reader (quotes, commas or semicolons, CRLF). */
export function readCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) out.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) out.push(row);
  return out.map((r) => r.map((c) => c.trim()));
}

export type CsvField = "date" | "amount" | "credit" | "debit" | "reference" | "name" | "phone" | "transaction_id" | "type" | "status";

export type CsvColumns = Partial<Record<CsvField, number>>;

/** Header words for each field, most specific first. */
const HEADER_HINTS: Array<[CsvField, RegExp]> = [
  ["transaction_id", /^(financial\s*)?(transaction|trans|txn)\.?\s*(id|no|number|ref(erence)?\s*(id|no)?)$|^(external|financial)\s*id$|^id$|^receipt\s*no/i],
  ["credit", /^(credit|credit\s*amount|money\s*in|amount\s*in|cr)$/i],
  ["debit", /^(debit|debit\s*amount|money\s*out|amount\s*out|dr)$/i],
  ["amount", /amount|value|^ghs$|cedis/i],
  ["phone", /msisdn|phone|mobile|number|from\s*(account|wallet)|sender\s*(account|wallet)|^from\s*no/i],
  ["name", /^(from|sender|payer|from\s*name|sender\s*name|name|customer|customer\s*name|account\s*name|from\s*account\s*name)$/i],
  ["reference", /ref|narration|message|note|description|remark|purpose|details/i],
  ["date", /date|time/i],
  ["type", /^(type|transaction\s*type|trans\s*type|direction)$/i],
  ["status", /^((transaction|trans|payment)\s*)?(status|state)$/i],
];

/** Find the header row and guess which column is which. */
export function guessCsvColumns(rows: string[][]): { headerRow: number; columns: CsvColumns } {
  let best = { headerRow: 0, columns: {} as CsvColumns, score: -1 };
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const columns: CsvColumns = {};
    rows[r].forEach((h, i) => {
      const head = h.toLowerCase().replace(/[_*]/g, " ").replace(/\s+/g, " ").trim();
      if (!head) return;
      for (const [field, re] of HEADER_HINTS) {
        if (columns[field] === undefined && re.test(head)) {
          columns[field] = i;
          break;
        }
      }
    });
    const score = Object.keys(columns).length + (columns.amount !== undefined || columns.credit !== undefined ? 3 : 0);
    if (score > best.score) best = { headerRow: r, columns, score };
  }
  return { headerRow: best.headerRow, columns: best.columns };
}

/** Turn statement rows into incoming payments. Debits and blank amounts are skipped. */
export function parseMomoCsv(
  rows: string[][],
  headerRow: number,
  columns: CsvColumns
): { rows: MomoRow[]; skipped: number } {
  const out: MomoRow[] = [];
  let skipped = 0;
  // A reversal often repeats the ID of the payment it takes back: drop both.
  const cell = (r: string[], f: CsvField) => (columns[f] !== undefined ? r[columns[f]!] ?? "" : "");
  const notPaid = (r: string[]) => NOT_PAID_RE.test(`${cell(r, "type")} ${cell(r, "status")}`);
  const takenBack = new Set(rows.slice(headerRow + 1).filter(notPaid).map((r) => clean(cell(r, "transaction_id"))).filter(Boolean));
  const networkHint = detectNetwork(rows.slice(0, headerRow + 1).flat().join(" "));
  for (const r of rows.slice(headerRow + 1)) {
    const get = (f: CsvField) => cell(r, f);
    if (notPaid(r) || takenBack.has(clean(get("transaction_id")))) { skipped++; continue; }
    let amount = NaN;
    if (columns.credit !== undefined) amount = toAmount(get("credit"));
    if (!(amount > 0) && columns.amount !== undefined) {
      const raw = get("amount");
      amount = toAmount(raw);
      if (/^\s*-|\(\s*[\d,.]+\s*\)|\bdr\b/i.test(raw)) amount = -Math.abs(amount);
    }
    const type = `${get("type")} ${get("status")}`;
    const outgoing = /debit|sent|transfer\s*(out|to)|payment\s*sent|cash\s*out|withdraw|purchase|airtime|bill/i.test(type) && !/received|credit|deposit|cash\s*in|transfer\s*(in|from)/i.test(type);
    if (!(amount > 0) || outgoing || (columns.debit !== undefined && toAmount(get("debit")) > 0 && !(toAmount(get("credit")) > 0))) {
      skipped++;
      continue;
    }
    const phoneCell = get("phone");
    const nameCell = get("name");
    out.push({
      row: out.length + 1,
      amount,
      date: parseDate(get("date")),
      reference: clean(get("reference")),
      sender_name: clean(nameCell.replace(/(?:\+?233|0)\d{9}/g, "")),
      sender_phone: normalizePhone(phoneCell) || normalizePhone(nameCell.match(/(?:\+?233|0)\d{9}/)?.[0]),
      transaction_id: clean(get("transaction_id")),
      network: networkHint,
      raw: r.join(" | "),
    });
  }
  return { rows: out, skipped };
}

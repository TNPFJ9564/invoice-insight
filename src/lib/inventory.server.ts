// Server-only helpers: Google Sheets / Drive (direct API), OpenRouter/OpenAI OCR, LINE.
export const SHEET_ID = "1frg6i2D6aK9neM4PSEO9yhR4YvlcG3o3msBooMI7lKk";
export const DRIVE_FOLDER_ID = "1uQQUoMAjMpb7wo3Gy-yAHtQRZs3WYFRL";
const LEGACY_GW = "https://connector-gateway.lovable.dev";
const LEGACY_AI_URL = "https://ai.gateway.lovable.dev/v1/responses";

function requireEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function gwHeaders(connKeyEnv: string) {
  const lk = process.env["LOVABLE_API_KEY"];
  const ck = process.env[connKeyEnv];
  if (!lk || !ck) throw new Error(`Missing LOVABLE_API_KEY or ${connKeyEnv}`);
  return { Authorization: `Bearer ${lk}`, "X-Connection-Api-Key": ck };
}

async function ok(res: Response, label: string) {
  if (!res.ok) {
    const t = await res.text();
    console.error(`${label} failed [${res.status}]: ${t}`);
    throw new Error(`${label} failed [${res.status}]: ${t.slice(0, 300)}`);
  }
  return res;
}

function extractJsonPayload(text: string): string {
  const trimmed = text.trim();
  const withoutFence = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  return withoutFence || trimmed;
}

// ---------- Sheets ----------
const SHEETS_GW = "https://connector-gateway.lovable.dev/google_sheets/v4";
let refCache: { at: number; ttmt: string[][]; po: string[][]; poStatus: string[][] } | null = null;

export async function loadReferenceSheets(force = false) {
  if (!force && refCache && Date.now() - refCache.at < 5 * 60_000) return refCache;
  const url = `${SHEETS_GW}/spreadsheets/${SHEET_ID}/values:batchGet?ranges=TTMT!A1:Z5000&ranges=PO!A1:Z5000&ranges=PO!AA1:AD5000&valueRenderOption=UNFORMATTED_VALUE`;
  const res = await ok(await fetch(url, { headers: gwHeaders("GOOGLE_SHEETS_API_KEY") }), "Read sheets");
  const j = (await res.json()) as { valueRanges: { values?: string[][] }[] };
  refCache = { at: Date.now(), ttmt: j.valueRanges[0]?.values ?? [], po: j.valueRanges[1]?.values ?? [], poStatus: j.valueRanges[2]?.values ?? [] };
  return refCache;
}

export type PoSheetSummary = {
  title: string;
  range: string;
  totalCount: number;
  unusedCount: number;
  unusedNumbers: string[];
  orderedCount: number | null;
};

export function summarizePoStatus(rows: string[][]): PoSheetSummary {
  const numericValues = (column: number) => rows.slice(1).map((row) => String(row[column] ?? "").trim()).filter((value) => /^\d+$/.test(value));
  const parseCount = (value: unknown) => {
    const match = String(value ?? "").match(/[\d,]+/);
    return match ? Number(match[0].replaceAll(",", "")) : null;
  };
  const allNumbers = numericValues(0);
  const unusedNumbers = numericValues(2);
  const title = String(rows[0]?.[0] ?? "").trim();
  const orderedText = rows[1]?.[3];
  const totalCount = allNumbers.length || parseCount(title) || 0;
  const unusedCount = unusedNumbers.length || parseCount(rows[0]?.[2]) || 0;
  const orderedCount = parseCount(orderedText) ?? (totalCount ? Math.max(0, totalCount - unusedCount) : null);
  return {
    title,
    range: String(rows[1]?.[1] ?? "").trim(),
    totalCount,
    unusedCount,
    unusedNumbers,
    orderedCount,
  };
}

export async function appendInvRows(rows: (string | number)[][]) {
  const url = `${SHEETS_GW}/spreadsheets/${SHEET_ID}/values/INV!A:R:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  await ok(
    await fetch(url, {
      method: "POST",
      headers: { ...gwHeaders("GOOGLE_SHEETS_API_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ values: rows }),
    }),
    "Append INV",
  );
}

export async function loadInvSheet() {
  const url = `${SHEETS_GW}/spreadsheets/${SHEET_ID}/values/INV!A1:R5000?valueRenderOption=UNFORMATTED_VALUE`;
  const res = await ok(await fetch(url, { headers: gwHeaders("GOOGLE_SHEETS_API_KEY") }), "Read INV");
  const j = (await res.json()) as { values?: string[][] };
  return j.values ?? [];
}

// ---------- Drive ----------
/** Images in the bill folder created within [start, end), including ones the admin uploaded directly. */
export async function listDriveFolder(start: string, end: string) {
  const q = `'${DRIVE_FOLDER_ID}' in parents and trashed=false and mimeType contains 'image/' and createdTime >= '${start}' and createdTime < '${end}'`;
  const url = `${LEGACY_GW}/google_drive/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,createdTime,webViewLink)&orderBy=createdTime desc&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`;
  const res = await ok(await fetch(url, { headers: gwHeaders("GOOGLE_DRIVE_API_KEY") }), "List Drive");
  const j = (await res.json()) as { files?: { id: string; name: string; createdTime: string; webViewLink?: string }[] };
  return (j.files ?? []).map((f) => ({ id: f.id, name: f.name, created_at: f.createdTime, url: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view` }));
}

export async function uploadToDrive(base64: string, mime: string, name: string) {
  const driveKey = process.env["GOOGLE_DRIVE_API_KEY"] ?? process.env["GOOGLE_API_KEY"];
  const tryUpload = async (parents?: string[]) => {
    const boundary = "b" + Math.random().toString(36).slice(2);
    const meta = JSON.stringify({ name, mimeType: mime, ...(parents ? { parents } : {}) });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: ${mime}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64}\r\n--${boundary}--`;
    const url = new URL("https://www.googleapis.com/upload/drive/v3/files");
    url.searchParams.set("uploadType", "multipart");
    url.searchParams.set("fields", "id,webViewLink");
    url.searchParams.set("supportsAllDrives", "true");
    if (driveKey) url.searchParams.set("key", driveKey);
    return fetch(url.toString(), {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
  };

  let res = await tryUpload([DRIVE_FOLDER_ID]).catch((err) => {
    console.warn("Direct Drive upload failed:", err);
    return new Response(null, { status: 500, statusText: String(err) });
  });

  if (!res.ok && process.env["LOVABLE_API_KEY"]) {
    console.warn("Drive direct upload failed, retrying through Lovable legacy gateway", res.status, await res.text().catch(() => ""));
    const headers = gwHeaders("GOOGLE_DRIVE_API_KEY");
    const boundary = "b" + Math.random().toString(36).slice(2);
    const meta = JSON.stringify({ name, mimeType: mime, parents: [DRIVE_FOLDER_ID] });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: ${mime}\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64}\r\n--${boundary}--`;
    res = await fetch(`${LEGACY_GW}/google_drive/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink&supportsAllDrives=true`, {
      method: "POST",
      headers: { ...headers, "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  await ok(res, "Drive upload");
  const f = (await res.json()) as { id: string; webViewLink?: string };

  if (driveKey) {
    try {
      await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}/permissions?key=${encodeURIComponent(driveKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "reader", type: "anyone" }),
      }).catch(() => null);
    } catch {}
  } else if (process.env["LOVABLE_API_KEY"]) {
    await fetch(`${LEGACY_GW}/google_drive/drive/v3/files/${f.id}/permissions`, {
      method: "POST",
      headers: { ...gwHeaders("GOOGLE_DRIVE_API_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ role: "reader", type: "anyone" }),
    }).catch(() => null);
  }

  return { id: f.id, url: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view` };
}

// ---------- OCR ----------
export type OcrItem = { product_name: string; common_name?: string; gpu_code?: string; tpu_code?: string; unit?: string; quantity: number; unit_price: number; total_price: number; vat_inclusive_unit_price?: number | null | undefined; vat_inclusive_total_price?: number | null | undefined; generic_confirmed?: boolean | undefined };
export type OcrResult = {
  company_name: string; tax_id: string; invoice_no: string; invoice_date: string; salesperson: string;
  grand_total: number; po_no?: string; vat_amount?: number | null; raw_text: string; items: OcrItem[];
};

async function runLegacyLovableOcr(base64: string, mime: string): Promise<OcrResult> {
  const key = process.env["LOVABLE_API_KEY"];
  if (!key) throw new Error("Missing LOVABLE_API_KEY");
  const S = { type: "string" }, N = { type: "number" };
  const nullableNumber = { type: ["number", "null"] };
  const schema = {
    type: "object", additionalProperties: false,
    properties: {
      company_name: S, tax_id: S, invoice_no: S, po_no: S, invoice_date: S, salesperson: S, grand_total: N, vat_amount: nullableNumber, raw_text: S,
      items: { type: "array", items: { type: "object", additionalProperties: false,
        properties: { product_name: S, common_name: S, gpu_code: S, tpu_code: S, quantity: N, unit: S, unit_price: N, total_price: N, vat_inclusive_unit_price: nullableNumber, vat_inclusive_total_price: nullableNumber },
        required: ["product_name", "common_name", "gpu_code", "tpu_code", "quantity", "unit", "unit_price", "total_price", "vat_inclusive_unit_price", "vat_inclusive_total_price"] } },
    },
    required: ["company_name", "tax_id", "invoice_no", "po_no", "invoice_date", "salesperson", "grand_total", "vat_amount", "raw_text", "items"],
  };
  // Cost-optimized: cheapest vision model, no reasoning, no raw-text echo, capped output.
  const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "X-Lovable-AIG-SDK": "fetch" },
    body: JSON.stringify({
      model: process.env["OCR_MODEL"] || "google/gemini-3.1-flash-lite",
      max_tokens: 3000,
      messages: [
        { role: "system", content: "Thai pharmaceutical invoice OCR. Extract exactly as printed. Plain numbers, no commas. Tax ID 13 digits. po_no only if printed. grand_total = final payable incl. VAT. vat_amount printed VAT or null. Leave common_name/gpu_code/tpu_code empty unless printed. raw_text must be an empty string." },
        { role: "user", content: [
          { type: "text", text: "Return the invoice JSON." },
          { type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } },
        ] },
      ],
      response_format: { type: "json_schema", json_schema: { name: "invoice", strict: true, schema } },
    }),
  });
  if (res.status === 429) throw new Error("ระบบ AI ถูกใช้งานหนาแน่น กรุณาลองใหม่อีกครั้ง");
  if (res.status === 402) throw new Error("เครดิต AI หมด กรุณาเติมเครดิตใน Workspace");
  await ok(res, "OCR");
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = json.choices?.[0]?.message?.content ?? "";
  if (!text) throw new Error("OCR ไม่สามารถอ่านเอกสารได้");
  return JSON.parse(extractJsonPayload(text)) as OcrResult;
}

async function runOpenRouterOcr(base64: string, mime: string): Promise<OcrResult> {
  const openRouterKey = process.env["OPENROUTER_API_KEY"] ?? process.env["OPEN_LOVABLE"] ?? process.env["OPENAI_API_KEY"];
  if (!openRouterKey) throw new Error("Missing OPENROUTER_API_KEY, OPEN_LOVABLE or OPENAI_API_KEY");
  const isOpenRouter = !!(process.env["OPENROUTER_API_KEY"] || process.env["OPEN_LOVABLE"]);
  const endpoint = isOpenRouter ? "https://openrouter.ai/api/v1/chat/completions" : "https://api.openai.com/v1/chat/completions";
  const model = process.env["OCR_MODEL"] || (isOpenRouter ? "google/gemini-3.1-flash-lite" : "gpt-4o-mini");
  const prompt = `You are a Thai invoice OCR engine. Extract invoice data and return valid JSON only. Include company_name, tax_id, invoice_no, po_no, invoice_date, salesperson, grand_total, vat_amount, raw_text, and items. Each item must include product_name, common_name, gpu_code, tpu_code, unit, quantity, unit_price, total_price, vat_inclusive_unit_price, vat_inclusive_total_price. Use numbers as plain numbers (no commas). If VAT is not clearly printed, set vat_amount to null. If the PO number is not printed, set po_no to null. Return JSON only, no markdown.`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${openRouterKey}`,
      "Content-Type": "application/json",
      ...(isOpenRouter ? { "HTTP-Referer": "https://invoice-insight.local", "X-Title": "Invoice Insight" } : {}),
    },
    body: JSON.stringify({
      model,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: `data:${mime};base64,${base64}` } },
        ],
      }],
      temperature: 0.1,
      max_tokens: 2500,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("OCR provider failed", res.status, text);
    throw new Error(`OCR provider failed [${res.status}]: ${text.slice(0, 300)}`);
  }

  const json = (await res.json()) as any;
  const rawText = json?.choices?.[0]?.message?.content ?? json?.output_text ?? "";
  if (!rawText) throw new Error("OCR ไม่สามารถอ่านเอกสารได้");
  const parsed = JSON.parse(extractJsonPayload(rawText));
  return parsed as OcrResult;
}

export async function runOcr(base64: string, mime: string): Promise<OcrResult> {
  if (process.env["OPENROUTER_API_KEY"] || process.env["OPEN_LOVABLE"] || process.env["OPENAI_API_KEY"]) {
    try {
      return await runOpenRouterOcr(base64, mime);
    } catch (err) {
      console.warn("OpenRouter/OpenAI OCR failed, falling back to Lovable legacy gateway", err);
    }
  }

  if (process.env["LOVABLE_API_KEY"]) {
    return await runLegacyLovableOcr(base64, mime);
  }

  throw new Error("Missing OCR provider. Set OPENROUTER_API_KEY/OPEN_LOVABLE or OPENAI_API_KEY (preferred), or LOVABLE_API_KEY for legacy fallback.");
}

// ---------- Matching ----------
const norm = (s: string) => (s ?? "").toString().toLowerCase().replace(/[^a-z0-9ก-๙]/g, "");
function sim(a: string, b: string) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.85;
  const grams = (s: string) => new Set(Array.from({ length: Math.max(1, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  const A = grams(x), B = grams(y);
  let n = 0; A.forEach((g) => B.has(g) && n++);
  return (2 * n) / (A.size + B.size);
}
const findCol = (h: string[], re: RegExp) => h.findIndex((c) => re.test(c ?? ""));

export type GenericCandidate = { common_name: string; gpu_code: string; tpu_code: string; score: number; source: string };

export type MatchedItem = OcrItem & {
  common_name: string; match_score: number;
  po_product?: string | undefined; po_qty?: number | undefined; po_price?: number | undefined; po_no?: string; candidates?: GenericCandidate[]; status: string;
};

const num = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const text = String(v ?? "").trim().replace(/,/g, "");
  return /^[-+]?\d*(\.\d+)?$/.test(text) ? Number(text) || 0 : 0;
};
const code = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const taxCode = (v: unknown) => code(v).padStart(13, "0");
const actualPoRows = (po: string[][], name: number, qty: number) => po.slice(1).filter((r) => {
  const label = String(r[name] ?? "").trim();
  return !!label && !/^(#|amount\b|total\b|รวม|drugs?\s*name)/i.test(label) && num(r[qty]) > 0;
});

/**
 * Matching rules:
 * 1. If the bill already gives common name + GPU + TPU, skip the TTMT lookup.
 * 2. Otherwise look up TTMT: exact TPU/GPU first, else trade name (+ manufacturer vs company name).
 * 3. Check against PO: exact GPU/TPU first, else Tax ID + quantity + unit price, else drug name within the same Tax ID.
 */
export function matchItems(items: OcrItem[], ttmt: string[][], po: string[][], bill: { tax_id: string; company_name: string }): MatchedItem[] {
  const th = ttmt[0] ?? [];
  const tGpu = findCol(th, /^\s*gpu/i), tTpu = findCol(th, /^\s*tpu/i);
  const tActive = findCol(th, /activeingredient|สามัญ|generic/i), tStrength = findCol(th, /strength|ความแรง/i);
  const tForm = findCol(th, /dispunit|รูปแบบ|form/i), tTrade = findCol(th, /tradename|การค้า|trade/i);
  const tMfr = findCol(th, /manufacturer|ผู้ผลิต/i);
  const ph = po[0] ?? [];
  const pTax = findCol(ph, /tax/i), pName = findCol(ph, /drugs?\s*name|ชื่อยา/i);
  const pQty = findCol(ph, /^\s*(qual|quan|qty|จำนวน)/i), pPrice = findCol(ph, /price\s*\/\s*unit|ราคา.*หน่วย/i);
  const pGpu = findCol(ph, /gpu/i), pTpu = findCol(ph, /tpu/i);
  const pNo = findCol(ph, /^\s*po\s*(no|number|เลข)/i);
  const billTax = code(bill.tax_id) ? taxCode(bill.tax_id) : "";
  const poRows = actualPoRows(po, pName, pQty);
  const commonOf = (r: string[]) => [r[tActive], r[tStrength], r[tForm]].filter(Boolean).join(" ");

  return items.map((it) => {
    let gpu = code(it.gpu_code), tpu = code(it.tpu_code), common = (it.common_name ?? "").trim();
    let score = 100;
    const complete = !!(common && gpu && tpu);
    let fromTtmt = complete;
    const candidates: GenericCandidate[] = [];
    if (!complete && !it.generic_confirmed) {
      for (const r of ttmt.slice(1)) {
        const similarity = tpu && code(r[tTpu]) === tpu ? 1 : gpu && code(r[tGpu]) === gpu ? 0.95 : Math.min(1, sim(it.product_name, String(r[tTrade] ?? "")) + 0.15 * sim(bill.company_name, String(r[tMfr] ?? "")));
        if (similarity >= 0.35 && commonOf(r)) candidates.push({ common_name: commonOf(r), gpu_code: code(r[tGpu]), tpu_code: code(r[tTpu]), score: Math.round(similarity * 100), source: "TTMT" });
      }
    }

    if (!complete && !it.generic_confirmed) {
      let row: string[] | undefined;
      if (tpu) row = ttmt.find((r) => code(r[tTpu]) === tpu);
      if (!row && gpu) row = ttmt.find((r) => code(r[tGpu]) === gpu);
      if (!row) {
        let bs = 0;
        for (const r of ttmt.slice(1)) {
          const s = sim(it.product_name, r[tTrade] ?? "") + 0.15 * sim(bill.company_name, r[tMfr] ?? "");
          if (s > bs) { bs = s; row = r; }
        }
        score = Math.round(Math.min(1, bs) * 100);
        if (bs < 0.55) row = undefined;
      }
      if (row) {
        fromTtmt = true;
        gpu ||= code(row[tGpu]); tpu ||= code(row[tTpu]); common ||= commonOf(row);
      }
    }

    // PO
    let p: string[] | undefined;
    if (tpu) p = poRows.find((r) => code(r[pTpu]) === tpu);
    if (!p && gpu) p = poRows.find((r) => code(r[pGpu]) === gpu);
    const sameTax = billTax ? poRows.filter((r) => taxCode(r[pTax]) === billTax) : poRows;
    if (!complete && !it.generic_confirmed) for (const r of sameTax) {
      const similarity = Math.max(sim(common, String(r[pName] ?? "")), sim(it.product_name, String(r[pName] ?? "")));
      const exactPrice = billTax && num(r[pQty]) === it.quantity && Math.abs(num(r[pPrice]) - it.unit_price) < 0.01;
      if (similarity >= 0.35 || exactPrice) candidates.push({ common_name: String(r[pName] ?? ""), gpu_code: code(r[pGpu]), tpu_code: code(r[pTpu]), score: exactPrice ? 95 : Math.round(similarity * 100), source: "PO" });
    }
    if (!p) p = sameTax.find((r) => num(r[pQty]) === it.quantity && Math.abs(num(r[pPrice]) - it.unit_price) < 0.01);
    if (!p) {
      let bs = 0, best: string[] | undefined;
      for (const r of sameTax) {
        const s = Math.max(sim(it.product_name, r[pName] ?? ""), common ? sim(common, r[pName] ?? "") : 0);
        if (s > bs) { bs = s; best = r; }
      }
      if (bs >= 0.55) p = best;
    }
    const poQty = p && pQty >= 0 ? num(p[pQty]) : undefined;
    const poPrice = p && pPrice >= 0 ? num(p[pPrice]) : undefined;
    if (p && !common) common = p[pName] ?? "";
    if (p && !gpu) gpu = code(p[pGpu]);
    if (p && !tpu) tpu = code(p[pTpu]);

    const issues: string[] = [];
    if (!fromTtmt && !p) issues.push("ไม่พบใน TTMT");
    if (!p) issues.push("ไม่พบใน PO");
    else {
      if (poQty !== undefined && poQty !== it.quantity) issues.push("จำนวนไม่ตรง PO");
      if (poPrice !== undefined && Math.abs(poPrice - it.unit_price) > 0.01) issues.push("ราคาไม่ตรง PO");
    }
    return {
      ...it, unit: it.unit ?? "", gpu_code: gpu, tpu_code: tpu, common_name: common, match_score: score,
      po_product: p ? String(p[pName] ?? "") : undefined, po_qty: poQty, po_price: poPrice, po_no: p && pNo >= 0 ? String(p[pNo] ?? "") : "",
      candidates: candidates.sort((a, b) => b.score - a.score).filter((c, i, all) => all.findIndex((other) => other.common_name === c.common_name && other.tpu_code === c.tpu_code) === i).slice(0, 5),
      status: issues.length ? issues.join(", ") : "ตรงกัน",
    };
  });
}

// ---------- KPI dashboard (PO vs INV) ----------
export type KpiResult = {
  poCount: number; poOrderCount: number; poValue: number; deliveredCount: number; deliveredValue: number;
  pendingCount: number; pendingValue: number; deliveredPct: number;
  invoiceCount: number; supplierCount: number; issueCount: number;
  topPending: { name: string; company: string; qty: number; value: number }[];
};

/**
 * A PO line counts as delivered when an INV row matches it by TPU/GPU code,
 * else by Tax ID + quantity + unit price, else by drug name within the same Tax ID.
 */
/** PO "Status logistics": delivered only when it says จัดส่งแล้ว and carries a date/time. */
export function isDeliveredStatus(v: unknown): boolean {
  const t = String(v ?? "").trim();
  if (typeof v === "number") return false;
  return /จัดส่งแล้ว|delivered/i.test(t) && /\d{1,4}\s*[\/:.\-]\s*\d{1,2}/.test(t);
}

export function computeKpi(po: string[][], inv: string[][]): KpiResult {
  const ph = po[0] ?? [];
  const pTax = findCol(ph, /tax/i), pName = findCol(ph, /drugs?\s*name|ชื่อยา/i);
  const pQty = findCol(ph, /^\s*(qual|quan|qty|จำนวน)/i), pPrice = findCol(ph, /price\s*\/\s*unit|ราคา.*หน่วย/i);
  const pGpu = findCol(ph, /gpu/i), pTpu = findCol(ph, /tpu/i);
  const pCompany = findCol(ph, /company|บริษัท|supplier|vendor/i);
  const invRows = inv.slice(1).filter((r) => r[1] || r[8]);
  const poRows = actualPoRows(po, pName, pQty);
  const pNo = findCol(ph, /^\s*po\s*(no|number)/i);
  const usedInvoices = new Set<string[]>();
  const pStatus = findCol(ph, /status\s*logistic|สถานะ.*จัดส่ง/i);

  const delivered = new Array(poRows.length).fill(false);
  poRows.forEach((r, i) => {
    if (pStatus >= 0) { delivered[i] = isDeliveredStatus(r[pStatus]); return; }
    const gpu = code(r[pGpu]), tpu = code(r[pTpu]), tax = code(r[pTax]) ? taxCode(r[pTax]) : "";
    const qty = num(r[pQty]), price = num(r[pPrice]);
    let hit: string[] | undefined;
    const available = invRows.filter((v) => !usedInvoices.has(v) && (!tax || taxCode(v[3]) === tax));
    if (tpu) hit = available.find((v) => code(v[7]) === tpu);
    if (!hit && gpu) hit = available.find((v) => code(v[6]) === gpu);
    const sameTax = available;
    if (!hit) hit = sameTax.find((v) => num(v[9]) === qty && Math.abs(num(v[11]) - price) < 0.01);
    if (!hit) hit = sameTax.find((v) => sim(v[8] ?? "", r[pName] ?? "") >= 0.6);
    delivered[i] = !!hit;
    if (hit) usedInvoices.add(hit);
  });

  const valueOf = (r: string[]) => num(r[pQty]) * num(r[pPrice]);
  const poValue = poRows.reduce((s, r) => s + valueOf(r), 0);
  const deliveredRows = poRows.filter((_, i) => delivered[i]);
  const pendingRows = poRows.filter((_, i) => !delivered[i]);
  const deliveredValue = deliveredRows.reduce((s, r) => s + valueOf(r), 0);
  const pendingValue = poValue - deliveredValue;

  const byName = new Map<string, { name: string; company: string; qty: number; value: number }>();
  for (const r of pendingRows) {
    const k = norm(r[pName] ?? "");
    const cur = byName.get(k) ?? { name: r[pName] ?? "-", company: pCompany >= 0 ? (r[pCompany] ?? "") : "", qty: 0, value: 0 };
    cur.qty += num(r[pQty]); cur.value += valueOf(r);
    byName.set(k, cur);
  }
  const topPending = [...byName.values()].sort((a, b) => b.value - a.value).slice(0, 10);

  return {
    poCount: poRows.length, poOrderCount: pNo >= 0 ? new Set(poRows.map((r) => String(r[pNo] ?? "").trim()).filter(Boolean)).size : 0, poValue,
    deliveredCount: deliveredRows.length, deliveredValue,
    pendingCount: pendingRows.length, pendingValue,
    deliveredPct: poRows.length ? Math.round((deliveredRows.length / poRows.length) * 100) : 0,
    invoiceCount: new Set(invRows.map((r) => r[1]).filter(Boolean)).size,
    supplierCount: new Set(invRows.map((r) => code(r[3])).filter(Boolean)).size,
    issueCount: invRows.filter((r) => (r[16] ?? "") && r[16] !== "ตรงกัน").length,
    topPending,
  };
}

// ---------- LINE ----------
const fmt = (n: number) => Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function sendLine(inv: { invoice_no: string; po_no?: string; timestamp?: string; company_name: string; invoice_date: string; salesperson: string; grand_total: number; image_url?: string; items: { product_name: string; common_name?: string; gpu_code?: string; tpu_code?: string; unit?: string; quantity: number; unit_price: number; total_price: number; po_no?: string; status?: string; match_score?: number }[] }) {
  const token = process.env["LINE_CHANNEL_ACCESS_TOKEN"];
  if (!token) return { sent: false, reason: "ยังไม่ได้ตั้งค่า LINE" };
  const row = (l: string, v: string) => ({ type: "box", layout: "horizontal", contents: [
    { type: "text", text: l, size: "xs", color: "#888888", flex: 2 },
    { type: "text", text: v || "-", size: "xs", color: "#000000", flex: 4, wrap: true, align: "end" }] });
  const summary = {
    type: "bubble",
    size: "kilo",
    header: { type: "box", layout: "vertical", backgroundColor: "#000000", contents: [
      { type: "text", text: "SOBPRAB DUUGS · บันทึกสำเร็จ", color: "#FFFFFF", size: "xxs", weight: "bold" },
      { type: "text", text: inv.invoice_no || "-", color: "#FFFFFF", size: "xl", weight: "bold" }] },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: [
      row("Timestamp", inv.timestamp || new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })),
      row("เลข PO", inv.po_no || [...new Set(inv.items.map((it) => it.po_no).filter(Boolean))].join(", ")),
      row("เลขที่บิล", inv.invoice_no), row("จำนวนรายการยา", String(inv.items.length)), { type: "separator", margin: "md" },
      { type: "box", layout: "horizontal", margin: "md", contents: [
        { type: "text", text: "รวมสุทธิ", weight: "bold", size: "sm" },
        { type: "text", text: `฿${fmt(inv.grand_total)}`, weight: "bold", size: "lg", align: "end" }] }] },
    ...(inv.image_url ? { footer: { type: "box", layout: "vertical", contents: [
      { type: "button", style: "primary", color: "#000000", height: "sm", action: { type: "uri", label: "ดูรูปถ่ายบิล", uri: inv.image_url } }] } } : {}),
  };
  const itemBubbles = [];
  for (let i = 0; i < inv.items.length && itemBubbles.length < 11; i += 5) {
    itemBubbles.push({ type: "bubble", size: "kilo", body: { type: "box", layout: "vertical", spacing: "md", contents: [
      { type: "text", text: `รายการ ${i + 1}–${Math.min(i + 5, inv.items.length)}`, size: "xxs", color: "#888888", weight: "bold" },
      ...inv.items.slice(i, i + 5).map((it) => ({ type: "box", layout: "vertical", contents: [
        { type: "text", text: it.product_name || "-", size: "sm", weight: "bold", wrap: true },
        row("จำนวน", `${it.quantity} ${it.unit ?? ""}`),
        row("ราคา/หน่วย", `฿${fmt(it.unit_price)}`),
        row("ราคารวมรายการ", `฿${fmt(it.total_price)}`)] })),
    ] } });
  }
  const contents = itemBubbles.length ? { type: "carousel", contents: [summary, ...itemBubbles] } : summary;
  const res = await fetch("https://api.line.me/v2/bot/message/broadcast", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ type: "flex", altText: `บันทึกบิล ${inv.invoice_no} ฿${fmt(inv.grand_total)}`, contents }] }),
  });
  if (!res.ok) { const t = await res.text(); console.error("LINE", res.status, t); return { sent: false, reason: `LINE ${res.status}: ${t.slice(0, 200)}` }; }
  return { sent: true };
}

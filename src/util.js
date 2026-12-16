export const now = () => Date.now();

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function safeJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

/** Validate an optional/required string field from a request body. */
export function str(value, name, { max = 4000, required = false } = {}) {
  if (value == null || value === '') {
    if (required) throw httpError(400, `${name} is required`);
    return null;
  }
  if (typeof value !== 'string') throw httpError(400, `${name} must be text`);
  const s = value.trim();
  if (!s) {
    if (required) throw httpError(400, `${name} is required`);
    return null;
  }
  if (s.length > max) throw httpError(400, `${name} is too long (max ${max} characters)`);
  return s;
}

export function toId(value, name = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw httpError(400, `Invalid ${name}`);
  return n;
}

/** Highest {{n}} placeholder in a WhatsApp template body. */
export function templateParamCount(body) {
  let max = 0;
  for (const m of String(body || '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)) max = Math.max(max, Number(m[1]));
  return max;
}

export function renderTemplate(body, params = []) {
  return String(body || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => params[n - 1] ?? m);
}

export function preview(text, type) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t) return t.slice(0, 140);
  return type && type !== 'text' ? `[${type}]` : '';
}

export const normalizePhone = (v) => String(v || '').replace(/\D/g, '');

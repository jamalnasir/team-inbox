// Small CSV reader and writer for contact import and export (RFC 4180 style).

/** Parse CSV text into rows of cells. The delimiter (comma, semicolon or tab) is detected from the first line. */
export function parseCsv(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const firstLine = s.split(/\r?\n/, 1)[0];
  const count = (d) => firstLine.split(d).length - 1;
  const delim = [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best), ',');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  // Drop lines that are completely empty.
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/**
 * One CSV cell. Values that a spreadsheet would run as a formula (starting with = + - @)
 * get a leading apostrophe, so an exported contact name can't execute anything when opened.
 */
export function csvCell(value) {
  let v = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
  return /[",\r\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Undo csvCell's formula guard on import. */
export const unguard = (v) => String(v ?? '').trim().replace(/^'(?=[=+\-@])/, '');

/** Rows of values → CSV text with a UTF-8 BOM, so Excel reads accents correctly. */
export const toCsv = (rows) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

// ============================================================
//  Happy Man Academy — CSV parsing for onboarding imports
//
//  Small RFC 4180-style parser (quoted commas, escaped quotes,
//  CRLF/LF, UTF-8 BOM). No third-party dependency.
// ============================================================

// Parse CSV text into an array of string arrays. Blank trailing lines are
// ignored; an unclosed quote throws a clear error.
export function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else if (ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (quoted) throw new Error('CSV has an unclosed quoted field. Check the quotation marks and try again.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(cell => String(cell).trim() !== ''));
}

export function csvRowsToObjects(rows) {
  if (!rows.length) return [];
  const headers = rows[0].map(h => String(h).trim().toLowerCase().replace(/[\s_-]+/g, ''));
  return rows.slice(1).map((cells, index) => {
    const obj = { __line: index + 2 };
    headers.forEach((h, i) => { if (h) obj[h] = String(cells[i] ?? '').trim(); });
    return obj;
  });
}

export function normalizeHeader(h) {
  return String(h || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

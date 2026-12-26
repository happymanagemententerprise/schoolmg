// Store-only ZIP and RFC 4180 CSV builders for school data exports.
// Kept dependency-free so the Edge Function bundles with no extra npm imports.

export interface ZipPart {
  name: string;
  data: Uint8Array;
}

const encoder = new TextEncoder();

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = (c >>> 8) ^ crcTable[(c ^ data[i]) & 0xff];
  return (c ^ 0xffffffff) >>> 0;
}

export function csvFromRows(rows: any[]): Uint8Array {
  if (!rows || !rows.length) return encoder.encode('\uFEFF');
  const columns = Object.keys(rows[0]);
  const cell = (value: any) => {
    if (value === null || value === undefined) return '""';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [columns.map(cell).join(',')];
  for (const row of rows) lines.push(columns.map(column => cell(row[column])).join(','));
  return encoder.encode('\uFEFF' + lines.join('\r\n') + '\r\n');
}

export function zipStore(parts: ZipPart[]): Uint8Array {
  const now = new Date();
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
  const entries: { name: Uint8Array; data: Uint8Array; crc: number; localOffset: number }[] = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;

  for (const part of parts) {
    const name = encoder.encode(part.name);
    const data = part.data;
    const crc = crc32(data);
    const hdr = new DataView(new ArrayBuffer(30));
    hdr.setUint32(0, 0x04034b50, true); hdr.setUint16(4, 20, true); hdr.setUint16(6, 0, true);
    hdr.setUint16(8, 0, true); hdr.setUint16(10, time, true); hdr.setUint16(12, date, true);
    hdr.setUint32(14, crc, true); hdr.setUint32(18, data.length, true); hdr.setUint32(22, data.length, true);
    hdr.setUint16(26, name.length, true); hdr.setUint16(28, 0, true);
    entries.push({ name, data, crc, localOffset: offset });
    chunks.push(new Uint8Array(hdr.buffer), name, data);
    offset += 30 + name.length + data.length;
  }

  const dirStart = offset;
  for (const entry of entries) {
    const hdr = new DataView(new ArrayBuffer(46));
    hdr.setUint32(0, 0x02014b50, true); hdr.setUint16(4, 20, true); hdr.setUint16(6, 20, true);
    hdr.setUint16(8, 0, true); hdr.setUint16(10, 0, true); hdr.setUint16(12, time, true); hdr.setUint16(14, date, true);
    hdr.setUint32(16, entry.crc, true); hdr.setUint32(20, entry.data.length, true); hdr.setUint32(24, entry.data.length, true);
    hdr.setUint16(28, entry.name.length, true); hdr.setUint16(30, 0, true); hdr.setUint16(32, 0, true);
    hdr.setUint16(34, 0, true); hdr.setUint16(36, 0, true);
    hdr.setUint32(38, 0, true); hdr.setUint32(42, entry.localOffset, true);
    chunks.push(new Uint8Array(hdr.buffer), entry.name);
    offset += 46 + entry.name.length;
  }

  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(4, 0, true); eocd.setUint16(6, 0, true);
  eocd.setUint16(8, entries.length, true); eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, offset - dirStart, true); eocd.setUint32(16, dirStart, true); eocd.setUint16(20, 0, true);
  chunks.push(new Uint8Array(eocd.buffer));

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) { out.set(chunk, cursor); cursor += chunk.length; }
  return out;
}

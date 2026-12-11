// ============================================================
//  Happy Man Academy — tiny dependency-free PDF writer
//
//  Produces a real .pdf Blob (no print dialog, no external
//  libraries). It understands just enough PDF to lay out report
//  cards and timetables: A4 pages, Helvetica text, rules,
//  filled rectangles and embedded PNG logos.
//
//  Text is written as WinAnsi/Latin-1 bytes so accented names and
//  punctuation survive without needing a Unicode font.
// ============================================================

const PAGE = {
  a4:          { width: 595.28, height: 841.89 },
  a4Landscape: { width: 841.89, height: 595.28 }
};

const FONT_REGULAR = 'F1';
const FONT_BOLD = 'F2';

// ── byte helpers ────────────────────────────────────────────

function latin1(value) {
  const text = String(value ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ');
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += String.fromCharCode(code <= 255 ? code : 63);
  }
  return out;
}

function bytes(value) {
  const text = latin1(value);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function concat(parts) {
  let total = 0;
  parts.forEach(part => { total += part.length; });
  const out = new Uint8Array(total);
  let offset = 0;
  parts.forEach(part => { out.set(part, offset); offset += part.length; });
  return out;
}

function escapeText(value) {
  return latin1(value)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[\r\n\t]/g, ' ');
}

function number(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 100) / 100);
}

function hexToRgb(hex) {
  const value = String(hex || '#000000').replace('#', '');
  const full = value.length === 3
    ? value.split('').map(ch => ch + ch).join('')
    : value.padEnd(6, '0').slice(0, 6);
  return [
    parseInt(full.slice(0, 2), 16) / 255 || 0,
    parseInt(full.slice(2, 4), 16) / 255 || 0,
    parseInt(full.slice(4, 6), 16) / 255 || 0
  ];
}

// ── text measuring (uses the browser canvas when available) ──

let measureContext = null;

function measure(text, size, bold) {
  const value = latin1(text);
  if (measureContext === null && typeof document !== 'undefined') {
    try { measureContext = document.createElement('canvas').getContext('2d'); }
    catch { measureContext = false; }
  }
  if (measureContext) {
    measureContext.font = `${bold ? 'bold ' : ''}${size}px Arial, Helvetica, sans-serif`;
    return measureContext.measureText(value).width;
  }
  return value.length * size * 0.53;
}

function truncate(text, maxWidth, size, bold) {
  let value = latin1(text);
  if (measure(value, size, bold) <= maxWidth) return value;
  const ellipsis = '...';
  while (value.length > 1 && measure(value + ellipsis, size, bold) > maxWidth) {
    value = value.slice(0, -1);
  }
  return value + ellipsis;
}

function wrap(text, maxWidth, size, bold) {
  const words = latin1(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  words.forEach(word => {
    const next = line ? `${line} ${word}` : word;
    if (measure(next, size, bold) <= maxWidth) {
      line = next;
      return;
    }
    if (line) lines.push(line);
    if (measure(word, size, bold) <= maxWidth) {
      line = word;
      return;
    }
    // A single long word: break it across lines.
    let rest = word;
    while (rest.length) {
      let cut = rest.length;
      while (cut > 1 && measure(rest.slice(0, cut), size, bold) > maxWidth) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = '';
  });
  if (line) lines.push(line);
  return lines;
}

// ── image loading ───────────────────────────────────────────

export async function loadImageForPdf(url, maxDimension = 240) {
  if (!url || typeof document === 'undefined') return null;
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      if (/^https?:/i.test(url)) image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });
    const naturalWidth = img.naturalWidth || img.width || 1;
    const naturalHeight = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(img, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const rgb = new Uint8Array(width * height * 3);
    const alpha = new Uint8Array(width * height);
    let hasAlpha = false;
    for (let i = 0, p = 0, a = 0; i < data.length; i += 4, p += 3, a += 1) {
      rgb[p] = data[i];
      rgb[p + 1] = data[i + 1];
      rgb[p + 2] = data[i + 2];
      alpha[a] = data[i + 3];
      if (data[i + 3] < 255) hasAlpha = true;
    }
    return { width, height, rgb, alpha: hasAlpha ? alpha : null };
  } catch {
    return null;
  }
}

// ── document ────────────────────────────────────────────────

export class PdfBuilder {
  constructor({ size = 'a4', landscape = false, margin = 46 } = {}) {
    const page = landscape ? PAGE.a4Landscape : (PAGE[size] || PAGE.a4);
    this.width = page.width;
    this.height = page.height;
    this.margin = margin;
    this.pages = [];
    this.page = null;
    this.cursor = margin;
    this.addPage();
  }

  get contentWidth() {
    return this.width - this.margin * 2;
  }

  get contentRight() {
    return this.width - this.margin;
  }

  // Leave room for the auto footer drawn at save time.
  get bottom() {
    return this.height - this.margin - 14;
  }

  addPage() {
    this.page = { content: [], images: [] };
    this.pages.push(this.page);
    this.cursor = this.margin;
    return this.page;
  }

  ensure(requiredHeight) {
    if (this.cursor + requiredHeight <= this.bottom) return false;
    this.addPage();
    return true;
  }

  text(value, x, topY, options = {}) {
    const {
      size = 10,
      bold = false,
      color = '#20242b',
      align = 'left',
      maxWidth = 0
    } = options;
    let content = latin1(value);
    if (maxWidth > 0) content = truncate(content, maxWidth, size, bold);
    const width = measure(content, size, bold);
    let drawX = x;
    if (align === 'center') drawX = x - width / 2;
    else if (align === 'right') drawX = x - width;
    const baseline = this.height - (topY + size * 0.8);
    const [r, g, b] = hexToRgb(color);
    this.page.content.push(
      `BT /${bold ? FONT_BOLD : FONT_REGULAR} ${number(size)} Tf ` +
      `${number(r)} ${number(g)} ${number(b)} rg ` +
      `1 0 0 1 ${number(drawX)} ${number(baseline)} Tm (${escapeText(content)}) Tj ET`
    );
    return width;
  }

  paragraph(value, x, topY, options = {}) {
    const {
      size = 10,
      bold = false,
      color = '#20242b',
      lineHeight = size * 1.4,
      maxWidth = this.contentWidth
    } = options;
    let y = topY;
    const lines = wrap(value, maxWidth, size, bold);
    lines.forEach(line => {
      if (y + lineHeight > this.bottom) {
        this.addPage();
        y = this.margin;
      }
      this.text(line, x, y, { size, bold, color });
      y += lineHeight;
    });
    return y;
  }

  rect(x, topY, width, height, { fill = null, stroke = null, lineWidth = 0.6 } = {}) {
    const y = this.height - topY - height;
    if (fill) {
      const [r, g, b] = hexToRgb(fill);
      this.page.content.push(`${number(r)} ${number(g)} ${number(b)} rg ${number(x)} ${number(y)} ${number(width)} ${number(height)} re f`);
    }
    if (stroke) {
      const [r, g, b] = hexToRgb(stroke);
      this.page.content.push(`${number(lineWidth)} w ${number(r)} ${number(g)} ${number(b)} RG ${number(x)} ${number(y)} ${number(width)} ${number(height)} re S`);
    }
  }

  line(x1, topY1, x2, topY2, { color = '#d8dedb', width = 0.6 } = {}) {
    const [r, g, b] = hexToRgb(color);
    this.page.content.push(
      `${number(width)} w ${number(r)} ${number(g)} ${number(b)} RG ` +
      `${number(x1)} ${number(this.height - topY1)} m ${number(x2)} ${number(this.height - topY2)} l S`
    );
  }

  image(image, x, topY, width, height) {
    if (!image) return;
    const name = `Im${this.page.images.length + 1}`;
    this.page.images.push({ name, image });
    const y = this.height - topY - height;
    this.page.content.push(`q ${number(width)} 0 0 ${number(height)} ${number(x)} ${number(y)} cm /${name} Do Q`);
  }

  save(filename) {
    const data = this.build();
    const blob = new Blob([data], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  build() {
    const objects = [];
    const reserve = () => { objects.push(null); return objects.length; };
    const add = body => { objects.push(body); return objects.length; };
    const set = (id, body) => { objects[id - 1] = body; };

    const pagesId = reserve();
    const regularFontId = add(bytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'));
    const boldFontId = add(bytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'));

    const pageIds = [];
    const totalPages = this.pages.length;
    this.pages.forEach((page, index) => {
      this.appendFooter(page, index + 1, totalPages);

      const xobjects = [];
      page.images.forEach(entry => {
        const { image } = entry;
        let smaskId = null;
        if (image.alpha) {
          smaskId = add(streamObject(
            `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
            `/ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${image.alpha.length} >>`,
            image.alpha
          ));
        }
        const dict = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
          `${smaskId ? `/SMask ${smaskId} 0 R ` : ''}/Length ${image.rgb.length} >>`;
        const imageId = add(streamObject(dict, image.rgb));
        xobjects.push(`/${entry.name} ${imageId} 0 R`);
      });

      const content = bytes(page.content.join('\n'));
      const contentId = add(streamObject(`<< /Length ${content.length} >>`, content));
      const resources = `<< /Font << /F1 ${regularFontId} 0 R /F2 ${boldFontId} 0 R >> ` +
        `${xobjects.length ? `/XObject << ${xobjects.join(' ')} >> ` : ''}>>`;
      const pageId = add(bytes(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${number(this.width)} ${number(this.height)}] ` +
        `/Resources ${resources} /Contents ${contentId} 0 R >>`
      ));
      pageIds.push(pageId);
    });

    set(pagesId, bytes(
      `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`
    ));
    const catalogId = add(bytes(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`));

    const chunks = [];
    let length = 0;
    const push = chunk => { chunks.push(chunk); length += chunk.length; };

    push(bytes('%PDF-1.4\n'));
    push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const offsets = [];
    objects.forEach((body, index) => {
      offsets[index] = length;
      push(bytes(`${index + 1} 0 obj\n`));
      push(body);
      push(bytes('\nendobj\n'));
    });

    const xrefOffset = length;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    offsets.forEach(offset => { xref += `${String(offset).padStart(10, '0')} 00000 n \n`; });
    xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\n`;
    xref += `startxref\n${xrefOffset}\n%%EOF\n`;
    push(bytes(xref));

    return concat(chunks);
  }

  appendFooter(page, index, total) {
    const y = this.height - 30;
    const [r, g, b] = hexToRgb('#d8dedb');
    page.content.push(
      `${number(0.6)} w ${number(r)} ${number(g)} ${number(b)} RG ` +
      `${number(this.margin)} ${number(this.height - y)} m ${number(this.contentRight)} ${number(this.height - y)} l S`
    );
    const label = `Page ${index} of ${total}`;
    page.content.push(
      `BT /${FONT_REGULAR} 8 Tf 0.42 0.45 0.48 rg 1 0 0 1 ` +
      `${number(this.contentRight - measure(label, 8, false))} ${number(this.height - (y + 8))} Tm (${escapeText(label)}) Tj ET`
    );
  }
}

function streamObject(dictionary, data) {
  const head = bytes(`${dictionary}\nstream\n`);
  const tail = bytes('\nendstream');
  return concat([head, data, tail]);
}

// ── shared layout helpers ───────────────────────────────────

export const PDF_COLORS = {
  ink: '#20242b',
  muted: '#68737b',
  faint: '#98a3a0',
  line: '#dfe6e3',
  soft: '#f4f7f6',
  academy: '#254c46',
  green: '#2f8f68',
  coral: '#c95543',
  white: '#ffffff'
};

export function safePdfName(value) {
  return String(value || 'document')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'document';
}

// ============================================================
//  Happy Man Academy — branded operational report PDF
//
//  Generates a real paginated PDF from a { title, headers, rows }
//  report using the shared PdfBuilder and the active school's brand.
// ============================================================

import { PdfBuilder, loadImageForPdf, safePdfName, PDF_COLORS } from './pdfBuilder.js';

const HEADER_ROW_HEIGHT = 22;
const DATA_ROW_HEIGHT = 19;

function columnWidths(headers, rows, total) {
  const sample = rows.slice(0, 80);
  const weights = headers.map((header, index) => {
    const longest = sample.reduce((max, row) => Math.max(max, String(row[index] ?? '').length), String(header ?? '').length);
    return Math.min(Math.max(longest, 8), 34);
  });
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const widths = weights.map(weight => Math.max(40, total * weight / sum));
  const excess = widths.reduce((a, b) => a + b, 0) - total;
  if (excess > 0) {
    const scale = total / widths.reduce((a, b) => a + b, 0);
    return widths.map(width => width * scale);
  }
  const deficit = total - widths.reduce((a, b) => a + b, 0);
  return widths.map((width, index) => width + deficit / widths.length + (index === 0 ? 0 : 0));
}

function drawBrandHeader(doc, { brand, logo, accent, title, subtitle }) {
  let y = doc.margin;
  let left = doc.margin;
  if (logo) {
    const height = 32;
    const width = Math.min(90, height * (logo.width / logo.height));
    doc.image(logo, left, y, width, height);
    left += width + 10;
  } else {
    doc.rect(left, y, 32, 32, { fill: accent });
    doc.text(brand.initials || 'S', left + 16, y + 9, {
      size: 13, bold: true, color: PDF_COLORS.white, align: 'center'
    });
    left += 42;
  }
  doc.text(brand.name || 'School', left, y + 2, { size: 14, bold: true, color: accent });
  doc.text(brand.tagline || '', left, y + 19, { size: 7.5, color: PDF_COLORS.muted });
  doc.text('OPERATIONAL REPORT', doc.contentRight, y + 2, {
    size: 9, bold: true, color: PDF_COLORS.ink, align: 'right'
  });
  doc.text(new Date().toLocaleString('en-NG'), doc.contentRight, y + 17, {
    size: 7.5, color: PDF_COLORS.muted, align: 'right'
  });
  y += 42;
  doc.line(doc.margin, y, doc.contentRight, y, { color: accent, width: 1 });
  y += 12;
  doc.text(title || 'Report', doc.margin, y, { size: 13, bold: true, color: PDF_COLORS.ink });
  if (subtitle) doc.text(subtitle, doc.margin, y + 17, { size: 8, color: PDF_COLORS.muted });
  return y + (subtitle ? 34 : 24);
}

function drawColumnHeader(doc, y, headers, widths, accent) {
  doc.rect(doc.margin, y, doc.contentWidth, HEADER_ROW_HEIGHT, { fill: accent });
  let x = doc.margin;
  widths.forEach((width, index) => {
    doc.text(String(headers[index] ?? ''), x + 5, y + 6, {
      size: 7.5, bold: true, color: PDF_COLORS.white, maxWidth: width - 10
    });
    x += width;
  });
  return y + HEADER_ROW_HEIGHT;
}

export async function downloadOperationalReportPdf({
  brand = {},
  title = 'Operational report',
  subtitle = '',
  headers = [],
  rows = [],
  filename
} = {}) {
  const logo = brand.logoUrl ? await loadImageForPdf(brand.logoUrl, 140).catch(() => null) : null;
  const accent = /^#[0-9a-f]{6}$/i.test(String(brand.primaryColor || '')) ? brand.primaryColor : PDF_COLORS.academy;
  const doc = new PdfBuilder({ size: 'a4', landscape: true, margin: 34 });
  const widths = columnWidths(headers, rows, doc.contentWidth);

  let y = drawBrandHeader(doc, { brand, logo, accent, title, subtitle });
  y = drawColumnHeader(doc, y, headers, widths, accent);

  if (!rows.length) {
    doc.text('No records found.', doc.margin + 6, y + 8, { size: 9, color: PDF_COLORS.muted });
  }
  rows.forEach((row, index) => {
    if (y + DATA_ROW_HEIGHT > doc.bottom) {
      doc.addPage();
      y = doc.margin;
      doc.text(title || 'Report', doc.margin, y, { size: 11, bold: true, color: accent });
      y += 20;
      y = drawColumnHeader(doc, y, headers, widths, accent);
    }
    if (index % 2 === 1) doc.rect(doc.margin, y, doc.contentWidth, DATA_ROW_HEIGHT, { fill: PDF_COLORS.soft });
    let x = doc.margin;
    widths.forEach((width, col) => {
      doc.text(String(row[col] ?? ''), x + 5, y + 5, {
        size: 7.5, color: PDF_COLORS.ink, maxWidth: width - 10
      });
      x += width;
    });
    y += DATA_ROW_HEIGHT;
  });

  const safe = safePdfName(filename || `${brand.name || 'School'} - ${title || 'report'}`);
  doc.save(safe);
  return safe;
}

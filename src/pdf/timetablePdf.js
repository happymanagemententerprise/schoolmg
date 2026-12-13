// ============================================================
//  Happy Man Academy — timetable PDF
//
//  Renders one weekly timetable per page (landscape A4) as a real
//  .pdf file. Used by the class timetable and the whole-school
//  timetable download buttons.
// ============================================================

import { PdfBuilder, loadImageForPdf, safePdfName, PDF_COLORS } from './pdfBuilder.js';

const DAY_COLUMN = 62;
const HEADER_HEIGHT = 30;
const ROW_HEIGHT = 66;
const CELL_PAD = 5;

export async function downloadTimetablePdf({
  brand = {},
  sessionName = '',
  termName = '',
  schedules = [],
  filename
} = {}) {
  const list = (Array.isArray(schedules) ? schedules : [schedules]).filter(Boolean);
  if (!list.length) throw new Error('No timetable to download.');

  const logo = brand.logoUrl ? await loadImageForPdf(brand.logoUrl, 200) : null;
  const doc = new PdfBuilder({ size: 'a4', landscape: true, margin: 28 });

  list.forEach((schedule, index) => {
    if (index > 0) doc.addPage();
    drawTimetablePage(doc, { brand, logo, sessionName, termName, schedule });
  });

  const name = filename || (
    list.length > 1
      ? `${brand.name || 'School'} - school timetable - ${termName || 'term'}`
      : `${brand.name || 'School'} - ${list[0].name || 'class'} timetable - ${termName || 'term'}`
  );
  const safe = safePdfName(name);
  doc.save(safe);
  return safe;
}

function drawTimetablePage(doc, { brand, logo, sessionName, termName, schedule }) {
  let y = doc.margin;
  let left = doc.margin;

  if (logo) {
    const height = 34;
    const width = Math.min(96, height * (logo.width / logo.height));
    doc.image(logo, left, y, width, height);
    left += width + 10;
  } else {
    doc.rect(left, y, 34, 34, { fill: PDF_COLORS.academy });
    doc.text(brand.initials || 'S', left + 17, y + 9, {
      size: 14, bold: true, color: PDF_COLORS.white, align: 'center'
    });
    left += 44;
  }

  doc.text(brand.name || 'School', left, y + 2, {
    size: 15, bold: true, color: PDF_COLORS.academy
  });
  doc.text(brand.tagline || '', left, y + 20, {
    size: 7.5, color: PDF_COLORS.muted
  });

  doc.text('WEEKLY TIMETABLE', doc.contentRight, y + 2, {
    size: 10, bold: true, color: PDF_COLORS.ink, align: 'right'
  });
  doc.text(sessionName || '', doc.contentRight, y + 17, {
    size: 7.5, color: PDF_COLORS.muted, align: 'right'
  });
  doc.text(termName || '', doc.contentRight, y + 29, {
    size: 7.5, color: PDF_COLORS.muted, align: 'right'
  });

  y += 44;
  doc.line(doc.margin, y, doc.contentRight, y, { color: PDF_COLORS.academy, width: 1 });
  y += 12;

  doc.text(schedule.name || 'Class', doc.margin, y, {
    size: 13, bold: true, color: PDF_COLORS.ink
  });
  const meta = [
    schedule.level === 'JSS' ? 'Junior secondary' : (schedule.level === 'SS' ? 'Senior secondary' : ''),
    schedule.stream || '',
    schedule.room || ''
  ].filter(Boolean).join('  ·  ');
  if (meta) {
    doc.text(meta, doc.margin, y + 18, { size: 8, color: PDF_COLORS.muted });
  }
  y += 32;

  const days = Array.isArray(schedule.days) ? schedule.days : [];
  const periodCount = Math.max(0, ...days.map(day => (Array.isArray(day.periods) ? day.periods.length : 0)));
  if (!days.length || !periodCount) {
    doc.text('This timetable is not available yet.', doc.margin, y, {
      size: 10, color: PDF_COLORS.muted
    });
    return;
  }

  const tableWidth = doc.contentWidth;
  const periodWidth = (tableWidth - DAY_COLUMN) / periodCount;

  // Table header: period number + time from the first populated day.
  doc.rect(doc.margin, y, tableWidth, HEADER_HEIGHT, { fill: '#eaf0ed' });
  doc.text('Day', doc.margin + 8, y + 9, {
    size: 8, bold: true, color: '#566461'
  });
  for (let p = 0; p < periodCount; p += 1) {
    const sample = days.find(day => day.periods[p])?.periods[p];
    const x = doc.margin + DAY_COLUMN + p * periodWidth;
    doc.text(`P${p + 1}`, x + periodWidth / 2, y + 6, {
      size: 8, bold: true, color: '#566461', align: 'center'
    });
    if (sample?.time) {
      doc.text(sample.time, x + periodWidth / 2, y + 17, {
        size: 6.5, color: PDF_COLORS.muted, align: 'center',
        maxWidth: periodWidth - 6
      });
    }
  }
  y += HEADER_HEIGHT;

  days.forEach((day, dayIndex) => {
    const rowTop = y;
    if (dayIndex % 2 === 1) {
      doc.rect(doc.margin, rowTop, tableWidth, ROW_HEIGHT, { fill: '#fbfcfb' });
    }
    doc.text(day.day || `Day ${dayIndex + 1}`, doc.margin + 8, rowTop + 12, {
      size: 8.5, bold: true, color: PDF_COLORS.academy
    });

    for (let p = 0; p < periodCount; p += 1) {
      const cellX = doc.margin + DAY_COLUMN + p * periodWidth;
      const entry = day.periods[p];
      if (!entry) {
        doc.line(cellX, rowTop, cellX, rowTop + ROW_HEIGHT, { color: '#eef2f0', width: 0.5 });
        continue;
      }
      const innerX = cellX + CELL_PAD;
      const innerWidth = periodWidth - CELL_PAD * 2;

      if (entry.free) {
        doc.text(entry.subject || 'Free', innerX, rowTop + 26, {
          size: 7.5, color: PDF_COLORS.faint, maxWidth: innerWidth
        });
      } else {
        if (entry.code) {
          doc.rect(innerX, rowTop + 7, Math.min(innerWidth, 8 + measureCode(entry.code)), 12, {
            fill: '#e2efe9'
          });
          doc.text(entry.code, innerX + 4, rowTop + 8, {
            size: 6.5, bold: true, color: PDF_COLORS.green, maxWidth: innerWidth - 8
          });
        }
        doc.text(entry.subject || '', innerX, rowTop + 24, {
          size: 7.5, bold: true, color: PDF_COLORS.ink, maxWidth: innerWidth
        });
        if (entry.teacher) {
          doc.text(entry.teacher, innerX, rowTop + 42, {
            size: 6.5, color: PDF_COLORS.muted, maxWidth: innerWidth
          });
        }
      }
      doc.line(cellX, rowTop, cellX, rowTop + ROW_HEIGHT, { color: '#eef2f0', width: 0.5 });
    }
    y += ROW_HEIGHT;
    doc.line(doc.margin, y, doc.contentRight, y, { color: '#eef2f0', width: 0.5 });
  });

  // Outer frame and day-column separator.
  doc.rect(doc.margin, y - days.length * ROW_HEIGHT - HEADER_HEIGHT, tableWidth,
    days.length * ROW_HEIGHT + HEADER_HEIGHT, { stroke: '#dfe6e3', lineWidth: 0.7 });
  doc.line(doc.margin + DAY_COLUMN, y - days.length * ROW_HEIGHT - HEADER_HEIGHT,
    doc.margin + DAY_COLUMN, y, { color: '#dfe6e3', width: 0.7 });

  doc.cursor = y + 10;
}

function measureCode(code) {
  return String(code || '').length * 5.2;
}

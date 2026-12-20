// ============================================================
//  Happy Man Academy — report card PDF
//
//  Builds a real PDF file from the same numbers the on-screen
//  report drawer shows. The current term is the only page set by
//  default; earlier terms are appended only when the user ticks
//  "Print all previous results".
// ============================================================

import { gradeLabel, passMark } from '../utils.js';
import { PdfBuilder, loadImageForPdf, safePdfName, PDF_COLORS } from './pdfBuilder.js';

const HEADER_HEIGHT = 22;
const ROW_HEIGHT = 20;
const CELL_WIDTH = 46;
const GRADE_WIDTH = 42;

function text(value) {
  return value === null || value === undefined || value === '' ? '-' : String(value);
}

function isPass(value) {
  return value !== null && value !== undefined && Number(value) >= passMark();
}

function statusTone(status) {
  const value = String(status || '').toLowerCase();
  if (/promot|graduate/.test(value)) return PDF_COLORS.green;
  if (/repeat|fail|pool/.test(value)) return PDF_COLORS.coral;
  return PDF_COLORS.muted;
}

export async function downloadReportCardPdf(model) {
  const {
    brand = {},
    sessionName,
    term,
    termName,
    student = {},
    grading,
    avg,
    status,
    attendance,
    scores = [],
    showT2 = false,
    showT1 = false,
    showPrevAvg = false,
    t2ById = {},
    t1ById = {},
    previousTerms = [],
    achievements = [],
    mentor,
    isDemo = false
  } = model;

  const logo = brand.logoUrl ? await loadImageForPdf(brand.logoUrl, 220) : null;
  const doc = new PdfBuilder({ size: 'a4', margin: 46 });
  const title = `${student.name || 'Student'} — ${termName || `Term ${term}`} report`;

  let y = drawFirstHeader(doc, {
    brand, logo, sessionName, termName, student, avg, status, attendance, grading
  });

  // ── main term table ────────────────────────────────────────
  const prevCount = (showT2 ? 1 : 0) + (showT1 ? 1 : 0) + (showPrevAvg ? 1 : 0);
  const subjectWidth = doc.contentWidth - CELL_WIDTH * 4 - GRADE_WIDTH - CELL_WIDTH * prevCount;
  const mainColumns = [
    { key: 'subject', label: 'Subject', width: Math.max(120, subjectWidth), align: 'left' },
    { key: 'midterm', label: grading.fields.midterm.label, width: CELL_WIDTH },
    { key: 'test', label: grading.fields.test.label, width: CELL_WIDTH },
    { key: 'exam', label: grading.fields.exam.label, width: CELL_WIDTH },
    { key: 'total', label: 'Total', width: CELL_WIDTH }
  ];
  if (showT2) mainColumns.push({ key: 't2', label: 'T2', width: CELL_WIDTH });
  if (showT1) mainColumns.push({ key: 't1', label: 'T1', width: CELL_WIDTH });
  if (showPrevAvg) mainColumns.push({ key: 'avg', label: showT2 && showT1 ? '3-Avg' : '2-Avg', width: CELL_WIDTH });
  mainColumns.push({ key: 'grade', label: 'Grade', width: GRADE_WIDTH });

  const mainRows = scores.map(score => {
    const t2 = t2ById[score.subjectId] ?? null;
    const t1 = t1ById[score.subjectId] ?? null;
    const vals = [score.score, showT2 ? t2 : null, showT1 ? t1 : null]
      .filter(value => value !== null && value !== undefined);
    const avg3 = vals.length
      ? Math.round(vals.reduce((sum, value) => sum + value, 0) / vals.length)
      : null;
    const row = {
      subject: score.name,
      midterm: text(score.midterm),
      test: text(score.ca),
      exam: text(score.exam),
      total: text(score.score),
      grade: score.score !== null && score.score !== undefined ? gradeLabel(score.score) : '-',
      pass: isPass(score.score)
    };
    if (showT2) row.t2 = text(t2);
    if (showT1) row.t1 = text(t1);
    if (showPrevAvg) {
      row.avg = text(avg3);
      row.grade = avg3 !== null ? gradeLabel(avg3) : '-';
      row.pass = isPass(avg3);
    }
    return row;
  });

  doc.cursor = y;
  doc.cursor = drawTableHeader(doc, mainColumns, doc.cursor);
  mainRows.forEach((row, index) => {
    if (doc.cursor + ROW_HEIGHT > doc.bottom) {
      doc.addPage();
      doc.cursor = drawRunHeader(doc, { brand, logo, sessionName, student, termName });
      doc.cursor = drawTableHeader(doc, mainColumns, doc.cursor);
    }
    drawTableRow(doc, mainColumns, row, doc.cursor, index);
    doc.cursor += ROW_HEIGHT;
  });

  // ── mid-term test breakdown (only when configured) ─────────
  const midtermParts = Array.isArray(grading.midtermParts) ? grading.midtermParts : [];
  const breakdownRows = midtermParts.length
    ? scores.filter(score => score.parts && Object.keys(score.parts).length)
    : [];
  if (breakdownRows.length) {
    ensureBlock(doc, 40 + breakdownRows.length * ROW_HEIGHT, {
      brand, logo, sessionName, student, termName
    });
    doc.text('MID-TERM BREAKDOWN', doc.margin, doc.cursor, {
      size: 8.5, bold: true, color: PDF_COLORS.academy
    });
    doc.cursor += 16;
    const partWidth = Math.min(
      CELL_WIDTH,
      Math.max(34, (doc.contentWidth - 130) / (midtermParts.length + 1))
    );
    const columns = [
      {
        key: 'subject',
        label: 'Subject',
        width: doc.contentWidth - partWidth * (midtermParts.length + 1),
        align: 'left'
      },
      ...midtermParts.map(part => ({ key: part.key, label: part.label, width: partWidth })),
      { key: 'total', label: 'Mid-term', width: partWidth }
    ];
    doc.cursor = drawTableHeader(doc, columns, doc.cursor);
    breakdownRows.forEach((score, index) => {
      if (doc.cursor + ROW_HEIGHT > doc.bottom) {
        doc.addPage();
        doc.cursor = drawRunHeader(doc, { brand, logo, sessionName, student, termName });
        doc.cursor = drawTableHeader(doc, columns, doc.cursor);
      }
      const row = { subject: score.name, total: text(score.midterm) };
      midtermParts.forEach(part => { row[part.key] = text(score.parts?.[part.key]); });
      drawTableRow(doc, columns, row, doc.cursor, index);
      doc.cursor += ROW_HEIGHT;
    });
  }

  // ── previous published terms (only when requested) ─────────
  previousTerms.forEach(prev => {
    doc.addPage();
    doc.cursor = drawRunHeader(doc, {
      brand, logo, sessionName, student, termName: prev.termName || `Term ${prev.term}`
    });
    doc.text(prev.termName || `Term ${prev.term}`, doc.margin, doc.cursor, {
      size: 12, bold: true, color: PDF_COLORS.academy
    });
    doc.text('Earlier published results', doc.contentRight, doc.cursor, {
      size: 8, color: PDF_COLORS.muted, align: 'right'
    });
    doc.cursor += 20;

    const columns = [
      { key: 'subject', label: 'Subject', width: doc.contentWidth - CELL_WIDTH * 4 - GRADE_WIDTH, align: 'left' },
      { key: 'midterm', label: grading.fields.midterm.label, width: CELL_WIDTH },
      { key: 'test', label: grading.fields.test.label, width: CELL_WIDTH },
      { key: 'exam', label: grading.fields.exam.label, width: CELL_WIDTH },
      { key: 'total', label: 'Total', width: CELL_WIDTH },
      { key: 'grade', label: 'Grade', width: GRADE_WIDTH }
    ];
    const rows = (prev.rows || []).map(score => ({
      subject: score.name,
      midterm: text(score.midterm),
      test: text(score.ca),
      exam: text(score.exam),
      total: text(score.score),
      grade: score.score !== null && score.score !== undefined ? gradeLabel(score.score) : '-',
      pass: isPass(score.score)
    }));

    doc.cursor = drawTableHeader(doc, columns, doc.cursor);
    rows.forEach((row, index) => {
      if (doc.cursor + ROW_HEIGHT > doc.bottom) {
        doc.addPage();
        doc.cursor = drawRunHeader(doc, {
          brand, logo, sessionName, student, termName: prev.termName || `Term ${prev.term}`
        });
        doc.cursor = drawTableHeader(doc, columns, doc.cursor);
      }
      drawTableRow(doc, columns, row, doc.cursor, index);
      doc.cursor += ROW_HEIGHT;
    });
  });

  // ── achievements ───────────────────────────────────────────
  if (achievements.length) {
    ensureBlock(doc, 40 + achievements.length * 24, { brand, logo, sessionName, student, termName });
    doc.text('ACHIEVEMENTS', doc.margin, doc.cursor, {
      size: 8.5, bold: true, color: PDF_COLORS.academy
    });
    doc.cursor += 16;
    const bullet = String.fromCharCode(149);
    achievements.forEach(item => {
      ensureBlock(doc, item.detail ? 24 : 14, { brand, logo, sessionName, student, termName });
      doc.text(`${bullet}  ${item.label}`, doc.margin + 2, doc.cursor, {
        size: 9, bold: true, color: PDF_COLORS.ink
      });
      if (item.detail) {
        doc.text(item.detail, doc.margin + 16, doc.cursor + 10, {
          size: 7.5, color: PDF_COLORS.muted
        });
      }
      doc.cursor += item.detail ? 24 : 14;
    });
  }

  // ── mentor + document note ─────────────────────────────────
  if (mentor?.name) {
    ensureBlock(doc, 24, { brand, logo, sessionName, student, termName });
    doc.line(doc.margin, doc.cursor, doc.contentRight, doc.cursor, { color: PDF_COLORS.line });
    doc.cursor += 8;
    doc.text('Mentor', doc.margin, doc.cursor, { size: 8, bold: true, color: PDF_COLORS.muted });
    doc.text(
      [mentor.name, mentor.subject, mentor.phone].filter(Boolean).join('  ·  '),
      doc.margin + 46,
      doc.cursor,
      { size: 8.5, color: PDF_COLORS.ink }
    );
    doc.cursor += 18;
  }

  ensureBlock(doc, 20, { brand, logo, sessionName, student, termName });
  doc.text(
    isDemo
      ? 'Demo document — not an official school record.'
      : `${brand.name || 'School'} · ${brand.tagline || 'Official student report'}`,
    doc.margin,
    doc.cursor,
    { size: 7.5, color: PDF_COLORS.faint }
  );

  const filename = safePdfName(
    `${brand.name || 'School'} - ${student.name || 'Student'} - ${termName || `Term ${term}`} report`
  );
  doc.save(filename);
  return filename;
}

function drawFirstHeader(doc, { brand, logo, sessionName, termName, student, avg, status, attendance, grading }) {
  let y = doc.margin;

  let left = doc.margin;
  if (logo) {
    const height = 44;
    const width = Math.min(120, height * (logo.width / logo.height));
    doc.image(logo, left, y, width, height);
    left += width + 12;
  } else {
    doc.rect(left, y, 40, 40, { fill: PDF_COLORS.academy });
    doc.text(brand.initials || 'H', left + 20, y + 11, {
      size: 16, bold: true, color: PDF_COLORS.white, align: 'center'
    });
    left += 52;
  }

  doc.text(brand.name || 'School', left, y + 1, {
    size: 17, bold: true, color: PDF_COLORS.academy
  });
  doc.text(brand.tagline || '', left, y + 23, {
    size: 8.5, color: PDF_COLORS.muted
  });

  doc.text('TERM REPORT', doc.contentRight, y + 1, {
    size: 12, bold: true, color: PDF_COLORS.ink, align: 'right'
  });
  doc.text(sessionName || '', doc.contentRight, y + 21, {
    size: 8.5, color: PDF_COLORS.muted, align: 'right'
  });
  doc.text(termName || '', doc.contentRight, y + 34, {
    size: 8.5, color: PDF_COLORS.muted, align: 'right'
  });

  y += 54;
  doc.line(doc.margin, y, doc.contentRight, y, { color: PDF_COLORS.academy, width: 1.2 });
  y += 14;

  // Student summary card
  const boxHeight = 72;
  doc.rect(doc.margin, y, doc.contentWidth, boxHeight, { fill: PDF_COLORS.soft });
  doc.text(student.name || 'Student', doc.margin + 14, y + 10, {
    size: 14, bold: true, color: PDF_COLORS.ink
  });
  doc.text(
    [student.className, student.admissionNo ? `Admission ${student.admissionNo}` : '']
      .filter(Boolean).join('  ·  '),
    doc.margin + 14,
    y + 30,
    { size: 9, color: PDF_COLORS.muted }
  );
  doc.text(`Attendance ${attendance ?? '-'}`, doc.margin + 14, y + 49, {
    size: 8.5, color: PDF_COLORS.muted
  });

  doc.text(`${avg ?? '-'}%`, doc.contentRight - 16, y + 9, {
    size: 21, bold: true, color: PDF_COLORS.academy, align: 'right'
  });
  doc.text('Overall score', doc.contentRight - 16, y + 36, {
    size: 7.5, color: PDF_COLORS.muted, align: 'right'
  });
  if (status) {
    doc.text(status, doc.contentRight - 16, y + 50, {
      size: 8.5, bold: true, color: statusTone(status), align: 'right'
    });
  }

  y += boxHeight + 10;
  doc.text(`Score = ${grading.formula}  ·  Attendance ${attendance ?? '-'}`, doc.margin, y, {
    size: 7.5, color: PDF_COLORS.faint
  });
  return y + 20;
}

function drawRunHeader(doc, { brand, logo, sessionName, student, termName }) {
  let y = doc.margin;
  let left = doc.margin;
  if (logo) {
    const height = 22;
    const width = Math.min(60, height * (logo.width / logo.height));
    doc.image(logo, left, y, width, height);
    left += width + 8;
  }
  doc.text(brand.name || 'School', left, y - 1, {
    size: 10.5, bold: true, color: PDF_COLORS.academy
  });
  doc.text(`${student.name || 'Student'}  ·  ${termName || ''} report`, left, y + 13, {
    size: 7.5, color: PDF_COLORS.muted
  });
  doc.text(sessionName || '', doc.contentRight, y - 1, {
    size: 7.5, color: PDF_COLORS.muted, align: 'right'
  });
  y += 28;
  doc.line(doc.margin, y, doc.contentRight, y, { color: PDF_COLORS.academy, width: 0.8 });
  return y + 10;
}

function drawTableHeader(doc, columns, topY) {
  doc.rect(doc.margin, topY, doc.contentWidth, HEADER_HEIGHT, { fill: '#eaf0ed' });
  let x = doc.margin;
  columns.forEach(column => {
    const leftAligned = column.align === 'left';
    doc.text(
      column.label,
      leftAligned ? x + 6 : x + column.width - 6,
      topY + 6,
      {
        size: 7,
        bold: true,
        color: '#566461',
        align: leftAligned ? 'left' : 'right',
        maxWidth: column.width - 10
      }
    );
    x += column.width;
  });
  doc.line(doc.margin, topY + HEADER_HEIGHT, doc.contentRight, topY + HEADER_HEIGHT, {
    color: PDF_COLORS.line, width: 0.6
  });
  return topY + HEADER_HEIGHT;
}

function drawTableRow(doc, columns, row, topY, index) {
  if (index % 2 === 1) {
    doc.rect(doc.margin, topY, doc.contentWidth, ROW_HEIGHT, { fill: '#fbfcfb' });
  }
  let x = doc.margin;
  columns.forEach(column => {
    const leftAligned = column.align === 'left';
    const value = row[column.key];
    const color = column.key === 'total' && row.pass === false
      ? PDF_COLORS.coral
      : PDF_COLORS.ink;
    doc.text(
      value,
      leftAligned ? x + 6 : x + column.width - 6,
      topY + 5,
      {
        size: column.key === 'subject' ? 8.5 : 8,
        bold: column.key === 'total',
        color,
        align: leftAligned ? 'left' : 'right',
        maxWidth: column.width - 10
      }
    );
    x += column.width;
  });
  doc.line(doc.margin, topY + ROW_HEIGHT, doc.contentRight, topY + ROW_HEIGHT, {
    color: '#eef2f0', width: 0.5
  });
}

function ensureBlock(doc, height, context) {
  if (doc.cursor + height <= doc.bottom) return;
  doc.addPage();
  doc.cursor = drawRunHeader(doc, context);
}

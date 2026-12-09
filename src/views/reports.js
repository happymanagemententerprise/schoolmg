// ============================================================
//  Happy Man Academy — Shared student report drawer
// ============================================================

import { Data } from '../data/index.js';
import { mount } from '../react/mount.js';
import { documentBrand } from '../auth.js';
import { printReportPdf } from '../utils.js';
import StudentReportDrawer from '../react/components/StudentReportDrawer.jsx';

export function openStudentReport(studentId, termOverride = null, options = {}) {
  const s = Data.student(studentId);
  if (!s) return;
  // React component handles the drawer open + all rendering.
  // The 'term' prop name matches the component's prop signature.
  mount('react-report-drawer', StudentReportDrawer, {
    studentId,
    term: termOverride ?? null,
    // A fresh token per open resets the drawer's term/session/previous-results
    // state. Without it, re-opening the same child would keep the last choice.
    openToken: Date.now()
  });
  // mount() updates an existing root in place, so closing and reopening the same
  // student would not retrigger the drawer's prop-driven open effect. Open the
  // shell here as well; the component still opens itself on first mount.
  const drawer = document.getElementById('report-drawer');
  if (drawer) {
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
  }

  // Some entry points ("Download report") want the PDF dialog immediately.
  // Wait for React to commit the drawer before printing. Only a published term
  // has a downloadable report — printing a locked or mid-term sheet would
  // produce a page the drawer itself refuses to export.
  const term = termOverride ?? Data.session().currentTerm;
  if (options.autoPrint && Data.published(term)) {
    const hint = `${documentBrand().name} · ${s.name} report`;
    setTimeout(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => printReportPdf(hint)));
    }, 150);
  }
}

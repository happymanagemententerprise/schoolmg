// ============================================================
//  Happy Man Academy — Shared student report drawer
// ============================================================

import { Data } from '../data/index.js';
import { mount } from '../react/mount.js';
import StudentReportDrawer from '../react/components/StudentReportDrawer.jsx';
import { toast } from '../utils.js';

export async function openStudentReport(studentId, termOverride = null, options = {}) {
  const s = Data.student(studentId);
  if (!s) return;
  if (!Data.hasReportData()) {
    try {
      await Data.ensureReportData();
    } catch (error) {
      toast(error.message || 'Could not load the student report.', 'error');
      return;
    }
  }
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

  // Some entry points ("Download report") want the file immediately. Wait for
  // React to commit the drawer, then trigger its real-PDF button. Only a
  // published term has a downloadable report — a locked or mid-term sheet
  // stays on screen but is not exported.
  const term = termOverride ?? Data.session().currentTerm;
  if (options.autoPrint && Data.published(term)) {
    setTimeout(() => {
      const button = document.getElementById('report-download-btn');
      if (button) button.click();
    }, 200);
  }
}

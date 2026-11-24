// ============================================================
//  Happy Man Academy — Modal helpers
//
//  Extracted from router.js so that shared.js can import
//  openModal/closeModal without creating a static circular
//  dependency through router.js → views/admin.js → shared.js.
//
//  Import chain after extraction:
//    shared.js  → modals.js   (no cycle)
//    router.js  → modals.js   (no cycle; re-exports for compat)
//    admin.js   → modals.js   (no cycle)
//    student.js → modals.js   (no cycle)
//    teacher.js → modals.js   (no cycle)
// ============================================================

import { $ } from './utils.js';
import { initPasswordVisibility } from './passwordVisibility.js';

export function openModal(id) {
  const m = document.getElementById(id);
  const modalStore = window.Alpine?.store?.('modals');
  if (modalStore) modalStore[id] = true;
  if (m) {
    m.hidden = false;
    m.classList.add('modal-open');
    m.setAttribute('aria-hidden', 'false');
    initPasswordVisibility(m);
  }
}

export function closeModal(id) {
  const m = document.getElementById(id);
  const modalStore = window.Alpine?.store?.('modals');
  if (modalStore) modalStore[id] = false;
  if (m) {
    m.hidden = true;
    m.classList.remove('modal-open');
    m.setAttribute('aria-hidden', 'true');
  }
}

// Modals must be closed before any view code runs. The HTML `hidden`
// attribute is kept as a first line of defence, but older cached HTML can
// lack it, so enforce the same state from JavaScript on every page load.
export function initModals() {
  const modalStore = window.Alpine?.store?.('modals');
  document.querySelectorAll('.modal-overlay').forEach(m => {
    if (modalStore && m.id) modalStore[m.id] = false;
    m.hidden = true;
    m.classList.remove('modal-open');
    m.setAttribute('aria-hidden', 'true');
  });
}

// ============================================================
//  Happy Man Academy — Admin fee setup & ledger
//
//  Create and manage fee structure line items (tuition, ICT, boarding, etc.),
//  bulk-bill entire classes for a term, record manual receipts against
//  student_fees, and print receipts / fee statements.
//  Requires: fee_structures + student_fees + payment_transactions and
//  record_manual_fee_payment() (20261026000000 / 20261027000000 /
//  20261227120000).
// ============================================================

import { Data } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import { $, $all, esc, toast, printReportPdf, downloadCsv, downloadXlsxMulti } from '../utils.js';
import { openModal } from '../modals.js';
import { canManageFees, canViewFees } from '../auth.js';

const fmt = n => '₦' + Number(n || 0).toLocaleString('en-NG');
const dateFmt = value => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value).slice(0, 10) : d.toLocaleDateString('en-NG');
};
const methodLabel = m => ({ cash: 'Cash', bank_transfer: 'Bank transfer', pos: 'POS',
  paystack: 'Paystack', flutterwave: 'Flutterwave', interswitch: 'Interswitch' }[m] || m || '—');
const badge = (s, cls) => `<span class="status ${cls}">${esc(s || '—')}</span>`;

let _feeStructures = [];
let _feeTab = 'setup';
let _ledger = { fees: [], payments: [], feeStructures: [] };
let _filtersReady = false;
let _receiptStudentId = null;
let _statementStudentId = null;
let _receiptTitle = 'Payment receipt';
let _savingPayment = false;

export async function renderAdminFeeSetup() {
  const user = getCurrentUser();
  if (!canViewFees(user)) return;
  const canManage = canManageFees(user);
  const form = document.querySelector('.fee-item-form');
  const feedback = $('fs-feedback');
  const billing = document.querySelector('.fee-billing-panel');
  if (form) form.hidden = !canManage;
  if (feedback) feedback.hidden = true;
  if (billing) billing.hidden = !canManage;
  if (canManage) wireNewFeeForm();
  wireFeeTabs();
  await loadFeeStructures();
  if (canManage) wireBillForm();
  if (_feeTab === 'ledger') await loadLedger();
}

// ── Tabs ────────────────────────────────────────────────────
function wireFeeTabs() {
  $all('[data-fee-tab]').forEach(btn => {
    btn.onclick = () => switchFeeTab(btn.dataset.feeTab);
  });
  switchFeeTab(_feeTab);
}

function switchFeeTab(tab) {
  _feeTab = tab === 'ledger' ? 'ledger' : 'setup';
  $all('[data-fee-tab]').forEach(btn => {
    btn.setAttribute('aria-selected', String(btn.dataset.feeTab === _feeTab));
  });
  const setupPanel = $('admin-fees-setup');
  const ledgerPanel = $('admin-fees-ledger');
  if (setupPanel) setupPanel.hidden = _feeTab !== 'setup';
  if (ledgerPanel) ledgerPanel.hidden = _feeTab !== 'ledger';
  if (_feeTab === 'ledger') {
    wireLedgerFilters();
    wirePaymentForm();
    if (!_filtersReady || !_ledger.fees.length) loadLedger();
  }
}

// ── Fee structure list ──────────────────────────────────────
async function loadFeeStructures() {
  const tbody = $('fs-list');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" class="muted-cell">Loading…</td></tr>';
  let rows = [];
  try { rows = await Data.fetchFeeStructures(); }
  catch (e) {
    _feeStructures = [];
    updateFeeStats();
    tbody.innerHTML = `<tr><td colspan="6" class="muted-cell">${esc(e.message)}</td></tr>`;
    return;
  }
  _feeStructures = rows;
  updateFeeStats();
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6"><div class="fee-empty-state"><span class="fee-empty-icon">₦</span><strong>No fee items yet</strong><span>Add your first item above, then bill it to a class.</span></div></td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(f => `<tr>
    <td><div class="fee-name-cell"><strong>${esc(f.label)}</strong><small>${f.is_active ? 'Available to bill' : 'Inactive'}</small></div></td>
    <td>${esc(f.level || '—')}</td>
    <td>${esc(f.class_id ? (Data.cls(String(f.class_id))?.name || f.class_id) : 'All classes')}</td>
    <td>${fmt(f.amount)}</td>
    <td>${f.is_termly ? 'Per term' : 'One-off'}</td>
    <td>
      ${canManageFees(getCurrentUser()) ? `<button class="text-button fs-del" data-id="${esc(f.id)}" aria-label="Delete ${esc(f.label)}">Delete</button>` : ''}
    </td>
  </tr>`).join('');

  $all('.fs-del').forEach(b => b.onclick = async () => {
    if (!confirm('Delete this fee item? Existing student_fees rows are kept.')) return;
    try {
      await Data.deleteFeeStructure(b.dataset.id);
      toast('Fee item deleted.', 'success');
      await loadFeeStructures();
      refreshBillFeeList();
    } catch (e) { toast(e.message || 'Could not delete.', 'error'); }
  });
}

function updateFeeStats() {
  const active = _feeStructures.filter(item => item.is_active).length;
  const count = $('fs-stat-count');
  const activeCount = $('fs-stat-active');
  const classCount = $('fs-stat-classes');
  if (count) count.textContent = _feeStructures.length.toLocaleString();
  if (activeCount) activeCount.textContent = active.toLocaleString();
  if (classCount) classCount.textContent = Data.classes().length.toLocaleString();
}

// ── Add new fee structure ───────────────────────────────────
function wireNewFeeForm() {
  // Populate class selector
  const classSel = $('fs-class');
  classSel.innerHTML = '<option value="">All classes</option>' +
    Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');

  $('fs-add-btn').onclick = async () => {
    const label    = $('fs-label').value.trim();
    const level    = $('fs-level').value || null;
    const classId  = $('fs-class').value || null;
    const amount   = Number($('fs-amount').value);
    const isTermly = $('fs-termly').checked;
    const fb       = $('fs-feedback');
    fb.hidden = true;

    if (!label)          { fb.textContent = 'Add a clear fee name, such as Tuition or ICT.'; fb.hidden = false; return; }
    if (!Number.isFinite(amount) || amount <= 0) { fb.textContent = 'Enter an amount greater than ₦0.'; fb.hidden = false; return; }

    const addButton = $('fs-add-btn');
    addButton.disabled = true;
    try {
      await Data.saveFeeStructure({ label, level, classId, amount, isTermly });
      toast('Fee item saved.', 'success');
      $('fs-label').value = ''; $('fs-amount').value = '';
      $('fs-class').value = ''; $('fs-level').value = '';
      $('fs-termly').checked = true;
      fb.hidden = true;
      await loadFeeStructures();
      await refreshBillFeeList();
    } catch (e) {
      fb.textContent = e.message || 'Could not save.'; fb.hidden = false;
    } finally { addButton.disabled = false; }
  };
}

// ── Bulk-bill a class for a term ────────────────────────────
function wireBillForm() {
  const classSel = $('bill-class');
  const termSel  = $('bill-term');
  classSel.innerHTML = '<option value="">— Select class —</option>' +
    Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');

  const sess = Data.session();
  const terms = sess?.terms || [];
  termSel.innerHTML = terms.length ? terms.map(t =>
    `<option value="${t._id}" ${t.term === sess.currentTerm ? 'selected' : ''}>${esc(t.name)}</option>`
  ).join('') : '<option value="">No terms set up</option>';

  $('bill-run-btn').onclick = async () => {
    const classId = $('bill-class').value;
    const termId  = $('bill-term').value;
    const checked = [...$all('.bill-fee-check:checked')].map(cb => cb.value);
    const fb      = $('bill-feedback');
    fb.hidden = true;

    if (!classId)       { fb.textContent = 'Choose a class before billing.'; fb.hidden = false; return; }
    if (!termId)        { fb.textContent = 'Choose a term before billing.'; fb.hidden = false; return; }
    if (!checked.length){ fb.textContent = 'Select at least one fee item to bill.'; fb.hidden = false; return; }

    $('bill-run-btn').disabled = true;
    try {
      const count = await Data.billClassFees(classId, termId || null, checked);
      toast(`Billed ${count} student-fee rows.`, 'success');
      fb.textContent = `${count.toLocaleString()} fee records added for ${Data.cls(String(classId))?.name || 'the selected class'}. Existing records were left unchanged.`;
      fb.className = 'form-feedback success mt8';
      fb.hidden = false;
      _ledger = { fees: [], payments: [], feeStructures: [] };
    } catch (e) {
      fb.textContent = e.message || 'Could not bill.'; fb.hidden = false;
    } finally { $('bill-run-btn').disabled = false; }
    syncBillSummary();
  };

  classSel.onchange = () => { $('bill-feedback').hidden = true; syncBillSummary(); };
  termSel.onchange = () => { $('bill-feedback').hidden = true; syncBillSummary(); };
  refreshBillFeeList();
}

async function refreshBillFeeList() {
  const wrap = $('bill-fees-wrap');
  if (!wrap) return;
  if (!_feeStructures.length) {
    wrap.innerHTML = '<div class="fee-inline-empty">Add fee items first. They will appear here for class billing.</div>';
    syncBillSummary();
    return;
  }
  wrap.innerHTML = _feeStructures.filter(f => f.is_active).map(f =>
    `<label class="bill-fee-option"><input type="checkbox" class="bill-fee-check" value="${esc(f.id)}" data-amount="${Number(f.amount) || 0}" checked>
       <span class="bill-fee-copy"><strong>${esc(f.label)}</strong><small>${esc(f.level || 'All levels')} · ${esc(f.class_id ? (Data.cls(String(f.class_id))?.name || 'Selected class') : 'All classes')} · ${f.is_termly ? 'Per term' : 'One-off'}</small></span>
       <strong class="bill-fee-amount">${fmt(f.amount)}</strong></label>`
  ).join('') || '<div class="fee-inline-empty">No active fee items. Activate or add an item before billing.</div>';
  $all('.bill-fee-check').forEach(input => input.addEventListener('change', syncBillSummary));
  syncBillSummary();
}

function syncBillSummary() {
  const selected = [...$all('.bill-fee-check:checked')];
  const total = selected.reduce((sum, input) => sum + (Number(input.dataset.amount) || 0), 0);
  const selectedCount = $('bill-selected-count');
  const selectedTotal = $('bill-selected-total');
  const estimate = $('bill-estimate');
  const runButton = $('bill-run-btn');
  const classId = $('bill-class')?.value;
  const studentCount = classId ? Data.studentsByClass(String(classId)).length : 0;
  if (selectedCount) selectedCount.textContent = selected.length.toLocaleString();
  if (selectedTotal) selectedTotal.textContent = fmt(total);
  if (estimate) estimate.textContent = classId
    ? `${studentCount.toLocaleString()} students · ${fmt(total)} per student`
    : 'Choose a class to preview the bill.';
  if (runButton) runButton.disabled = !classId || !$('bill-term')?.value || !selected.length;
}

// ── Ledger ──────────────────────────────────────────────────
const termName = termId => {
  const term = (Data.session()?.terms || []).find(t => String(t._id) === String(termId));
  return term?.name || (termId ? `Term ${termId}` : '—');
};

function wireLedgerFilters() {
  if (_filtersReady) return;
  const classSel = $('fl-class');
  if (classSel) classSel.innerHTML = '<option value="">All classes</option>' +
    Data.classes().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const termSel = $('fl-term');
  if (termSel) termSel.innerHTML = '<option value="">All terms</option>' +
    (Data.session()?.terms || []).map(t => `<option value="${esc(t._id)}">${esc(t.name)}</option>`).join('');
  ['fl-class', 'fl-term', 'fl-status'].forEach(id => {
    $(id)?.addEventListener('change', renderLedger);
  });
  $('fl-search')?.addEventListener('input', renderLedger);
  $('fl-refresh-btn')?.addEventListener('click', () => loadLedger());
  _filtersReady = true;
}

function wirePaymentForm() {
  const save = $('fl-pay-save');
  if (!save || save.dataset.wired) return;
  save.dataset.wired = '1';
  $('fl-pay-student').onchange = () => syncPayFeeOptions();
  $('fl-pay-fee').onchange = () => {
    const selected = _ledger.fees.find(f => String(f.id) === $('fl-pay-fee').value);
    if (selected && selected.outstanding > 0) $('fl-pay-amount').value = selected.outstanding.toFixed(2);
  };
  save.onclick = savePayment;

  $('receipt-print-btn').onclick = () => {
    printReportPdf(_receiptTitle, 'printing-receipt');
  };
  $('receipt-statement-btn').onclick = () => {
    if (_receiptStudentId) openStatement(_receiptStudentId);
  };
  $('receipt-export-csv').onclick = () => {
    if (!_statementStudentId) return;
    const data = statementData(_statementStudentId);
    downloadCsv(data.filename + '.csv', data.csvRows);
    toast('Statement exported as CSV.', 'success');
  };
  $('receipt-export-xlsx').onclick = () => {
    if (!_statementStudentId) return;
    const data = statementData(_statementStudentId);
    downloadXlsxMulti(data.filename + '.xlsx', data.sheets);
    toast('Statement exported as XLSX.', 'success');
  };
  $('fl-payments').addEventListener('click', event => {
    const btn = event.target.closest('.fl-void-btn');
    if (!btn) return;
    const p = _ledger.payments.find(item => String(item.id) === btn.dataset.payment);
    if (p) voidReceipt(p);
  });
}

async function loadLedger() {
  const rows = $('fl-rows');
  if (rows) rows.innerHTML = '<tr><td colspan="9" class="muted-cell">Loading fee ledger…</td></tr>';
  try {
    _ledger = await Data.feeLedger();
    renderLedger();
    if (canManageFees(getCurrentUser())) syncPayFeeOptions();
  } catch (e) {
    if (rows) rows.innerHTML = `<tr><td colspan="9" class="muted-cell">${esc(e.message)}</td></tr>`;
    const pay = $('fl-payments');
    if (pay) pay.innerHTML = '<tr><td colspan="7" class="muted-cell">—</td></tr>';
  }
}

function studentOf(studentId) {
  return Data.student(String(studentId)) || null;
}

function matchesFilters(student, termId, status, outstanding) {
  const classId = $('fl-class')?.value;
  const fTerm = $('fl-term')?.value;
  const fStatus = $('fl-status')?.value;
  const q = ($('fl-search')?.value || '').trim().toLowerCase();
  if (classId && String(student?.classId || '') !== String(classId)) return false;
  if (fTerm && String(termId || '') !== String(fTerm)) return false;
  if (fStatus === 'outstanding' && outstanding <= 0) return false;
  if (fStatus && fStatus !== 'outstanding' && status !== fStatus) return false;
  if (q) {
    const hay = `${student?.name || ''} ${student?.admissionNo || ''}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function renderLedger() {
  const { fees, payments } = _ledger;
  const canManage = canManageFees(getCurrentUser());
  const billed = fees.reduce((sum, f) => sum + f.amountDue, 0);
  const collected = payments.filter(p => p.status === 'successful').reduce((sum, p) => sum + p.amount, 0);
  const outstanding = fees.reduce((sum, f) => sum + f.outstanding, 0);
  const debtors = new Set(fees.filter(f => f.outstanding > 0).map(f => f.studentId));
  $('fl-stat-billed').textContent = fmt(billed);
  $('fl-stat-collected').textContent = fmt(collected);
  $('fl-stat-outstanding').textContent = fmt(outstanding);
  $('fl-stat-debtors').textContent = debtors.size.toLocaleString();

  const visibleFees = fees.filter(f => matchesFilters(studentOf(f.studentId), f.termId, f.status, f.outstanding));
  const rows = $('fl-rows');
  if (rows) {
    rows.innerHTML = visibleFees.length ? visibleFees.map(f => {
      const student = studentOf(f.studentId);
      const cls = Data.cls(student?.classId)?.name || '—';
      const status = f.status === 'part_paid' ? badge('Part paid', 'warn')
        : f.status === 'paid' ? badge('Paid', 'ok')
        : f.status === 'overpaid' ? badge('Overpaid', 'ok') : badge('Unpaid', 'review');
      return `<tr>
        <td><strong>${esc(student?.name || `Student #${f.studentId}`)}</strong><br><small class="muted-cell">${esc(student?.admissionNo || '—')}</small></td>
        <td>${esc(cls)}</td>
        <td>${esc(f.label)}</td>
        <td>${esc(termName(f.termId))}</td>
        <td>${fmt(f.amountDue)}</td>
        <td>${fmt(f.amountPaid)}</td>
        <td><strong>${fmt(f.outstanding)}</strong></td>
        <td>${status}</td>
        <td>${canManage && f.outstanding > 0
          ? `<button type="button" class="text-button fl-quick-pay" data-student="${esc(f.studentId)}" data-fee="${esc(f.id)}">Record payment</button>`
          : '<span class="muted-cell">—</span>'}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="9" class="muted-cell">No fee records match these filters.</td></tr>';
    $all('.fl-quick-pay').forEach(btn => btn.onclick = () => {
      $('fl-pay-student').value = btn.dataset.student;
      syncPayFeeOptions();
      $('fl-pay-fee').value = btn.dataset.fee;
      const fee = _ledger.fees.find(f => String(f.id) === btn.dataset.fee);
      if (fee) $('fl-pay-amount').value = fee.outstanding.toFixed(2);
      $('fl-pay-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      $('fl-pay-amount')?.focus();
    });
  }
  const count = $('fl-count');
  if (count) count.textContent = `Showing ${visibleFees.length.toLocaleString()} of ${fees.length.toLocaleString()} fee records.`;

  const visiblePayments = payments.filter(p => matchesFilters(studentOf(p.studentId), null, '', 0)).slice(0, 150);
  const payBody = $('fl-payments');
  if (payBody) {
    payBody.innerHTML = visiblePayments.length ? visiblePayments.map(p => {
      const student = studentOf(p.studentId);
      const fee = _ledger.fees.find(f => String(f.id) === String(p.appliedFeeId || p.feeId));
      const status = p.voidedAt ? badge('Voided', 'review')
        : p.status === 'successful' ? badge('Successful', 'ok')
        : p.status === 'failed' ? badge('Failed', 'review') : badge('Pending', 'warn');
      const canVoid = canManage && p.status === 'successful' && p.source === 'manual_ledger';
      return `<tr>
        <td><strong>${esc(p.reference)}</strong>${fee ? `<br><small class="muted-cell">${esc(fee.label)}</small>` : ''}</td>
        <td>${esc(dateFmt(p.createdAt))}</td>
        <td>${esc(student?.name || '—')}<br><small class="muted-cell">${esc(Data.cls(student?.classId)?.name || '')}</small></td>
        <td>${esc(methodLabel(p.gateway))}</td>
        <td>${fmt(p.amount)}${p.voidedAt ? `<br><small class="muted-cell">Reversed</small>` : ''}</td>
        <td>${status}</td>
        <td><div class="fl-actions">
          <button type="button" class="text-button fl-receipt-btn" data-payment="${esc(p.id)}">Receipt</button>
          ${p.studentId ? `<button type="button" class="text-button fl-statement-btn" data-student="${esc(p.studentId)}">Statement</button>` : ''}
          ${canVoid ? `<button type="button" class="text-button danger fl-void-btn" data-payment="${esc(p.id)}">Void</button>` : ''}
        </div></td>
      </tr>`;
    }).join('') : '<tr><td colspan="7" class="muted-cell">No payments match these filters.</td></tr>';
    $all('.fl-receipt-btn').forEach(btn => btn.onclick = () => {
      const p = _ledger.payments.find(item => String(item.id) === btn.dataset.payment);
      if (p) openReceipt(p);
    });
    $all('.fl-statement-btn').forEach(btn => btn.onclick = () => openStatement(btn.dataset.student));
  }
}

// ── Record a payment ────────────────────────────────────────
function nextReceiptNo() {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const school = String(Data.activeSchool()?.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase();
  const used = new Set(_ledger.payments.map(p => String(p.reference || '').toUpperCase()));
  for (let attempt = 0; attempt < 8; attempt++) {
    let rand = '';
    if (globalThis.crypto?.getRandomValues) {
      const bytes = new Uint8Array(2);
      globalThis.crypto.getRandomValues(bytes);
      rand = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    } else {
      rand = Math.floor(Math.random() * 65536).toString(16).padStart(4, '0').toUpperCase();
    }
    const ref = `RCP-${day}${school ? '-' + school : ''}-${rand}`;
    if (!used.has(ref)) return ref;
  }
  return `RCP-${day}-${Date.now().toString(36).toUpperCase()}`;
}

function syncPayFeeOptions() {
  const studentSel = $('fl-pay-student');
  const feeSel = $('fl-pay-fee');
  if (!studentSel || !feeSel) return;
  const current = studentSel.value;
  const students = Data.students().slice().sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  studentSel.innerHTML = '<option value="">— Select student —</option>' +
    students.map(s => `<option value="${esc(s.id)}">${esc(s.name)} · ${esc(Data.cls(s.classId)?.name || '')}${s.admissionNo ? ` · ${esc(s.admissionNo)}` : ''}</option>`).join('');
  if (current && students.some(s => String(s.id) === String(current))) studentSel.value = current;

  const sid = studentSel.value;
  const studentFees = sid ? _ledger.fees.filter(f => String(f.studentId) === String(sid) && f.outstanding > 0) : [];
  feeSel.innerHTML = '<option value="">Apply to oldest outstanding fee</option>' +
    studentFees.map(f => `<option value="${esc(f.id)}">${esc(termName(f.termId))} · ${esc(f.label)} · Bal ${fmt(f.outstanding)}</option>`).join('');
  if (!studentFees.length) {
    $('fl-pay-amount').value = '';
    return;
  }
  const fee = studentFees[0];
  feeSel.value = fee.id;
  $('fl-pay-amount').value = fee.outstanding.toFixed(2);
  if (!$('fl-pay-reference').value.trim()) $('fl-pay-reference').value = nextReceiptNo();
  if (!$('fl-pay-date').value) $('fl-pay-date').value = new Date().toISOString().slice(0, 10);
}

async function savePayment() {
  if (_savingPayment) return;
  const fb = $('fl-pay-feedback');
  fb.hidden = true;
  const studentId = $('fl-pay-student').value;
  const feeId = $('fl-pay-fee').value || null;
  const amount = Number($('fl-pay-amount').value);
  const gateway = $('fl-pay-method').value;
  const reference = $('fl-pay-reference').value.trim() || nextReceiptNo();
  const date = $('fl-pay-date').value;
  const note = $('fl-pay-note').value.trim();
  if (!studentId) { fb.textContent = 'Choose a student.'; fb.hidden = false; return; }
  if (!Number.isFinite(amount) || amount <= 0) { fb.textContent = 'Enter an amount greater than ₦0.'; fb.hidden = false; return; }
  if (_ledger.payments.some(p => String(p.reference || '').toLowerCase() === reference.toLowerCase())) {
    fb.textContent = 'That receipt number already exists. Use a unique number or leave it blank to auto-generate one.';
    fb.className = 'form-feedback error mt8';
    fb.hidden = false;
    return;
  }

  _savingPayment = true;
  const form = $('fl-pay-form');
  const save = $('fl-pay-save');
  const controls = [...form.querySelectorAll('input, select, button')];
  save.disabled = true;
  save.textContent = 'Saving receipt…';
  controls.forEach(control => { if (control !== save) control.disabled = true; });
  try {
    const payment = await Data.recordManualFeePayment({
      studentId, amount, gateway, reference, feeId,
      paidAt: date ? new Date(`${date}T12:00:00`).toISOString() : null,
      note
    });
    toast('Payment recorded. Receipt ready.', 'success');
    $('fl-pay-amount').value = '';
    $('fl-pay-note').value = '';
    $('fl-pay-reference').value = '';
    await loadLedger();
    const saved = _ledger.payments.find(p => String(p.id) === String(payment?.id) || p.reference === payment?.reference);
    if (saved) openReceipt(saved);
    syncPayFeeOptions();
  } catch (e) {
    fb.textContent = e.message || 'Could not record payment.';
    fb.className = 'form-feedback error mt8';
    fb.hidden = false;
  } finally {
    _savingPayment = false;
    controls.forEach(control => { control.disabled = false; });
    save.textContent = 'Save payment & issue receipt';
  }
}

async function voidReceipt(payment) {
  if (!confirm(`Void receipt ${payment.reference} (${fmt(payment.amount)})? The amount will be deducted from the student fee balance and the reversal will be recorded in the audit log.`)) return;
  try {
    await Data.voidManualFeePayment({ paymentId: payment.id, reason: 'Voided from fee ledger' });
    toast(`Receipt ${payment.reference} voided.`, 'success');
    await loadLedger();
  } catch (e) {
    toast(e.message || 'Could not void this receipt.', 'error');
  }
}

// ── Printable receipt & statement ───────────────────────────
function letterhead() {
  const school = Data.activeSchool();
  return `<div class="receipt-letterhead">
    <div><h3>${esc(school?.name || 'Happy Campus')}</h3><p>Office of the Bursar · School fee ledger</p></div>
    <p>Official document</p>
  </div>`;
}

function openReceipt(payment) {
  const student = studentOf(payment.studentId);
  const fee = _ledger.fees.find(f => String(f.id) === String(payment.appliedFeeId || payment.feeId));
  const paid = _ledger.payments.filter(p => p.status === 'successful' && String(p.studentId) === String(payment.studentId));
  const balance = _ledger.fees
    .filter(f => String(f.studentId) === String(payment.studentId))
    .reduce((sum, f) => sum + f.outstanding, 0);
  const receiver = Data.users().find(u => String(u.id) === String(payment.receivedBy));
  _receiptStudentId = payment.studentId ? String(payment.studentId) : null;
  _statementStudentId = null;
  _receiptTitle = `${Data.activeSchool()?.name || 'School'} - Receipt ${payment.reference}`;

  $('receipt-modal-title').textContent = 'Payment receipt';
  $('receipt-print-area').innerHTML = `<div class="receipt-sheet">
    ${letterhead()}
    <h4 class="receipt-title">Payment receipt${payment.voidedAt ? ' · VOIDED' : ''}</h4>
    ${payment.voidedAt ? `<p class="receipt-void-note">This receipt was voided on ${esc(dateFmt(payment.voidedAt))} and is not a valid proof of payment.${payment.voidReason ? ` Reason: ${esc(payment.voidReason)}` : ''}</p>` : ''}
    <div class="receipt-meta">
      <div><span>Receipt no.</span><strong>${esc(payment.reference)}</strong></div>
      <div><span>Date</span><strong>${esc(dateFmt(payment.createdAt))}</strong></div>
      <div><span>Student</span><strong>${esc(student?.name || '—')}</strong></div>
      <div><span>Class</span><strong>${esc(Data.cls(student?.classId)?.name || '—')}</strong></div>
      <div><span>Admission no.</span><strong>${esc(student?.admissionNo || '—')}</strong></div>
      <div><span>Method</span><strong>${esc(methodLabel(payment.gateway))}</strong></div>
    </div>
    <table class="receipt-table">
      <thead><tr><th>Description</th><th>Term</th><th>Amount received</th></tr></thead>
      <tbody><tr>
        <td>${esc(fee?.label || 'School fees (applied to oldest outstanding fee)')}</td>
        <td>${esc(fee ? termName(fee.termId) : '—')}</td>
        <td><strong>${fmt(payment.amount)}</strong></td>
      </tr></tbody>
    </table>
    <div class="receipt-total"><span>Total received</span><strong>${fmt(payment.amount)}</strong></div>
    <div class="receipt-meta">
      <div><span>Remaining balance</span><strong>${fmt(balance)}</strong></div>
      <div><span>Payments on record</span><strong>${paid.length.toLocaleString()}</strong></div>
      ${payment.note ? `<div><span>Note</span><strong>${esc(payment.note)}</strong></div>` : ''}
      ${receiver ? `<div><span>Received by</span><strong>${esc(receiver.name)}</strong></div>` : ''}
    </div>
    <div class="receipt-foot"><span>Generated from the school fee ledger.</span><span>${esc(Data.activeSchool()?.name || 'Happy Campus')}</span></div>
  </div>`;
  $('receipt-print-btn').textContent = 'Print receipt';
  const stmtBtn = $('receipt-statement-btn');
  stmtBtn.hidden = !_receiptStudentId;
  stmtBtn.textContent = 'View statement';
  $('receipt-export-csv').hidden = true;
  $('receipt-export-xlsx').hidden = true;
  openModal('receipt-modal');
}

function statementData(studentId) {
  const sid = String(studentId);
  const student = studentOf(sid);
  const fees = _ledger.fees.filter(f => String(f.studentId) === sid);
  const payments = _ledger.payments.filter(p => String(p.studentId) === sid && p.status === 'successful');
  const billed = fees.reduce((sum, f) => sum + f.amountDue, 0);
  const collected = payments.reduce((sum, p) => sum + p.amount, 0);
  const balance = fees.reduce((sum, f) => sum + f.outstanding, 0);
  const school = Data.activeSchool()?.name || 'Happy Campus';
  const filename = `${school.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-fee-statement-${(student?.admissionNo || sid).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const feeRows = [
    ['Fee item', 'Term', 'Amount due', 'Amount paid', 'Balance'],
    ...fees.map(f => [f.label, termName(f.termId), f.amountDue, f.amountPaid, f.outstanding])
  ];
  const paymentRows = [
    ['Date', 'Receipt no.', 'Method', 'Amount', 'Note'],
    ...payments.map(p => [dateFmt(p.createdAt), p.reference, methodLabel(p.gateway), p.amount, p.note || ''])
  ];
  const summaryRows = [
    ['School', school],
    ['Student', student?.name || `Student #${sid}`],
    ['Admission no.', student?.admissionNo || ''],
    ['Class', Data.cls(student?.classId)?.name || ''],
    ['Statement date', dateFmt(new Date())],
    ['Total billed', billed],
    ['Total paid (successful receipts)', collected],
    ['Total outstanding', balance]
  ];
  return {
    filename,
    sheets: [{ name: 'Summary', rows: summaryRows }, { name: 'Fees', rows: feeRows }, { name: 'Payments', rows: paymentRows }],
    csvRows: [
      ...summaryRows,
      [],
      feeRows[0], ...feeRows.slice(1),
      [],
      paymentRows[0], ...paymentRows.slice(1)
    ]
  };
}

function openStatement(studentId) {
  const sid = String(studentId);
  const student = studentOf(sid);
  const fees = _ledger.fees.filter(f => String(f.studentId) === sid);
  const payments = _ledger.payments.filter(p => String(p.studentId) === sid && p.status === 'successful');
  const billed = fees.reduce((sum, f) => sum + f.amountDue, 0);
  const collected = payments.reduce((sum, p) => sum + p.amount, 0);
  const balance = fees.reduce((sum, f) => sum + f.outstanding, 0);
  _receiptStudentId = sid;
  _statementStudentId = sid;
  _receiptTitle = `${Data.activeSchool()?.name || 'School'} - Fee statement ${student?.name || sid}`;

  $('receipt-modal-title').textContent = 'Fee statement';
  $('receipt-print-area').innerHTML = `<div class="receipt-sheet">
    ${letterhead()}
    <h4 class="receipt-title">Fee statement</h4>
    <div class="receipt-meta">
      <div><span>Student</span><strong>${esc(student?.name || `Student #${sid}`)}</strong></div>
      <div><span>Class</span><strong>${esc(Data.cls(student?.classId)?.name || '—')}</strong></div>
      <div><span>Admission no.</span><strong>${esc(student?.admissionNo || '—')}</strong></div>
      <div><span>Statement date</span><strong>${esc(dateFmt(new Date()))}</strong></div>
    </div>
    <table class="receipt-table">
      <thead><tr><th>Fee item</th><th>Term</th><th>Due</th><th>Paid</th><th>Balance</th></tr></thead>
      <tbody>${fees.length ? fees.map(f => `<tr>
        <td>${esc(f.label)}</td><td>${esc(termName(f.termId))}</td>
        <td>${fmt(f.amountDue)}</td><td>${fmt(f.amountPaid)}</td><td><strong>${fmt(f.outstanding)}</strong></td>
      </tr>`).join('') : '<tr><td colspan="5">No fee items on record.</td></tr>'}</tbody>
    </table>
    <div class="receipt-total"><span>Total outstanding</span><strong>${fmt(balance)}</strong></div>
    <table class="receipt-table">
      <thead><tr><th>Date</th><th>Receipt no.</th><th>Method</th><th>Amount</th></tr></thead>
      <tbody>${payments.length ? payments.map(p => `<tr>
        <td>${esc(dateFmt(p.createdAt))}</td><td>${esc(p.reference)}</td>
        <td>${esc(methodLabel(p.gateway))}</td><td>${fmt(p.amount)}</td>
      </tr>`).join('') : '<tr><td colspan="4">No payments on record.</td></tr>'}</tbody>
    </table>
    <div class="receipt-meta">
      <div><span>Total billed</span><strong>${fmt(billed)}</strong></div>
      <div><span>Total paid</span><strong>${fmt(collected)}</strong></div>
    </div>
    <div class="receipt-foot"><span>Generated from the school fee ledger.</span><span>${esc(Data.activeSchool()?.name || 'Happy Campus')}</span></div>
  </div>`;
  $('receipt-print-btn').textContent = 'Print statement';
  $('receipt-statement-btn').hidden = true;
  $('receipt-export-csv').hidden = false;
  $('receipt-export-xlsx').hidden = false;
  openModal('receipt-modal');
}

// ============================================================
//  Happy Man Academy — Admin fee setup
//
//  Create and manage fee structure line items (tuition, ICT, boarding, etc.)
//  then bulk-bill entire classes for a term in one click.
//  Requires: fee_structures + student_fees tables (20261026000000 / 20261027000000)
// ============================================================

import { Data } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import { $, $all, esc, toast } from '../utils.js';
import { canManageFees, canViewFees } from '../auth.js';

const fmt = n => '₦' + Number(n || 0).toLocaleString('en-NG');
let _feeStructures = [];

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
  await loadFeeStructures();
  if (canManage) wireBillForm();
}

// ── Fee structure list ────────────────────────────────────────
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

// ── Add new fee structure ─────────────────────────────────────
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

// ── Bulk-bill a class for a term ──────────────────────────────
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

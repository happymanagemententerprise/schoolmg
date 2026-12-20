import { Data } from '../data/index.js';
import { $, esc } from '../utils.js';
import './platform-accounting.css';

const count = value => (Number(value) || 0).toLocaleString('en-NG');
function money(value, currency) {
  if (value == null || !/^[A-Z]{3}$/.test(currency || '')) return '—';
  return new Intl.NumberFormat('en-NG', {
    style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(Number(value));
}

let rows = [];
let request = 0;

function charges(row) {
  return [
    { label: 'Students', quantity: row.student_count, rate: row.price_per_student_per_term, currency: row.currency, net: row.student_net },
    { label: 'Teachers', quantity: row.teacher_count, rate: row.teacher_rate, currency: 'NGN', net: row.teacher_net },
    { label: 'Parents', quantity: row.parent_count, rate: row.parent_rate, currency: 'NGN', net: row.parent_net }
  ];
}

function amountsByCurrency(lines, terms = 1) {
  const totals = new Map();
  lines.forEach(({ net, currency }) => {
    if (net == null || !currency) return;
    totals.set(currency, (totals.get(currency) || 0) + Number(net) * terms);
  });
  return totals;
}

function amountText(totals) {
  return totals.size ? [...totals].map(([currency, amount]) => money(amount, currency)).join(' + ') : '—';
}

function payableText(row, terms = 1) {
  if (!row) return '—';
  if (!['active', 'past_due'].includes(row.subscription_status)) return 'No current charge';
  const lines = charges(row);
  if (lines.some(line => line.net == null || !line.currency)) return 'Price unavailable';
  return amountText(amountsByCurrency(lines, terms));
}

function drawPayable() {
  const row = rows.find(item => String(item.school_id) === $('accounting-payable-school').value);
  const terms = Number(row?.prepaid_terms) || 1;
  $('accounting-payable-period').textContent = `Amount to pay for ${terms} term${terms === 1 ? '' : 's'}`;
  $('accounting-payable-amount').textContent = payableText(row, terms);
  $('accounting-payable-term').textContent = row ? `Per term · ${payableText(row)}` : 'Select a school to view its payment summary.';
  $('accounting-payable-lines').innerHTML = row && ['active', 'past_due'].includes(row.subscription_status)
    ? charges(row).map(line => `<p>${esc(line.label)} · ${count(line.quantity)} × ${esc(money(line.rate, line.currency))} · <strong>${esc(money(line.net, line.currency))} per term</strong></p>`).join('') : '';
}

function drawAccounting() {
  const schoolSelect = $('accounting-payable-school');
  const selected = schoolSelect.value;
  schoolSelect.replaceChildren(...rows.map(row => new Option(row.school_name, row.school_id)));
  if (!rows.length) schoolSelect.add(new Option('No schools', ''));
  else if (rows.some(row => String(row.school_id) === selected)) schoolSelect.value = selected;
  else {
    const billable = rows.find(row => ['active', 'past_due'].includes(row.subscription_status) && row.student_net != null);
    if (billable) schoolSelect.value = String(billable.school_id);
  }
  schoolSelect.onchange = drawPayable;
  drawPayable();
  $('accounting-schools').textContent = count(rows.length);
  for (const [id, field] of [['students', 'student_count'], ['teachers', 'teacher_count'], ['parents', 'parent_count']]) {
    $(`accounting-${id}`).textContent = count(rows.reduce((sum, row) => sum + (Number(row[field]) || 0), 0));
  }
  const totals = amountsByCurrency(rows.flatMap(charges));
  $('accounting-currency-totals').innerHTML = totals.size ? [...totals].map(([currency, amount]) =>
    `<p class="owner-admin-note"><strong>${esc(money(amount, currency))}</strong> · ${esc(currency)} per term</p>`).join('')
    : '<p class="muted-cell">No billable subscriptions with recorded prices.</p>';

  const query = $('accounting-search').value.trim().toLowerCase();
  const filtered = rows.filter(row => String(row.school_name).toLowerCase().includes(query));
  $('accounting-rows').innerHTML = filtered.length ? filtered.map(row => {
    const lines = charges(row);
    const prepaid = amountsByCurrency(lines, Number(row.prepaid_terms) || 1);
    const status = row.subscription_status || 'No subscription';
    const current = ['active', 'trialing', 'past_due'].includes(status);
    const action = current ? 'cancel' : status === 'cancelled' ? 'reactivate' : '';
    const missingPrice = row.student_net == null && ['active', 'past_due'].includes(status);
    return `<tr>
      <td><strong>${esc(row.school_name)}</strong><small class="owner-school-status">${esc(row.school_status || '—')}</small></td>
      <td>${count(row.student_count)}</td><td>${count(row.teacher_count)}</td><td>${count(row.parent_count)}</td>
      <td>${esc(row.plan || '—')}</td><td>${row.discount_percent == null ? '—' : `${count(row.discount_percent)}%`}</td>
      <td><strong>${esc(payableText(row))}</strong>${missingPrice ? '<small class="owner-school-status">Student price unavailable</small>' : ''}</td>
      <td>${esc(status.replaceAll('_', ' '))}</td>
      <td><details><summary>Breakdown</summary>
        ${lines.map(line => `<p class="owner-admin-note">${esc(line.label)} · ${count(line.quantity)} × ${esc(money(line.rate, line.currency))}<br>
          Net per term ${esc(money(line.net, line.currency))}</p>`).join('')}
        <p class="owner-admin-note"><strong>Prepaid estimate</strong> · ${esc(amountText(prepaid))} for ${count(row.prepaid_terms || 1)} term(s)</p>
        ${status === 'cancelled' && row.cancelled_at ? `<p class="owner-admin-note">Cancelled ${esc(new Date(row.cancelled_at).toLocaleDateString('en-NG'))}${row.cancellation_reason ? ` · ${esc(row.cancellation_reason)}` : ''}</p>` : ''}
      </details>${action ? `<button type="button" class="btn-sm-save" data-subscription-action="${action}" data-school="${esc(row.school_id)}">${action === 'cancel' ? 'Cancel plan' : 'Reactivate plan'}</button>` : ''}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="9" class="muted-cell">No matching school accounts.</td></tr>';
}

async function changeSubscription(event) {
  const button = event.target.closest('[data-subscription-action]');
  if (!button) return;
  const row = rows.find(item => String(item.school_id) === button.dataset.school);
  if (!row) return;
  const cancel = button.dataset.subscriptionAction === 'cancel';
  const reason = cancel ? window.prompt('Reason for cancelling this plan (optional)', '') : '';
  if (reason === null || !window.confirm(cancel
    ? `Cancel ${row.school_name}’s current subscription now?`
    : `Reactivate ${row.school_name}’s existing plan?`)) return;
  const feedback = $('accounting-feedback');
  button.disabled = true;
  try {
    await Data.setPlatformSubscriptionCancelled(row.school_id, cancel, reason.trim().slice(0, 500));
    await renderPlatformAccounting();
    if (feedback.hidden) {
      feedback.hidden = false;
      feedback.textContent = cancel ? 'Plan cancelled.' : 'Plan reactivated.';
    }
  } catch (error) {
    button.disabled = false;
    feedback.hidden = false;
    feedback.textContent = error.message || 'Could not update the plan.';
  }
}

export async function renderPlatformAccounting() {
  const refresh = $('owner-accounting-refresh');
  const feedback = $('accounting-feedback');
  const currentRequest = ++request;
  refresh.onclick = renderPlatformAccounting;
  $('accounting-search').oninput = drawAccounting;
  $('accounting-rows').onclick = changeSubscription;
  refresh.disabled = true;
  feedback.hidden = false;
  feedback.textContent = 'Loading school accounting…';
  try {
    const result = await Data.platformAccounting();
    if (currentRequest !== request) return;
    rows = result;
    drawAccounting();
    feedback.hidden = true;
  } catch (error) {
    if (currentRequest !== request) return;
    rows = [];
    drawAccounting();
    feedback.textContent = `Could not load accounting. ${error.message || 'Try refreshing.'} Apply the platform accounting breakdown migration to the database.`;
  } finally {
    if (currentRequest === request) refresh.disabled = false;
  }
}

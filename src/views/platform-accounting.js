import { Data } from '../data/index.js';
import { $, esc } from '../utils.js';

const count = value => (Number(value) || 0).toLocaleString('en-NG');
function money(value, currency) {
  if (value == null || !/^[A-Z]{3}$/.test(currency || '')) return '—';
  return new Intl.NumberFormat('en-NG', {
    style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(Number(value));
}

let rows = [];
let request = 0;

function drawAccounting() {
  $('accounting-schools').textContent = count(rows.length);
  for (const [id, field] of [['students', 'student_count'], ['teachers', 'teacher_count'], ['parents', 'parent_count']]) {
    $( `accounting-${id}` ).textContent = count(rows.reduce((sum, row) => sum + (Number(row[field]) || 0), 0));
  }
  const totals = new Map();
  rows.forEach(row => {
    if (row.estimated_term_amount == null || !row.currency) return;
    totals.set(row.currency, (totals.get(row.currency) || 0) + Number(row.estimated_term_amount));
  });
  $('accounting-currency-totals').innerHTML = totals.size ? [...totals].map(([currency, amount]) =>
    `<p class="owner-admin-note"><strong>${esc(money(amount, currency))}</strong> · ${esc(currency)} per term</p>`).join('')
    : '<p class="muted-cell">No billable subscriptions with a recorded price and currency.</p>';

  const query = $('accounting-search').value.trim().toLowerCase();
  const filtered = rows.filter(row => String(row.school_name).toLowerCase().includes(query));
  $('accounting-rows').innerHTML = filtered.length ? filtered.map(row => `<tr>
    <td><strong>${esc(row.school_name)}</strong><small class="owner-school-status">${esc(row.school_status || '—')}</small></td>
    <td>${count(row.student_count)}</td><td>${count(row.teacher_count)}</td><td>${count(row.parent_count)}</td>
    <td>${esc(row.plan || '—')}</td><td>${esc(money(row.price_per_student_per_term, row.currency))}</td>
    <td>${row.discount_percent == null ? '—' : `${count(row.discount_percent)}%`}</td>
    <td><strong>${esc(money(row.estimated_term_amount, row.currency))}</strong></td>
    <td>${esc(money(row.estimated_prepaid_amount, row.currency))}${row.prepaid_terms ? `<small class="owner-school-status">${count(row.prepaid_terms)} term(s)</small>` : ''}</td>
    <td>${esc((row.subscription_status || 'No subscription').replaceAll('_', ' '))}</td>
  </tr>`).join('') : '<tr><td colspan="10" class="muted-cell">No matching school accounts.</td></tr>';
}

export async function renderPlatformAccounting() {
  const refresh = $('owner-accounting-refresh');
  const feedback = $('accounting-feedback');
  const currentRequest = ++request;
  refresh.onclick = renderPlatformAccounting;
  $('accounting-search').oninput = drawAccounting;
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
    feedback.textContent = `Could not load accounting. ${error.message || 'Try refreshing.'} The platform accounting migration must be applied to the database.`;
  } finally {
    if (currentRequest === request) refresh.disabled = false;
  }
}

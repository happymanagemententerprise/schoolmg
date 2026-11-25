// ============================================================
//  Happy Man Academy — Teacher push devices
//
//  Lists the teacher's registered Web Push subscriptions and native
//  FCM/APNs device tokens, and lets them remove stale ones.
// ============================================================

import { Data } from '../data/index.js';
import { campusApi } from '../campus-api.js';
import { getCurrentUser } from '../state.js';
import { $, $all, esc, toast } from '../utils.js';

export async function renderTeacherDevices() {
  const user = getCurrentUser();
  await loadDevices(user.id);
}

async function loadDevices(userId) {
  const tbody = $('pd-list');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="muted-cell">Loading…</td></tr>';

  const [subscriptions, tokens] = await Promise.all([
    Data.pushSubscriptions(userId).catch(() => []),
    Data.deviceTokens(userId).catch(() => null)
  ]);

  const rows = [
    ...subscriptions.map(sub => ({
      key: `ps:${sub.id}`,
      platform: 'Web push',
      token: sub.endpoint,
      createdAt: (sub.updatedAt || sub.createdAt || '').slice(0, 10) || '—',
      isActive: true
    })),
    ...(tokens || []).map(d => ({
      key: `dt:${d.id}`,
      platform: d.platform || 'Mobile app',
      token: d.deviceToken,
      createdAt: d.createdAt || '—',
      isActive: d.isActive
    }))
  ];

  if (tokens === null) {
    toast('Could not load mobile device tokens. Web push subscriptions are still shown.', 'error');
  }
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted-cell">No devices registered. Enable alerts here or add a device from the mobile app.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(row => `<tr>
    <td>${esc(row.platform)}</td>
    <td><small class="muted-cell" title="${esc(row.token)}">${esc(String(row.token).slice(0, 24))}…</small></td>
    <td>${esc(row.createdAt)}</td>
    <td>${row.isActive ? '<span class="status ok">active</span>' : '<span class="status review">inactive</span>'}</td>
    <td><button class="text-button pd-del" data-id="${esc(row.key)}" data-endpoint="${esc(row.token)}">Remove</button></td>
  </tr>`).join('');

  $all('.pd-del').forEach(button => button.onclick = async () => {
    button.disabled = true;
    try {
      if (button.dataset.id.startsWith('ps:')) {
        await campusApi('/api/push/subscribe', {
          method: 'DELETE',
          body: JSON.stringify({ endpoint: button.dataset.endpoint })
        });
      } else {
        await Data.removeDeviceToken(button.dataset.id.slice(3));
      }
      toast('Device removed.', 'success');
      await loadDevices(userId);
    } catch (e) {
      toast(e.message || 'Could not remove the device.', 'error');
      button.disabled = false;
    }
  });
}

// ============================================================
//  Happy Man Academy — Bootstrap entry point
// ============================================================

import Alpine from 'alpinejs';
window.Alpine = Alpine;
import './styles.css';
import { initLogin, isInviteLink, login, openPasswordRecovery, applyTenantBranding, applySchoolBranding } from './auth.js';
import { wireGlobals } from './router.js';
import { initModals } from './modals.js';
import { watchPasswordVisibility } from './passwordVisibility.js';
import { Data, DB } from './data/index.js';
import { getCurrentUser } from './state.js';
import { assertParentChild } from './parent-state.js';
import { toast } from './utils.js';
import { initAdminModals } from './views/admin.js';
import { openStudentReport } from './views/reports.js';
import { initPWA } from './pwa.js';

document.addEventListener('alpine:init', () => {
  Alpine.store('toast', { visible: false, message: '', type: 'info' });
  Alpine.store('modals', {});
  Alpine.store('loginError', '');
});

// Student avatars are the shortest path to a full record in every role.
// Delegation keeps dynamically rendered lists working without rebinding.
document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-student-report]');
  if (!trigger) return;
  event.preventDefault();
  event.stopPropagation();
  const studentId = trigger.dataset.studentReport;
  if (!assertParentChild(getCurrentUser(), studentId)) {
    toast('That student is not linked to your parent account.', 'error');
    return;
  }
  openStudentReport(studentId);
});

Alpine.start();

document.addEventListener('DOMContentLoaded', async () => {
  // Close every overlay before any view code runs, even when cached HTML
  // does not carry the `hidden` attribute.
  initModals();
  watchPasswordVisibility();

  // Wire the shell immediately so the login screen is visible at once.
  // Data loads in the background; the login button is disabled until ready.
  wireGlobals();
  initLogin();
  initAdminModals();
  initPWA();

  // An invite can be opened in the same browser where the SaaS owner used
  // the local demo. Clear that marker so it cannot mask the real Auth session.
  const inviteLink = isInviteLink();
  if (inviteLink) Data.clearDemoSession();

  // Disable the login button while data is loading and show a subtle
  // status hint inside the form instead of a full-screen overlay.
  const loginBtn  = document.getElementById('login-btn');
  const statusEl  = document.getElementById('login-status');
  if (loginBtn)  loginBtn.disabled = true;
  if (statusEl)  { statusEl.textContent = 'Loading…'; statusEl.hidden = false; }

  if (typeof window.loadFromSupabase === 'function') {
    try { await window.loadFromSupabase(); }
    catch (error) { console.warn('[HMA] initial data load failed:', error?.message || error); }
  }
  try {
    await Data.loadPublicTenantBrand();
    applyTenantBranding();
    applySchoolBranding();
  } catch (error) {
    console.warn('[HMA] school subdomain branding could not be loaded:', error?.message || error);
  }

  // Re-enable login once data is ready.
  if (loginBtn)  loginBtn.disabled = false;
  if (statusEl)  statusEl.hidden = true;

  const failed = Data.failedSources?.();
  if (failed?.length) {
    console.warn('[HMA] unreachable tables:', failed.join(', '));
  }

  // Restore session from Supabase Auth (handles cookie/localStorage automatically)
  let session = null;
  try { session = await Data.getSession(); }
  catch (error) { console.warn('[HMA] saved session could not be restored:', error?.message || error); }
  if (session?.user?.email) {
    const isPasswordRecovery = new URLSearchParams(window.location.search).get('auth') === 'password-recovery';
    if (isPasswordRecovery || inviteLink) {
      openPasswordRecovery(session.user.email);
    } else {
      const fresh = Data.platformUser(session.user) || Data.userByEmail(session.user.email);
      if (fresh && !fresh.platformOwner && Data.accountBlocked(fresh)) {
        await Data.signOut();
      } else if (fresh) {
        login(fresh);
      }
    }
  }

  // Keep the splash screen up until the initial data and saved session have
  // both settled, which also covers launches from an installed PWA shortcut.
  document.getElementById('app-loader')?.classList.add('is-dismissed');
});

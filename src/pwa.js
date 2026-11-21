import { Data } from './data/index.js';
import { toast } from './utils.js';

const apiBase = String(import.meta.env.VITE_CAMPUS_API_URL || 'https://erlhyrswcqpqpqzbgmgb.supabase.co/functions/v1/campus-api').replace(/\/$/, '');
let installPrompt = null;

export function initPWA() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(err => console.warn('[PWA] Service worker unavailable:', err.message));
  const installButton = document.getElementById('install-app-btn');
  const pushButton = document.getElementById('push-enable-btn');
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault(); installPrompt = event;
    if (installButton) installButton.hidden = false;
  });
  installButton?.addEventListener('click', async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    installPrompt = null; installButton.hidden = true;
  });
  pushButton?.addEventListener('click', subscribeToPush);
  window.addEventListener('appinstalled', () => { if (installButton) installButton.hidden = true; });
}

export async function showPWAActions() {
  const button = document.getElementById('push-enable-btn');
  if (!button || !('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) { if (button) button.hidden = true; return; }
  const registration = await navigator.serviceWorker.ready.catch(() => null);
  const subscription = await registration?.pushManager.getSubscription().catch(() => null);
  button.hidden = Notification.permission === 'granted' && !!subscription;
}

async function subscribeToPush() {
  const button = document.getElementById('push-enable-btn');
  if (!button || button.disabled) return;
  const originalText = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = 'Setting up…';
  try {
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Push notifications are not supported by this browser.');
    if (Data.isDemoMode()) throw new Error('Local demo mode does not send real alerts. Sign in with a school account to enable notifications.');
    if (!apiBase) throw new Error('Push alerts are not configured for this site yet. Set VITE_CAMPUS_API_URL to the Supabase campus-api function URL in the site’s build settings, then redeploy.');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to enable attendance reminders.');
    const token = await Data.getAccessToken();
    if (!token) throw new Error('Sign in with your school account again, then enable alerts.');

    // Always fetch the current VAPID public key from the campus API so browser
    // subscriptions use the same key pair as the server, including after a key
    // rotation. A build-time VITE_VAPID_PUBLIC_KEY would go stale on rotation.
    if (!apiBase) throw new Error('Push is not configured for this site yet. Set VITE_CAMPUS_API_URL in the site build settings and redeploy.');
    const keyResponse = await fetch(`${apiBase}/api/push/vapid-public-key`, { headers: { Authorization: `Bearer ${token}` } });
    const keyResult = await keyResponse.json().catch(() => ({}));
    if (!keyResponse.ok) throw new Error(keyResult.error || 'Could not load the push public key.');
    const publicKey = String(keyResult.publicKey || '').trim();
    if (!publicKey) throw new Error('The push public key is missing from the campus API.');

    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) });

    // Save the subscription — try the Supabase push_subscriptions table directly,
    // fall back to the campus API /api/push/subscribe if the direct write fails.
    const school = Data.activeSchool();
    const saved = school
      ? await Data.savePushSubscription(subscription.toJSON())
      : null;
    if (!saved && apiBase) {
      const response = await fetch(`${apiBase}/api/push/subscribe`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription })
      });
      if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || 'Could not save this device for alerts.'); }
    }
    button.hidden = true; toast('Attendance notifications enabled.');
  } catch (err) { toast(err.message || 'Could not enable notifications.', 'error'); }
  finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (!button.hidden) button.textContent = originalText;
  }
}

function decodeKey(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const raw = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

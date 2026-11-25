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
  let subscription = await registration?.pushManager.getSubscription().catch(() => null);
  let renewalFailed = false;

  // A VAPID key rotation leaves existing browser subscriptions unusable.
  // Renew them on sign-in so staff do not silently stop getting alerts.
  if (subscription && Notification.permission === 'granted') {
    try {
      const token = await Data.getAccessToken();
      if (token) {
        const serverKey = await fetchServerPublicKey(token);
        const currentKey = keyToBase64Url(subscription.toJSON()?.options?.applicationServerKey || subscription.options?.applicationServerKey);
        if (currentKey && currentKey !== keyToBase64Url(serverKey)) {
          await subscription.unsubscribe();
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(serverKey) });
          await saveSubscription(subscription, token);
          toast('Attendance notifications were refreshed.');
        }
      }
    } catch (err) {
      renewalFailed = true;
      console.warn('[PWA] Could not refresh push subscription:', err.message);
    }
  }

  button.hidden = !renewalFailed && Notification.permission === 'granted' && !!subscription;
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

    // Always read the current public key from the API so the browser
    // subscription matches the server key pair, including after a rotation.
    const publicKey = await fetchServerPublicKey(token);
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription().catch(() => null);
    if (existing) await existing.unsubscribe();
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) });
    await saveSubscription(subscription, token);
    button.hidden = true; toast('Attendance notifications enabled.');
  } catch (err) { toast(err.message || 'Could not enable notifications.', 'error'); }
  finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (!button.hidden) button.textContent = originalText;
  }
}

async function fetchServerPublicKey(token) {
  const response = await fetch(`${apiBase}/api/push/vapid-public-key`, { headers: { Authorization: `Bearer ${token}` } });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not load the push public key.');
  const key = String(result.publicKey || '').trim();
  if (!key) throw new Error('The push public key is missing from the campus API.');
  return key;
}

async function saveSubscription(subscription, token) {
  const school = Data.activeSchool();
  const saved = school ? await Data.savePushSubscription(subscription.toJSON()) : null;
  if (saved) return;
  if (!apiBase) throw new Error('Push alerts are not configured for this site yet.');
  if (!school?.id) throw new Error('Select an active school before enabling alerts.');
  const response = await fetch(`${apiBase}/api/push/subscribe`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-School-ID': String(school.id), 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription })
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || 'Could not save this device for alerts.');
  }
}

function keyToBase64Url(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeKey(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const raw = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

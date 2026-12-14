// ============================================================
//  Happy Man Academy — Password visibility toggles
//
//  Adds the familiar "eye" control to every password field in the
//  document, including fields inside modals and fields rendered later.
//  The login screen already owns its Alpine-powered toggle, so inputs
//  inside `.password-wrap` are skipped.
// ============================================================

const EYE = `
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
       stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12Z"/>
    <circle cx="12" cy="12" r="3.2"/>
  </svg>`;

const EYE_OFF = `
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
       stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 3l18 18"/>
    <path d="M10.6 6.2A10.9 10.9 0 0 1 12 6c6.5 0 10.5 6 10.5 6a18.4 18.4 0 0 1-3.2 3.9"/>
    <path d="M6.2 6.6C3.4 8.4 1.5 12 1.5 12S5.5 18 12 18a10.9 10.9 0 0 0 4.2-.8"/>
    <path d="M9.9 9.9a3.2 3.2 0 0 0 4.2 4.2"/>
  </svg>`;

function addToggle(input) {
  if (!input || input.dataset.pwEye === '1') return;
  if (input.closest('.password-wrap')) return; // login already has a toggle
  let host = input.parentElement;
  if (!host) return;

  // Give the eye its own box matching the input, so it stays centered inside
  // the textbox even when labels, help text, or grid layout surround it.
  host = document.createElement('span');
  host.className = 'password-field-host';
  input.parentNode.insertBefore(host, input);
  host.appendChild(input);

  input.dataset.pwEye = '1';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'toggle-pw password-eye';
  button.dataset.passwordEye = 'true';
  button.setAttribute('aria-label', 'Show password');
  button.setAttribute('aria-pressed', 'false');
  button.innerHTML = EYE;

  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.classList.toggle('is-visible', show);
    button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    button.setAttribute('aria-pressed', String(show));
    button.innerHTML = show ? EYE_OFF : EYE;
    input.focus({ preventScroll: true });
  });

  host.appendChild(button);
}

export function initPasswordVisibility(root = document) {
  const scope = root.querySelectorAll ? root : document;
  scope.querySelectorAll('input[type="password"]').forEach(addToggle);
}

let observer = null;

export function watchPasswordVisibility() {
  initPasswordVisibility();
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.('input[type="password"]')) addToggle(node);
        else if (node.querySelector?.('input[type="password"]')) initPasswordVisibility(node);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

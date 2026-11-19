import { Data } from '../data/index.js';
import { $, esc, showFormMessage } from '../utils.js';

const money = (value, currency = 'NGN') => value == null ? '—' : new Intl.NumberFormat('en-NG', {
  style: 'currency', currency: /^[A-Z]{3}$/.test(currency) ? currency : 'NGN', maximumFractionDigits: 0
}).format(value);

export function renderPlatformSchools() {
  renderSchoolDirectory();
}

export function renderPlatformOnboarding() {
  wireOnboarding();
}

function renderSchoolDirectory() {
  const schools = Data.platformSchools();
  $('owner-stat-schools').textContent = schools.length.toLocaleString();
  $('owner-stat-students').textContent = schools.reduce((sum, school) => sum + school.studentCount, 0).toLocaleString();
  $('owner-stat-subscribed').textContent = schools.filter(school => school.subscriptionStatus === 'active').length.toLocaleString();
  const body = $('owner-schools-table');
  if (!schools.length) {
    body.innerHTML = '<tr><td colspan="5" class="muted-cell">No schools are registered yet.</td></tr>';
    return;
  }
  body.innerHTML = schools.map(school => `<tr>
    <td><strong>${esc(school.name)}</strong><small class="owner-school-status">${esc(school.status || 'active')}</small></td>
    <td>${school.studentCount.toLocaleString()}</td>
    <td>${school.planName ? esc(school.planName) : '<span class="muted-cell">Not subscribed</span>'}</td>
    <td>${money(school.price)}</td>
    <td>${school.subscriptionStatus ? esc(school.subscriptionStatus.replace('_', ' ')) : '—'}</td>
  </tr>`).join('');
}

function wireOnboarding() {
  const form = $('owner-onboarding-form');
  const feedback = $('owner-onboarding-feedback');
  const success = $('owner-onboarding-success');
  const tiers = $('owner-tier-options');
  success.hidden = true;
  feedback.hidden = true;
  tiers.innerHTML = '<span class="muted-cell">Loading tiers…</span>';
  tiers.setAttribute('aria-busy', 'true');
  let availablePlans = [];
  const submit = $('owner-create-school');
  submit.disabled = true;
  const logoInput = $('owner-logo-file');
  const logoPreview = $('owner-logo-preview');
  const logoPreviewImage = $('owner-logo-preview-image');
  const logoRemove = $('owner-logo-remove');
  let logoPreviewUrl = '';

  function clearLogoSelection() {
    if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    logoPreviewUrl = '';
    if (logoInput) logoInput.value = '';
    if (logoPreviewImage) logoPreviewImage.removeAttribute('src');
    if (logoPreview) logoPreview.hidden = true;
    if (logoRemove) logoRemove.hidden = true;
  }

  logoInput?.addEventListener('change', () => {
    const file = logoInput.files?.[0];
    feedback.hidden = true;
    if (!file) {
      clearLogoSelection();
      return;
    }
    if (file.type !== 'image/png' || !file.name.toLowerCase().endsWith('.png')) {
      clearLogoSelection();
      showFormMessage(feedback, 'Choose a PNG image for the school logo.', 'error');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      clearLogoSelection();
      showFormMessage(feedback, 'The school logo must be 15 MB or smaller.', 'error');
      return;
    }
    if (logoPreviewUrl) URL.revokeObjectURL(logoPreviewUrl);
    logoPreviewUrl = URL.createObjectURL(file);
    logoPreviewImage.src = logoPreviewUrl;
    logoPreview.hidden = false;
    logoRemove.hidden = false;
  });
  logoRemove?.addEventListener('click', clearLogoSelection);

  // ── Colour picker wiring ───────────────────────────────────
  const SWATCH_NAMES = {
    '#254c46': 'Forest green',
    '#1e3a5f': 'Navy blue',
    '#4a2d82': 'Royal purple',
    '#1a5c6b': 'Deep teal',
    '#6b1a2a': 'Burgundy',
    '#2d4a7a': 'Slate blue',
    '#5c3a1a': 'Earthy brown',
  };
  const previewBar   = $('owner-color-preview-bar');
  const previewLabel = $('owner-color-preview-label');
  const customPanel  = $('owner-color-custom');
  const colorInput   = $('owner-custom-color-input');
  const hexText      = $('owner-custom-hex-text');
  const swatchGroup  = $('owner-color-swatches');

  function selectedSwatchColor() {
    const checked = form.querySelector('input[name="primaryColor"]:checked');
    return checked?.value === 'custom' ? (colorInput?.value || '#254c46') : (checked?.value || '#254c46');
  }

  function updateColorPreview(color) {
    if (previewBar) previewBar.style.background = color;
    if (previewLabel) {
      const name = SWATCH_NAMES[color] || (color !== '#254c46' ? 'Custom colour' : 'Forest green');
      previewLabel.textContent = `${name} · ${color}`;
    }
  }

  // Show/hide custom input, sync preview on any radio change
  swatchGroup?.addEventListener('change', e => {
    const val = e.target.value;
    const isCustom = val === 'custom';
    if (customPanel) customPanel.hidden = !isCustom;
    updateColorPreview(isCustom ? (colorInput?.value || '#254c46') : val);
  });

  // Native color picker → sync hex text + preview
  colorInput?.addEventListener('input', () => {
    const hex = colorInput.value;
    if (hexText) hexText.value = hex;
    updateColorPreview(hex);
  });

  // Manual hex text entry → sync color picker + preview
  hexText?.addEventListener('input', () => {
    const raw = hexText.value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(raw) || /^#[0-9a-fA-F]{3}$/.test(raw)) {
      if (colorInput) colorInput.value = raw;
      updateColorPreview(raw);
      const customPreview = $('owner-swatch-custom-preview');
      if (customPreview) customPreview.style.background = raw;
    }
  });

  // Init preview bar with the default checked swatch
  updateColorPreview(selectedSwatchColor());
  Data.platformPlans().then(plans => {
    availablePlans = Array.isArray(plans) ? plans : [];
    tiers.innerHTML = availablePlans.length
      ? availablePlans.map((plan, index) => `<label class="owner-tier-card">
          <input type="radio" name="planCode" value="${esc(plan.code)}" required ${index === 0 ? 'checked' : ''}>
          <span class="owner-tier-radio" aria-hidden="true"></span>
          <span class="owner-tier-copy"><strong>${esc(plan.name)}</strong><small>School subscription</small></span>
          <span class="owner-tier-price">${money(plan.price_per_student_per_term, plan.currency)}<small>per student / term</small></span>
        </label>`).join('')
      : '<span class="muted-cell">No subscription tiers are available. Add an available plan before onboarding a school.</span>';
    tiers.setAttribute('aria-busy', 'false');
    submit.disabled = !availablePlans.length;
    updatePriceHint(plans);
    tiers.onchange = () => updatePriceHint(availablePlans);
  }).catch(error => {
    tiers.setAttribute('aria-busy', 'false');
    tiers.innerHTML = '<span class="muted-cell">Subscription tiers are unavailable. The database setup needs attention.</span>';
    submit.disabled = true;
    const detail = String(error?.message || '');
    const missingRpc = /platform_available_plans|PGRST202|schema cache|could not find the function/i.test(detail);
    showFormMessage(feedback, missingRpc
      ? 'Could not load plans: public.platform_available_plans() is missing or not visible in this project’s API schema cache. Apply supabase/migrations/20261024044308_platform_school_onboarding.sql to the project this app uses, then reload the API schema cache. No school was created.'
      : 'Could not load subscription tiers. Check your SaaS-owner sign-in and database connection, then try again.', 'error');
  });
  form.onsubmit = async event => {
    event.preventDefault();
    feedback.hidden = true;
    success.hidden = true;
    const fields = new FormData(form);
    const values = {
      organizationName: String(fields.get('organizationName') || '').trim(),
      schoolName: String(fields.get('schoolName') || '').trim(),
      adminName: String(fields.get('adminName') || '').trim(),
      adminEmail: String(fields.get('adminEmail') || '').trim().toLowerCase(),
      planCode: String(fields.get('planCode') || ''),
      prepaidTerms: Number(fields.get('prepaidTerms')),
      discountPercent: Number(fields.get('discountPercent')),
      primaryColor: selectedSwatchColor()
    };
    const logoFile = logoInput?.files?.[0] || null;
    submit.disabled = true;
    submit.textContent = 'Creating school…';
    try {
      const created = await Data.onboardPlatformSchool(values);
      let logoMessage = '';
      if (logoFile) {
        submit.textContent = 'Uploading school logo…';
        try {
          await Data.uploadPlatformSchoolLogo(created.school_id, logoFile);
          logoMessage = '<span class="owner-logo-result success-note">School logo uploaded.</span>';
        } catch (logoError) {
          logoMessage = `<span class="owner-logo-result warn-note">School created, but the logo could not be uploaded: ${esc(logoError.message)}. You can upload it later from School Setup.</span>`;
        }
      }
      let refreshMessage = '';
      try {
        await Data.refreshPlatformSchools();
        renderSchoolDirectory();
      } catch {
        refreshMessage = '<span class="owner-refresh-note">School setup succeeded, but the directory did not refresh. Return to Schools and refresh it.</span>';
      }
      const selectedPlan = availablePlans.find(plan => plan.code === values.planCode);

      // Render success panel first so the status span exists in the DOM.
      success.innerHTML = `<strong>${esc(values.schoolName)} is registered.</strong>
        <span>Tier: ${esc(selectedPlan?.name || values.planCode)} · ${money(created.plan_price ?? selectedPlan?.price_per_student_per_term, selectedPlan?.currency)} per student / term</span>
        <span>First school account: ${esc(values.adminName)} · ${esc(values.adminEmail)} · School administrator</span>
        ${logoMessage}
        <span id="owner-invite-status" class="owner-invite-next">Sending invitation email…</span>
        ${refreshMessage}
        <small>School ID: ${esc(created.school_id)}</small>`;
      success.hidden = false;

      // Auto-send the invite email without requiring a manual Supabase step.
      try {
        const inviteResult = await Data.inviteSchoolAdmin({
          email: values.adminEmail,
          name:  values.adminName,
          redirectTo: window.location.origin
        });
        const inviteMsg = inviteResult.status === 'already_linked'
          ? `${esc(values.adminEmail)} already has an active account — they can sign in now.`
          : inviteResult.status === 'linked_existing'
          ? `An existing account was linked to ${esc(values.adminEmail)}.`
          : `✓ Invitation email sent to <strong>${esc(values.adminEmail)}</strong>. They will receive a link to set their password.`;
        $('owner-invite-status').innerHTML = inviteMsg;
        $('owner-invite-status').className = 'owner-invite-next success-note';
      } catch (inviteErr) {
        $('owner-invite-status').innerHTML =
          `School created, but the invite could not be sent: ${esc(inviteErr.message)}. ` +
          `Go to Supabase → Authentication → Users and invite <strong>${esc(values.adminEmail)}</strong> manually.`;
        $('owner-invite-status').className = 'owner-invite-next warn-note';
      }
      success.hidden = false;
      form.reset();
      clearLogoSelection();
      const selectedRadio = [...form.querySelectorAll('input[name="planCode"]')].find(input => input.value === values.planCode);
      if (selectedRadio) selectedRadio.checked = true;
      updatePriceHint(availablePlans);
    } catch (error) {
      showFormMessage(feedback, error.message || 'Could not finish school setup. Check the school, administrator, and tier details.', 'error');
    } finally {
      submit.disabled = !availablePlans.length;
      submit.textContent = 'Create school and first account';
    }
  };
}

function updatePriceHint(plans) {
  const selectedCode = $('owner-onboarding-form')?.querySelector('input[name="planCode"]:checked')?.value;
  const chosen = plans?.find(plan => plan.code === selectedCode);
  $('owner-plan-price').textContent = chosen
    ? `${money(chosen.price_per_student_per_term, chosen.currency)} per student each term. ${chosen.currency || 'NGN'} billing.`
    : '';
}

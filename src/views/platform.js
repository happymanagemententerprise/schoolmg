import { Data } from '../data/index.js';
import { $, esc, showFormMessage, toast } from '../utils.js';

const money = (value, currency = 'NGN') => value == null ? '—' : new Intl.NumberFormat('en-NG', {
  style: 'currency', currency: /^[A-Z]{3}$/.test(currency) ? currency : 'NGN', maximumFractionDigits: 0
}).format(value);

// Premium-only add-ons a Standard school may carry into the new account.
// Keys match the entitlement flags in school_entitlements / school_feature_flags.
const ADDON_LABELS = {
  security_guard: 'Security guard desk',
  pickup_alerts: 'Parent pickup alerts',
  hostel: 'Hostel presence',
  priority_support: 'Priority support'
};
const MAX_ADDONS = 2;

function isStandardPlan(plan) {
  if (!plan) return false;
  // tier_level is authoritative; the catalogue order can change and the code
  // names are only a fallback for older RPC responses.
  if (plan.tier_level != null) return Number(plan.tier_level) === 2;
  return /standard/i.test(plan.code || '') || /standard/i.test(plan.name || '');
}

export function renderPlatformSchools() {
  $('owner-school-editor').hidden = true;
  $('owner-schools-table').closest('.owner-schools-panel').hidden = false;
  renderSchoolDirectory();
  wireSchoolEditor();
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
    body.innerHTML = '<tr><td colspan="6" class="muted-cell">No schools are registered yet.</td></tr>';
    return;
  }
  body.innerHTML = schools.map(school => `<tr>
    <td><strong>${esc(school.name)}</strong><small class="owner-school-status">${esc(school.status || 'active')}</small></td>
    <td>${school.studentCount.toLocaleString()}</td>
    <td>${school.planName ? esc(school.planName) : '<span class="muted-cell">Not subscribed</span>'}</td>
    <td>${money(school.price)}</td>
    <td>${school.subscriptionStatus ? esc(school.subscriptionStatus.replace('_', ' ')) : '—'}</td>
    <td><div class="owner-school-actions">
      <button type="button" class="btn-sm-save" data-edit-tier="${esc(school.id)}">Edit tier</button>
      <button type="button" class="btn-sm-save" data-manage-school="${esc(school.id)}">Manage</button>
      <button type="button" class="btn-sm-save" data-export-school="${esc(school.id)}">Export data</button>
    </div></td>
  </tr>`).join('');
}

function wireSchoolEditor() {
  const table = $('owner-schools-table');
  const editor = $('owner-school-editor');
  if (table.dataset.editorWired) return;
  table.dataset.editorWired = 'true';
  table.addEventListener('click', async event => {
    const tierButton = event.target.closest('[data-edit-tier]');
    if (tierButton) {
      await openTierEditor(tierButton.dataset.editTier);
      return;
    }
    const manageButton = event.target.closest('[data-manage-school]');
    if (manageButton) await openSchoolEditor(manageButton.dataset.manageSchool);
    const exportButton = event.target.closest('[data-export-school]');
    if (exportButton) await exportSchoolData(exportButton);
  });
}

async function exportSchoolData(button) {
  const buttons = [...$('owner-schools-table').querySelectorAll('[data-export-school]')];
  const label = button.textContent;
  buttons.forEach(item => { item.disabled = true; });
  button.textContent = 'Preparing export…';
  try {
    const { blob, filename } = await Data.exportPlatformSchool(button.dataset.exportSchool);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast(`Exported school data as ${filename}.`);
  } catch (error) {
    toast(error.message || 'Could not export school data.', 'error');
  } finally {
    buttons.forEach(item => { item.disabled = false; });
    button.textContent = label;
  }
}

async function openSchoolEditor(schoolId) {
  const school = Data.platformSchools().find(row => row.id === schoolId);
  if (!school) return;
  const editor = $('owner-school-editor');
  $('owner-schools-table').closest('.owner-schools-panel').hidden = true;
  editor.hidden = false;
  editor.innerHTML = '<div class="owner-editor-loading" role="status">Loading school settings…</div>';
  try {
    const [details, plans] = await Promise.all([
      Data.platformSchoolDetails(school.id), Data.platformPlans()
    ]);
    if (!details) throw new Error('School details were not returned.');
    renderSchoolEditor(editor, school.id, details, plans);
  } catch (error) {
    showEditorError(editor, error);
  }
}

async function openTierEditor(schoolId) {
  const school = Data.platformSchools().find(row => row.id === schoolId);
  if (!school) return;
  const editor = $('owner-school-editor');
  $('owner-schools-table').closest('.owner-schools-panel').hidden = true;
  editor.hidden = false;
  editor.innerHTML = '<div class="owner-editor-loading" role="status">Loading subscription tiers…</div>';
  try {
    const [details, plans] = await Promise.all([
      Data.platformSchoolDetails(school.id), Data.platformPlans()
    ]);
    if (!details) throw new Error('School details were not returned.');
    renderTierEditor(editor, school.id, details, plans);
  } catch (error) {
    showEditorError(editor, error);
  }
}

function showEditorError(host, error) {
  host.innerHTML = `<p class="form-feedback error">${esc(error.message || 'Could not load school settings.')}</p><button type="button" class="btn-sm-save" data-school-editor-back>Back to schools</button>`;
  host.querySelector('[data-school-editor-back]')?.addEventListener('click', closeSchoolEditor);
}

function closeSchoolEditor() {
  $('owner-school-editor').hidden = true;
  $('owner-schools-table').closest('.owner-schools-panel').hidden = false;
}

function tierCards(plans, currentCode) {
  return plans.map(plan => `<label class="owner-tier-card">
    <input type="radio" name="planCode" value="${esc(plan.code)}" ${currentCode === plan.code ? 'checked' : ''} required>
    <span class="owner-tier-radio" aria-hidden="true"></span>
    <span class="owner-tier-copy"><strong>${esc(plan.name)}</strong><small>Change applies when you save</small></span>
    <span class="owner-tier-price">${money(plan.price_per_student_per_term, plan.currency)}<small>per student / term</small></span>
  </label>`).join('');
}

function renderSchoolEditor(host, schoolId, school, plans) {
  const selectedGroups = (school.groups || []).map(group => group.name);
  const currentCode = school.plan_code || plans[0]?.code || '';
  const planCards = tierCards(plans, currentCode);
  const knownGroups = (school.all_groups || []).map(group => group.name);
  host.innerHTML = `<div class="owner-editor-heading">
      <div><button type="button" class="text-button" data-school-editor-back>← All schools</button>
        <p class="eyebrow">School management</p><h2>${esc(school.name)}</h2>
        <p class="subcopy">Update this school’s details, brand, subscription and group membership.</p></div>
      <span class="owner-school-status-badge">${esc(school.subscription_status || 'no subscription')}</span>
    </div>
    <form id="owner-school-edit-form" class="owner-school-edit-form">
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>School details</h3><p>Keep the school directory name and service status up to date.</p></div></div>
        <div class="owner-form-grid">
          <label class="form-group"><span>School name</span><input name="schoolName" maxlength="120" required value="${esc(school.name)}"></label>
          <label class="form-group"><span>School status</span><select name="schoolStatus"><option value="active" ${school.status === 'active' ? 'selected' : ''}>Active</option><option value="suspended" ${school.status === 'suspended' ? 'selected' : ''}>Suspended</option><option value="closed" ${school.status === 'closed' ? 'selected' : ''}>Closed</option></select></label>
        </div><p class="owner-admin-note">Organization: ${esc(school.organization_name || '—')} · Student records stay with this school.</p>
      </section>
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>School groups</h3><p>Add this school to one or more groups. Existing groups are reusable across schools.</p></div></div>
        <div class="owner-group-options">${knownGroups.length ? knownGroups.map((name, index) => `<label><input type="checkbox" name="knownGroup" value="${esc(name)}" ${selectedGroups.includes(name) ? 'checked' : ''}><span>${esc(name)}</span></label>`).join('') : '<span class="muted-cell">No groups yet. Add one below.</span>'}</div>
        <label class="form-group owner-new-groups"><span>Add group names</span><input name="newGroups" maxlength="500" list="owner-group-suggestions" placeholder="For example: North Region, Secondary Schools"><datalist id="owner-group-suggestions">${knownGroups.map(name => `<option value="${esc(name)}">`).join('')}</datalist><small>Separate multiple names with commas. Matching names join the existing group.</small></label>
      </section>
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>School logo</h3><p>Upload a PNG logo to replace the current one.</p></div></div>
        <div class="owner-logo-picker owner-edit-logo-picker"><div class="owner-logo-preview" id="owner-edit-logo-preview" ${school.logo_url ? '' : 'hidden'}><img id="owner-edit-logo-image" src="${esc(school.logo_url || '')}" alt="Current school logo"><span>Current logo</span></div>
          <label class="owner-logo-select"><span class="owner-logo-select-icon">↑</span><span><strong>Choose logo</strong><small>PNG, up to 15 MB</small></span><input type="file" name="logoFile" accept="image/png,.png"></label></div>
      </section>
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>Brand colour</h3><p>Used for this school’s buttons and active states.</p></div></div>
        <label class="form-group owner-brand-colour"><span>Primary colour</span><input type="color" name="primaryColor" value="${esc(school.primary_color || '#254c46')}"><code>${esc(school.primary_color || '#254c46')}</code></label>
      </section>
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>Subscription tier</h3><p>Choose an available tier. The updated tier and price apply immediately on save.</p></div></div>
        <fieldset class="owner-tier-fieldset"><legend class="sr-only">Subscription tier</legend><div class="owner-tier-options">${planCards || '<span class="muted-cell">No available plans found.</span>'}</div></fieldset>
      </section>
      <div id="owner-school-edit-feedback" class="form-feedback" role="status" aria-live="polite" hidden></div>
      <div class="owner-school-edit-actions"><button type="button" class="btn-sm-save" data-school-editor-back>Cancel</button><button type="submit" class="btn-primary">Save school changes</button></div>
    </form>`;

  host.querySelectorAll('[data-school-editor-back]').forEach(button => button.addEventListener('click', closeSchoolEditor));
  const form = host.querySelector('#owner-school-edit-form');
  const colorInput = form.elements.primaryColor;
  colorInput.addEventListener('input', () => { colorInput.nextElementSibling.textContent = colorInput.value; });
  const logoInput = form.elements.logoFile;
  logoInput.addEventListener('change', () => {
    const file = logoInput.files?.[0];
    if (!file) return;
    if (file.type !== 'image/png' || !file.name.toLowerCase().endsWith('.png') || file.size > 15 * 1024 * 1024) {
      logoInput.value = '';
      showFormMessage($('owner-school-edit-feedback'), 'Choose a PNG logo no larger than 15 MB.', 'error');
      return;
    }
    const preview = $('owner-edit-logo-preview');
    $('owner-edit-logo-image').src = URL.createObjectURL(file);
    preview.hidden = false;
    preview.querySelector('span').textContent = 'New logo preview';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const feedback = $('owner-school-edit-feedback');
    feedback.hidden = true;
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    submit.textContent = 'Saving changes…';
    const groups = [...form.querySelectorAll('input[name="knownGroup"]:checked')].map(input => input.value);
    const additions = form.elements.newGroups.value.split(',').map(name => name.trim()).filter(Boolean);
    const groupNames = [...new Set([...groups, ...additions])];
    const previousPlan = school.plan_code || '';
    const newPlan = form.querySelector('input[name="planCode"]:checked')?.value;
    try {
      if (previousPlan && newPlan !== previousPlan && !window.confirm('Apply this subscription tier change immediately? The school’s current subscription price will be updated.')) return;
      await Data.updatePlatformSchool({
        schoolId, name: form.elements.schoolName.value.trim(),
        status: form.elements.schoolStatus.value, primaryColor: colorInput.value,
        // Billing fields are hidden in the owner UI; keep the school's stored
        // values unchanged where valid. Legacy values outside the RPC's
        // 1–3 range are normalised so saving cannot fail on the billing check.
        planCode: newPlan,
        prepaidTerms: [1, 2, 3].includes(Number(school.prepaid_terms))
          ? Number(school.prepaid_terms) : 1,
        discountPercent: Math.min(100, Math.max(0, Number(school.discount_percent) || 0)),
        groupNames
      });

      // Settings, group membership and subscription are committed at this
      // point. Logo upload and directory refresh are independent follow-ups:
      // report them specifically instead of hiding them behind a vague error.
      const problems = [];
      if (logoInput.files?.[0]) {
        try {
          await Data.uploadPlatformSchoolLogo(schoolId, logoInput.files[0]);
        } catch (logoError) {
          problems.push(`the logo could not be uploaded (${logoError.message || 'unknown error'})`);
        }
      }
      try {
        await Data.refreshPlatformSchools();
        renderSchoolDirectory();
      } catch (refreshError) {
        problems.push(`the directory could not be refreshed (${refreshError.message || 'unknown error'})`);
      }
      if (problems.length) {
        showFormMessage(feedback, `School settings and groups were saved, but ${problems.join('; ')}. You can retry from this form.`, 'error');
        return;
      }
      closeSchoolEditor();
    } catch (error) {
      showFormMessage(feedback, error.message || 'Could not save school changes.', 'error');
    } finally {
      submit.disabled = false;
      submit.textContent = 'Save school changes';
    }
  });
}

function renderTierEditor(host, schoolId, details, plans) {
  const currentCode = details.plan_code || '';
  const currentPlan = plans.find(plan => plan.code === currentCode);
  const currentLabel = currentPlan?.name || details.plan_name || details.plan_code || 'No active plan';
  const planCards = tierCards(plans, currentCode);
  host.innerHTML = `<div class="owner-editor-heading">
      <div><button type="button" class="text-button" data-school-editor-back>← All schools</button>
        <p class="eyebrow">Subscription tier</p><h2>${esc(details.name)}</h2>
        <p class="subcopy">Change this school’s plan. The new price applies immediately.</p></div>
      <span class="owner-school-status-badge">${esc(details.subscription_status || 'no subscription')}</span>
    </div>
    <form id="owner-tier-edit-form" class="owner-school-edit-form">
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>Current subscription</h3><p>The tier currently attached to this school.</p></div></div>
        <p class="owner-admin-note"><strong>${esc(currentLabel)}</strong> · ${money(details.price_per_student_per_term, currentPlan?.currency)} per student / term · ${esc(details.subscription_status || 'no subscription')}</p>
      </section>
      <section class="owner-onboarding-section"><div class="owner-section-heading"><div><h3>Choose a new tier</h3><p>Select an available plan, then save to update this school.</p></div></div>
        <fieldset class="owner-tier-fieldset"><legend class="sr-only">Subscription tier</legend><div class="owner-tier-options">${planCards || '<span class="muted-cell">No available plans found.</span>'}</div></fieldset>
      </section>
      <div id="owner-tier-edit-feedback" class="form-feedback" role="status" aria-live="polite" hidden></div>
      <div class="owner-school-edit-actions"><button type="button" class="btn-sm-save" data-school-editor-back>Cancel</button><button type="submit" class="btn-primary" ${plans.length ? '' : 'disabled'}>Save tier</button></div>
    </form>`;

  host.querySelectorAll('[data-school-editor-back]').forEach(button => button.addEventListener('click', closeSchoolEditor));
  const form = host.querySelector('#owner-tier-edit-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const feedback = $('owner-tier-edit-feedback');
    feedback.hidden = true;
    const selectedCode = form.querySelector('input[name="planCode"]:checked')?.value;
    if (!selectedCode) {
      showFormMessage(feedback, 'Choose a subscription tier.', 'error');
      return;
    }
    const selectedPlan = plans.find(plan => plan.code === selectedCode);
    if (selectedCode === currentCode) {
      closeSchoolEditor();
      return;
    }
    if (!window.confirm(`Change ${details.name} to ${selectedPlan?.name || selectedCode}? The new price applies immediately.`)) return;

    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    submit.textContent = 'Saving tier…';
    const groupNames = (details.groups || []).map(group => group.name).filter(Boolean);
    try {
      await Data.updatePlatformSchool({
        schoolId,
        name: details.name,
        status: details.status,
        primaryColor: details.primary_color || '#254c46',
        planCode: selectedCode,
        // Billing fields are hidden in the owner UI; normalise legacy terms so
        // saving a tier cannot fail the RPC's 1–3 billing check.
        prepaidTerms: [1, 2, 3].includes(Number(details.prepaid_terms)) ? Number(details.prepaid_terms) : 1,
        discountPercent: Math.min(100, Math.max(0, Number(details.discount_percent) || 0)),
        groupNames
      });
      await Data.refreshPlatformSchools();
      renderSchoolDirectory();
      closeSchoolEditor();
    } catch (error) {
      showFormMessage(feedback, error.message || 'Could not change this school’s tier.', 'error');
    } finally {
      submit.disabled = false;
      submit.textContent = 'Save tier';
    }
  });
}

function wireOnboarding() {
  const form = $('owner-onboarding-form');
  const feedback = $('owner-onboarding-feedback');
  const success = $('owner-onboarding-success');
  const tiers = $('owner-tier-options');
  const addons = $('owner-standard-addons');
  const addonCount = $('owner-addons-count');
  const addonHint = $('owner-addons-hint');
  success.hidden = true;
  feedback.hidden = true;
  tiers.innerHTML = '<span class="muted-cell">Loading tiers…</span>';
  tiers.setAttribute('aria-busy', 'true');
  let availablePlans = [];

  function addonBoxes() {
    return [...form.querySelectorAll('input[name="addonFeature"]')];
  }

  function selectedPlan() {
    const code = form.querySelector('input[name="planCode"]:checked')?.value;
    return availablePlans.find(plan => plan.code === code) || null;
  }

  // The add-on selector belongs to the standard tier only. Keeping the
  // native inputs in the DOM makes the whole flow keyboard and screen-reader
  // usable; CSS only replaces their visual chrome.
  function syncAddons() {
    const standard = isStandardPlan(selectedPlan());
    if (addons) addons.hidden = !standard;
    const boxes = addonBoxes();
    const chosen = boxes.filter(box => box.checked);
    boxes.forEach(box => { box.disabled = chosen.length >= MAX_ADDONS && !box.checked; });
    if (addonCount) addonCount.textContent = `${chosen.length} of ${MAX_ADDONS} selected`;
    if (addonHint) {
      addonHint.textContent = chosen.length >= MAX_ADDONS
        ? `${MAX_ADDONS} features selected. Deselect one to swap a feature.`
        : 'Optional. Choose one or two; deselect one to swap a feature.';
    }
  }

  if (addons) {
    addons.onchange = event => {
      if (event.target?.name === 'addonFeature') syncAddons();
    };
  }

  const groupHost = $('owner-onboarding-group-options');
  const groupSuggestions = $('owner-onboarding-group-suggestions');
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

  // Existing school groups can be selected for the new school.
  Data.platformSchoolGroups().then(names => {
    const groups = Array.isArray(names) ? names : [];
    if (groupHost) {
      groupHost.setAttribute('aria-busy', 'false');
      groupHost.innerHTML = groups.length
        ? groups.map(name => `<label><input type="checkbox" name="knownGroup" value="${esc(name)}"><span>${esc(name)}</span></label>`).join('')
        : '<span class="muted-cell">No groups yet. Add one below.</span>';
    }
    if (groupSuggestions) {
      groupSuggestions.innerHTML = groups.map(name => `<option value="${esc(name)}">`).join('');
    }
  }).catch(() => {
    if (groupHost) {
      groupHost.setAttribute('aria-busy', 'false');
      groupHost.innerHTML = '<span class="muted-cell">Groups could not be loaded. You can type group names below.</span>';
    }
  });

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
    syncAddons();
    tiers.onchange = () => {
      updatePriceHint(availablePlans);
      syncAddons();
    };
  }).catch(error => {
    tiers.setAttribute('aria-busy', 'false');
    tiers.innerHTML = '<span class="muted-cell">Subscription tiers are unavailable. The database setup needs attention.</span>';
    if (addons) addons.hidden = true;
    submit.disabled = true;
    const detail = String(error?.message || '');
    const missingRpc = /platform_available_plans|PGRST202|schema cache|could not find the function/i.test(detail);
    showFormMessage(feedback, missingRpc
      ? 'Could not load plans: public.platform_available_plans() is missing or not visible in this project’s API schema cache. Apply the platform onboarding migrations (latest: 20261127120000_premium_gate_tiering.sql), then reload the API schema cache. No school was created.'
      : 'Could not load subscription tiers. Check your SaaS-owner sign-in and database connection, then try again.', 'error');
  });
  form.onsubmit = async event => {
    event.preventDefault();
    feedback.hidden = true;
    success.hidden = true;
    const fields = new FormData(form);
    const selectedGroups = [...form.querySelectorAll('input[name="knownGroup"]:checked')].map(input => input.value);
    const newGroups = String(fields.get('newGroups') || '').split(',').map(name => name.trim()).filter(Boolean);
    const values = {
      organizationName: String(fields.get('organizationName') || '').trim(),
      schoolName: String(fields.get('schoolName') || '').trim(),
      adminName: String(fields.get('adminName') || '').trim(),
      adminEmail: String(fields.get('adminEmail') || '').trim().toLowerCase(),
      schoolOwnerName: String(fields.get('schoolOwnerName') || '').trim(),
      schoolOwnerEmail: String(fields.get('schoolOwnerEmail') || '').trim().toLowerCase(),
      groupOwnerName: String(fields.get('groupOwnerName') || '').trim(),
      groupOwnerEmail: String(fields.get('groupOwnerEmail') || '').trim().toLowerCase(),
      planCode: String(fields.get('planCode') || ''),
      primaryColor: selectedSwatchColor(),
      groupNames: [...new Set([...selectedGroups, ...newGroups])]
    };
    const ownerPairs = [
      ['School Owner', values.schoolOwnerName, values.schoolOwnerEmail],
      ['School Group Owner', values.groupOwnerName, values.groupOwnerEmail]
    ];
    const incompleteOwner = ownerPairs.find(([, name, email]) => !!name !== !!email);
    if (incompleteOwner) {
      showFormMessage(feedback, `Enter both the full name and email for the ${incompleteOwner[0]} account, or leave both blank.`, 'error');
      return;
    }
    const inviteAccounts = [
      { name: values.adminName, email: values.adminEmail, label: 'School administrator' },
      ...(values.schoolOwnerEmail ? [{ name: values.schoolOwnerName, email: values.schoolOwnerEmail, label: 'School Owner' }] : []),
      ...(values.groupOwnerEmail ? [{ name: values.groupOwnerName, email: values.groupOwnerEmail, label: 'School Group Owner' }] : [])
    ];
    const chosenPlan = availablePlans.find(plan => plan.code === values.planCode);
    const addonFeatures = isStandardPlan(chosenPlan)
      ? [...form.querySelectorAll('input[name="addonFeature"]:checked')].map(input => input.value).slice(0, MAX_ADDONS)
      : [];
    values.enabledFeatures = addonFeatures;
    const logoFile = logoInput?.files?.[0] || null;
    submit.disabled = true;
    submit.textContent = 'Creating school…';
    try {
      const created = await Data.onboardPlatformSchool(values);
      let addonMessage = '';
      if (addonFeatures.length) {
        submit.textContent = 'Applying school features…';
        try {
          await Data.setPlatformSchoolFeatures(created.school_id, addonFeatures);
          const names = addonFeatures.map(key => ADDON_LABELS[key] || key);
          addonMessage = `<span class="owner-addon-result success-note">Premium add-ons: ${esc(names.join(', '))}.</span>`;
        } catch (addonError) {
          addonMessage = `<span class="owner-addon-result warn-note">School created, but its premium add-ons could not be applied: ${esc(addonError.message)}. Ask your platform administrator to check the add-on setup.</span>`;
        }
      }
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
        ${values.groupNames.length ? `<span>Groups: ${esc(values.groupNames.join(', '))}</span>` : ''}
        <span>Academic year, terms, classes, subjects, grading and configuration created.</span>
        ${inviteAccounts.map(account =>
          `<span>${esc(account.label)}: ${esc(account.name)} · ${esc(account.email)}</span>`
        ).join('')}
        ${addonMessage}
        ${logoMessage}
        <span id="owner-invite-status" class="owner-invite-next">Sending invitation emails…</span>
        ${refreshMessage}
        <small>School ID: ${esc(created.school_id)}</small>`;
      success.hidden = false;

      // Auto-send sign-in invitations for every account created in onboarding.
      const inviteLines = [];
      for (const account of inviteAccounts) {
        try {
          const inviteResult = await Data.inviteSchoolAdmin({
            email: account.email,
            name:  account.name,
            redirectTo: window.location.origin
          });
          inviteLines.push(inviteResult.status === 'already_linked'
            ? `${esc(account.email)} (${esc(account.label)}) already has an active account — they can sign in now.`
            : inviteResult.status === 'linked_existing'
            ? `An existing account was linked to ${esc(account.email)} (${esc(account.label)}).`
            : `✓ Invitation email sent to <strong>${esc(account.email)}</strong> (${esc(account.label)}).`);
        } catch (inviteErr) {
          inviteLines.push(`Invite for ${esc(account.email)} (${esc(account.label)}) could not be sent: ${esc(inviteErr.message)}. Invite them from Supabase → Authentication → Users.`);
        }
      }
      const failedInvites = inviteLines.filter(line => line.startsWith('Invite for'));
      const inviteStatus = $('owner-invite-status');
      if (inviteStatus) {
        inviteStatus.innerHTML = inviteLines.join('<br>');
        inviteStatus.className = `owner-invite-next ${failedInvites.length ? 'warn-note' : 'success-note'}`;
      }
      form.reset();
      clearLogoSelection();
      const selectedRadio = [...form.querySelectorAll('input[name="planCode"]')].find(input => input.value === values.planCode);
      if (selectedRadio) selectedRadio.checked = true;
      updatePriceHint(availablePlans);
      syncAddons();
    } catch (error) {
      showFormMessage(feedback, error.message || 'Could not finish school setup. Check the school, administrator, and tier details.', 'error');
    } finally {
      submit.disabled = !availablePlans.length;
      submit.textContent = 'Create school and accounts';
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

// ============================================================
//  Happy Man Academy — Dynamic grading configuration (admin)
//
//  Per school-level (JSS / SSS) assessment components with custom max
//  scores. The calculation rule is enforced by grading_compute() in the
//  database (see 20261026000000_platform_modules.sql): direct sum when
//  the total max is 100, average over active components when it exceeds 100.
// ============================================================

import { Data } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import { $, $all, esc, toast } from '../utils.js';
import { isAdmin } from '../auth.js';

let _gsStructures = {};   // level -> [{ key, label, max }]
let _gsLoaded = false;

const DEFAULT_COMPONENTS = () => [
  { key: 'ca1',  label: 'Mid-term',       max: 20, target: 'midterm' },
  { key: 'ca2',  label: 'Second-half CA', max: 20, target: 'test' },
  { key: 'exam', label: 'Exam',           max: 60, target: 'exam' }
];

function normaliseComponent(component) {
  const target = Data.scoreFieldForComponent(component) || 'test';
  const parts = Array.isArray(component.parts)
    ? component.parts.map((part, index) => ({
        key: String(part.key || `test${index + 1}`).trim() || `test${index + 1}`,
        label: String(part.label || `Test ${index + 1}`).trim() || `Test ${index + 1}`,
        max: Math.max(0, Number(part.max) || 0)
      }))
    : [];
  return { ...component, target, parts };
}

function midtermComponent() {
  return (_gsStructures[$('gs-level').value] || [])
    .find(component => component.target === 'midterm') || null;
}

export async function renderAdminGrading() {
  if (!isAdmin(getCurrentUser())) return;
  const levelSel = $('gs-level');
  if (!_gsLoaded) {
    try {
      const rows = await Data.gradingStructures();
      _gsStructures = {};
      for (const r of (rows || [])) {
        _gsStructures[r.school_level] = Array.isArray(r.components)
          ? r.components.map(normaliseComponent)
          : [];
      }
    } catch (e) {
      toast(e.message || 'Could not load grading configuration.', 'error');
    }
    _gsLoaded = true;
  }
  if (!_gsStructures[levelSel.value]) _gsStructures[levelSel.value] = DEFAULT_COMPONENTS().map(normaliseComponent);
  drawGrading();

  levelSel.onchange = () => {
    if (!_gsStructures[levelSel.value]) _gsStructures[levelSel.value] = DEFAULT_COMPONENTS().map(normaliseComponent);
    drawGrading();
  };
  $('gs-add').onclick = () => {
    _gsStructures[levelSel.value].push({ key: '', label: '', max: 0, target: 'test' });
    drawGrading();
  };
  $('gs-add-part').onclick = () => {
    const midterm = midtermComponent();
    if (!midterm) return;
    midterm.parts = Array.isArray(midterm.parts) ? midterm.parts : [];
    const index = midterm.parts.length + 1;
    midterm.parts.push({ key: `test${index}`, label: `Test ${index}`, max: 0 });
    drawGrading();
  };
  $('gs-save').onclick = saveGrading;
}

function drawGrading() {
  const level = $('gs-level').value;
  const comps = _gsStructures[level] || [];
  $('gs-components').innerHTML = comps.map((c, i) => `<tr>
    <td><input class="gs-label" data-i="${i}" value="${esc(c.label || '')}" placeholder="Label"></td>
    <td><input class="gs-key"   data-i="${i}" value="${esc(c.key || '')}" placeholder="key"></td>
    <td><select class="gs-target" data-i="${i}">
      <option value="midterm"${c.target === 'midterm' ? ' selected' : ''}>Mid-term</option>
      <option value="test"${c.target === 'test' ? ' selected' : ''}>Second-half CA</option>
      <option value="exam"${c.target === 'exam' ? ' selected' : ''}>Exam</option>
    </select></td>
    <td><input class="gs-max"    data-i="${i}" type="number" min="0" value="${Number(c.max || 0)}" placeholder="0"></td>
    <td><button class="text-button gs-del" data-i="${i}" type="button">Remove</button></td>
  </tr>`).join('');

  $all('.gs-del').forEach(b => b.onclick = () => {
    comps.splice(Number(b.dataset.i), 1);
    drawGrading();
  });
  $all('.gs-target').forEach(sel => sel.onchange = () => {
    comps[Number(sel.dataset.i)].target = sel.value;
    drawGrading();
  });
  $all('.gs-label').forEach(inp => inp.oninput = () => { comps[Number(inp.dataset.i)].label = inp.value; });
  $all('.gs-key').forEach(inp => inp.oninput = () => { comps[Number(inp.dataset.i)].key = inp.value; });
  $all('.gs-max').forEach(inp => inp.oninput = () => {
    comps[Number(inp.dataset.i)].max = Number(inp.value) || 0;
    updateGradingTotal();
    drawParts();
  });
  updateGradingTotal();
  drawParts();
}

function drawParts() {
  const panel = $('gs-midterm-parts-panel');
  if (!panel) return;
  const midterm = midtermComponent();
  if (!midterm) { panel.hidden = true; return; }
  panel.hidden = false;
  if (!Array.isArray(midterm.parts)) midterm.parts = [];
  const parts = midterm.parts;
  $('gs-parts').innerHTML = parts.length ? parts.map((part, i) => `<tr>
    <td><input class="gsp-label" data-i="${i}" value="${esc(part.label || '')}" placeholder="Test label"></td>
    <td><input class="gsp-key" data-i="${i}" value="${esc(part.key || '')}" placeholder="key"></td>
    <td><input class="gsp-max" data-i="${i}" type="number" min="0" value="${Number(part.max || 0)}" placeholder="0"></td>
    <td><button class="text-button gsp-del" data-i="${i}" type="button">Remove</button></td>
  </tr>`).join('') : '<tr><td colspan="4" class="muted-cell">No tests yet. Add Test 1 and Test 2 (or three tests) to split the mid-term into parts.</td></tr>';

  $all('.gsp-del').forEach(b => b.onclick = () => {
    parts.splice(Number(b.dataset.i), 1);
    drawGrading();
  });
  $all('.gsp-label').forEach(inp => inp.oninput = () => { parts[Number(inp.dataset.i)].label = inp.value; });
  $all('.gsp-key').forEach(inp => inp.oninput = () => { parts[Number(inp.dataset.i)].key = inp.value; });
  $all('.gsp-max').forEach(inp => inp.oninput = () => {
    parts[Number(inp.dataset.i)].max = Math.max(0, Number(inp.value) || 0);
    updatePartsHint();
  });

  updatePartsHint();
}

function updatePartsHint() {
  const midterm = midtermComponent();
  if (!midterm) return;
  const parts = Array.isArray(midterm.parts) ? midterm.parts : [];
  const partsTotal = parts.reduce((sum, part) => sum + (Number(part.max) || 0), 0);
  const midtermMax = Number(midterm.max) || 0;
  let hint = `Parts total ${partsTotal}. Mid-term max ${midtermMax}. Blanks count as 0 when teachers enter scores.`;
  if (partsTotal && midtermMax && partsTotal !== midtermMax) {
    hint += ' The part maxima do not add up to the mid-term max; the mid-term total is still the sum of the tests.';
  }
  $('gs-parts-hint').textContent = hint;
}

function updateGradingTotal() {
  const comps = _gsStructures[$('gs-level').value] || [];
  const total = comps.reduce((sum, c) => sum + (Number(c.max) || 0), 0);
  $('gs-total').textContent = `Total max: ${total}`;
  $('gs-rule').textContent =
    total === 100 ? 'Rule: direct sum of component scores (total max = 100).'
    : total > 100 ? `Rule: average over ${comps.length} active components (total max ${total} > 100). Mid-term is included.`
    : total > 0  ? `Rule: scale scores to 100 (total max ${total}).`
    : 'Add components to see the calculation rule.';
}

async function saveGrading() {
  const level = $('gs-level').value;
  const comps = (_gsStructures[level] || [])
    .map(c => {
      const target = Data.scoreFieldForComponent(c) || 'test';
      const payload = {
        key: (c.key || '').trim(),
        label: (c.label || '').trim(),
        max: Number(c.max) || 0,
        target
      };
      if (target === 'midterm') {
        payload.parts = (Array.isArray(c.parts) ? c.parts : [])
          .map((part, index) => ({
            key: String(part.key || `test${index + 1}`).trim() || `test${index + 1}`,
            label: String(part.label || `Test ${index + 1}`).trim() || `Test ${index + 1}`,
            max: Math.max(0, Number(part.max) || 0)
          }))
          .filter(part => part.max > 0);
      }
      return payload;
    })
    .filter(c => c.label || c.max > 0);
  if (!comps.length) { toast('Add at least one component.', 'error'); return; }

  const targets = comps.map(component => component.target);
  if (new Set(targets).size !== targets.length) {
    toast('Each assessment must store its score in a different field. Choose one destination each for Mid-term, Second-half CA, and Exam.', 'error');
    return;
  }

  const midterm = comps.find(c => c.target === 'midterm');
  if (midterm?.parts?.length) {
    const keys = midterm.parts.map(part => part.key);
    if (new Set(keys).size !== keys.length) {
      toast('Each mid-term test needs a unique key.', 'error');
      return;
    }
  }

  const btn = $('gs-save');
  btn.disabled = true; btn.textContent = 'Saving…';
  const fb = $('gs-feedback'); fb.hidden = true;
  try {
    await Data.saveGradingStructure(level, comps);
    _gsStructures[level] = comps.map(normaliseComponent);
    toast('Grading configuration saved.', 'success');
    drawGrading();
  } catch (e) {
    fb.hidden = false; fb.textContent = e.message || 'Could not save.';
    fb.classList.add('error');
    toast(e.message || 'Could not save.', 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Save configuration';
  }
}

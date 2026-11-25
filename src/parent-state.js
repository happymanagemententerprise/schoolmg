// ============================================================
//  Parent portal — child selection and access helpers
//
//  A parent can have several linked children. Remember the last chosen
//  child per account, always validate it against the live link list, and
//  give every parent-facing report action the same ownership check.
// ============================================================

const storageKey = user => `happy-parent-child:${user?.id || 'guest'}`;

export function linkedChildIds(user) {
  return [...new Set((user?.childIds || []).map(String))];
}

export function currentChildId(user, fallback = null) {
  const ids = linkedChildIds(user);
  if (!ids.length) return fallback;
  let saved = null;
  try { saved = sessionStorage.getItem(storageKey(user)); } catch { /* storage can be disabled */ }
  return ids.includes(String(saved)) ? String(saved) : (ids.includes(String(fallback)) ? String(fallback) : ids[0]);
}

export function rememberChild(user, studentId) {
  const ids = linkedChildIds(user);
  if (!ids.includes(String(studentId))) return false;
  try { sessionStorage.setItem(storageKey(user), String(studentId)); } catch { /* storage can be disabled */ }
  return true;
}

export function assertParentChild(user, studentId) {
  if (user?.role !== 'Parent') return true;
  return linkedChildIds(user).includes(String(studentId));
}

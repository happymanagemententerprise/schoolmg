// ============================================================
//  Happy Man Academy — Previous Session Cache
//
//  Lazy-fetch + LRU cache (max 50 entries) for previous-session
//  grade and attendance data.  Reuses the app's single Supabase client so the
//  signed-in session, tenant scoping and demo shim all stay in one place.
// ============================================================

import { Data } from './index.js';

// Previous-session tables are tenant-scoped to authenticated users. The shared
// client is the one that performs sign-in, so it already carries the active
// JWT; calling getSession() also hydrates it after a page reload. Building a
// separate client here would create a second GoTrueAuthClient and trigger the
// "Multiple GoTrueClient instances detected" warning.
async function _sb() {
  const client = Data.supabaseClient?.();
  if (!client) throw new Error('[prevSessionCache] Supabase client is not ready.');
  await client.auth.getSession();
  return client;
}

// The terms table stores human labels ("1st Term"), not a numeric term column.
// Derive 1/2/3 so published results line up with the student report layout.
function termNumberFromName(name) {
  const match = String(name || '').match(/\b(1st|2nd|3rd|first|second|third|1|2|3)\b/i);
  if (!match) return null;
  const token = match[0].toLowerCase();
  if (token === '1st' || token === 'first' || token === '1') return 1;
  if (token === '2nd' || token === 'second' || token === '2') return 2;
  if (token === '3rd' || token === 'third' || token === '3') return 3;
  return null;
}

// ── LRU cache ────────────────────────────────────────────────
// Map preserves insertion order.  Oldest entry = first key.
const MAX_ENTRIES = 50;
const _cache = new Map();
const _pending = new Map();
let _generation = 0;

function _cacheSet(key, value, generation = _generation) {
  if (generation !== _generation) return;
  // Move to end (newest) on re-insert
  if (_cache.has(key)) _cache.delete(key);
  // Evict oldest entry when at capacity
  if (_cache.size >= MAX_ENTRIES) {
    _cache.delete(_cache.keys().next().value);
  }
  _cache.set(key, value);
}

function _cacheGet(key) {
  if (!_cache.has(key)) return null;
  const value = _cache.get(key);
  // Move to end (LRU: re-insert to mark as recently used)
  _cache.delete(key);
  _cache.set(key, value);
  return value;
}

function _cachedRead(key, read) {
  const cached = _cacheGet(key);
  if (cached) return Promise.resolve(cached);
  if (_pending.has(key)) return _pending.get(key);
  const generation = _generation;
  const request = read().then(value => {
    _cacheSet(key, value, generation);
    return value;
  }).finally(() => {
    if (_pending.get(key) === request) _pending.delete(key);
  });
  _pending.set(key, request);
  return request;
}

// ── Exports ──────────────────────────────────────────────────

/**
 * Returns closed previous sessions with at least one published final-term
 * grade row for the given student.
 *
 * @param {string|number} studentId
 * @returns {Promise<Array>}  session rows from the sessions table
 */
export async function getSessionsWithData(studentId) {
  return _cachedRead(`sessions:${studentId}`, () => _getSessionsWithData(studentId));
}

async function _getSessionsWithData(studentId) {
  const sb = await _sb();
  // Fetch all closed, non-current sessions
  const { data: sessions, error: sessErr } = await sb
    .from('sessions')
    .select('id,name,is_closed,created_at')
    .eq('is_current', false)
    .eq('is_closed', true)
    .order('created_at', { ascending: false });

  if (sessErr) throw new Error('[prevSessionCache] getSessionsWithData sessions: ' + sessErr.message);
  if (!sessions || sessions.length === 0) return [];

  // Only published final term results are visible for a past session. A session
  // with just mid-term marks never appears in the selector.
  const { data: terms, error: termErr } = await sb.from('terms')
    .select('id,session_id,name,results_published')
    .in('session_id', sessions.map(session => session.id))
    .eq('results_published', true);
  if (termErr) throw new Error('[prevSessionCache] getSessionsWithData terms: ' + termErr.message);
  const published = (terms || []).filter(term => termNumberFromName(term.name));
  if (!published.length) return [];
  const usedTerms = new Set();
  for (let offset = 0; ; offset += 500) {
    const result = await sb.from('grades').select('term_id')
      .in('term_id', published.map(term => term.id)).eq('student_id', studentId)
      .order('id').range(offset, offset + 499);
    if (offset && result.status === 416) break;
    if (result.error) throw new Error('[prevSessionCache] getSessionsWithData grades: ' + result.error.message);
    const grades = result.data || [];
    grades.forEach(grade => usedTerms.add(String(grade.term_id)));
    if (grades.length < 500) break;
  }
  const usedSessions = new Set(published.filter(term => usedTerms.has(String(term.id))).map(term => String(term.session_id)));
  return sessions.filter(session => usedSessions.has(String(session.id)))
    .map(session => ({ ...session, isClosed: session.is_closed }));
}

/**
 * Fetches full grade + attendance data for one (student, session) pair.
 * Results are cached; a second call for the same pair reads from cache.
 *
 * Returned shape:
 * {
 *   terms:           Array   — raw term rows for the session
 *   publishedTerms:  Array   — term numbers with published final results
 *   gradesByTerm:    Object  — { [termNumber]: [{subject_id, test, exam}] }
 *   attendanceByTerm:Object  — { [termNumber]: { W<week>: days_present } }
 *   fetchedAt:       number  — Date.now() at fetch time
 * }
 *
 * @param {string|number} studentId
 * @param {string|number} sessionId
 * @returns {Promise<Object>}
 */
export async function fetchPrevSession(studentId, sessionId) {
  return _cachedRead(`report:${studentId}:${sessionId}`, () => _fetchPrevSession(studentId, sessionId));
}

async function _fetchPrevSession(studentId, sessionId) {
  const sb = await _sb();

  // ── 1. Fetch terms for this session ────────────────────────
  const { data: terms, error: termErr } = await sb
    .from('terms')
    .select('id,name,results_published')
    .eq('session_id', sessionId);

  if (termErr) throw new Error('[prevSessionCache] fetchPrevSession terms: ' + termErr.message);
  if (!terms || terms.length === 0) {
    const empty = { terms: [], publishedTerms: [], gradesByTerm: {}, attendanceByTerm: {}, fetchedAt: Date.now() };
    return empty;
  }

  const termIds = terms.map(t => t.id);

  // Build lookups from term id → term number and published-flag.
  const termNumberById = {};
  const publishedTermIds = new Set();
  const publishedTerms = [];
  for (const t of terms) {
    const num = termNumberFromName(t.name);
    termNumberById[t.id] = num;
    if (t.results_published && num) {
      publishedTermIds.add(String(t.id));
      publishedTerms.push(num);
    }
  }

  // ── 2. Fetch grades ─────────────────────────────────────────
  const { data: grades, error: gradeErr } = await sb
    .from('grades')
    .select('term_id,subject_id,midterm_score,ca_score,exam_score')
    .in('term_id', termIds)
    .eq('student_id', studentId);

  if (gradeErr) throw new Error('[prevSessionCache] fetchPrevSession grades: ' + gradeErr.message);

  // ── 3. Fetch attendance ─────────────────────────────────────
  const { data: attendance, error: attErr } = await sb
    .from('attendance_weekly')
    .select('term_id,week_number,days_present')
    .in('term_id', termIds)
    .eq('student_id', studentId);

  if (attErr) throw new Error('[prevSessionCache] fetchPrevSession attendance: ' + attErr.message);

  // ── 4. Build gradesByTerm keyed by term number (1/2/3) ──────
  // Unpublished terms are skipped: a past session shows final published
  // term results only, never mid-term-only or draft marks.
  const gradesByTerm = {};
  for (const g of grades || []) {
    if (!publishedTermIds.has(String(g.term_id))) continue;
    const termNum = termNumberById[g.term_id];
    if (termNum == null) continue;
    if (!gradesByTerm[termNum]) gradesByTerm[termNum] = [];
    gradesByTerm[termNum].push({
      subject_id: g.subject_id,
      midterm: g.midterm_score == null ? null : Number(g.midterm_score),
      test: Number(g.ca_score) || 0,
      exam: Number(g.exam_score) || 0
    });
  }

  // ── 5. Build attendanceByTerm keyed by term number (1/2/3) ──
  const attendanceByTerm = {};
  for (const a of attendance || []) {
    if (!publishedTermIds.has(String(a.term_id))) continue;
    const termNum = termNumberById[a.term_id];
    if (termNum == null) continue;
    if (!attendanceByTerm[termNum]) attendanceByTerm[termNum] = {};
    attendanceByTerm[termNum][`W${a.week_number}`] = a.days_present;
  }

  // ── 6. Cache and return ─────────────────────────────────────
  const payload = {
    terms,
    publishedTerms: [...new Set(publishedTerms)].sort(),
    gradesByTerm,
    attendanceByTerm,
    fetchedAt: Date.now()
  };
  return payload;
}

/**
 * Clears the entire in-memory cache.
 * Should be called on logout so stale data is never served to the
 * next user that logs in on the same browser session.
 */
export function clearPrevSessionCache() {
  _generation++;
  _cache.clear();
  _pending.clear();
}

// ============================================================
//  Happy Man Academy — Previous Session Cache
//
//  Lazy-fetch + LRU cache (max 50 entries) for previous-session
//  grade and attendance data.  Uses a short-lived Supabase client
//  with the signed-in user's token so RLS tenant scoping applies.
// ============================================================

import { createClient } from '@supabase/supabase-js';
import { Data } from './index.js';

const supabaseUrl = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_URL) || 'https://erlhyrswcqpqpqzbgmgb.supabase.co';
const supabaseAnonKey = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_ANON_KEY) || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVybGh5cnN3Y3FwcXBxemJnbWdiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA0MzczNzQsImV4cCI6MjEwNjAxMzM3NH0.64Swd6hsUE0h3jzpmJFbq1z4aTTey4YoTxuxlJV0pUc';

const _anon = createClient(supabaseUrl, supabaseAnonKey);

// Previous-session tables are tenant-scoped to authenticated users. Reuse the
// signed-in user's access token so RLS can expose only that user's school.
async function _sb() {
  const token = await Data.getAccessToken?.();
  if (!token) return _anon;
  return createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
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

function _cacheSet(key, value) {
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

// ── Exports ──────────────────────────────────────────────────

/**
 * Returns closed previous sessions with at least one published final-term
 * grade row for the given student.
 *
 * @param {string|number} studentId
 * @returns {Promise<Array>}  session rows from the sessions table
 */
export async function getSessionsWithData(studentId) {
  const sb = await _sb();
  // Fetch all closed, non-current sessions
  const { data: sessions, error: sessErr } = await sb
    .from('sessions')
    .select('*')
    .eq('is_current', false)
    .eq('is_closed', true)
    .order('created_at', { ascending: false });

  if (sessErr) throw new Error('[prevSessionCache] getSessionsWithData sessions: ' + sessErr.message);
  if (!sessions || sessions.length === 0) return [];

  // Only published final term results are visible for a past session. A session
  // with just mid-term marks never appears in the selector.
  const result = [];
  for (const session of sessions) {
    const { data: terms, error: termErr } = await sb
      .from('terms')
      .select('id,name,results_published')
      .eq('session_id', session.id);

    if (termErr) throw new Error('[prevSessionCache] getSessionsWithData terms: ' + termErr.message);
    const publishedTermIds = (terms || [])
      .filter(t => t.results_published && termNumberFromName(t.name))
      .map(t => t.id);
    if (!publishedTermIds.length) continue;

    const { count, error: gradeErr } = await sb
      .from('grades')
      .select('id', { count: 'exact', head: true })
      .in('term_id', publishedTermIds)
      .eq('student_id', studentId);

    if (gradeErr) throw new Error('[prevSessionCache] getSessionsWithData grades count: ' + gradeErr.message);

    if (count && count > 0) result.push(session);
  }

  return result;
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
  const cacheKey = `${studentId}:${sessionId}`;

  // Cache hit — return immediately
  const cached = _cacheGet(cacheKey);
  if (cached) return cached;

  const sb = await _sb();

  // ── 1. Fetch terms for this session ────────────────────────
  const { data: terms, error: termErr } = await sb
    .from('terms')
    .select('id,name,results_published')
    .eq('session_id', sessionId);

  if (termErr) throw new Error('[prevSessionCache] fetchPrevSession terms: ' + termErr.message);
  if (!terms || terms.length === 0) {
    const empty = { terms: [], publishedTerms: [], gradesByTerm: {}, attendanceByTerm: {}, fetchedAt: Date.now() };
    _cacheSet(cacheKey, empty);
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
    .select('*')
    .in('term_id', termIds)
    .eq('student_id', studentId);

  if (gradeErr) throw new Error('[prevSessionCache] fetchPrevSession grades: ' + gradeErr.message);

  // ── 3. Fetch attendance ─────────────────────────────────────
  const { data: attendance, error: attErr } = await sb
    .from('attendance_weekly')
    .select('*')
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
  _cacheSet(cacheKey, payload);
  return payload;
}

/**
 * Clears the entire in-memory cache.
 * Should be called on logout so stale data is never served to the
 * next user that logs in on the same browser session.
 */
export function clearPrevSessionCache() {
  _cache.clear();
}

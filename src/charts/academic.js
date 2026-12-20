import { Data, Academic } from '../data/index.js';

// Only show independently stored values. A mid-term breakdown replaces its
// aggregate in the comparison so the same mark is never shown twice.
export function assessmentPoints(studentId, subjectId, term) {
  const student = Data.student(studentId);
  const level = Data.cls(student?.classId)?.level;
  const entry = Data.studentScores(studentId)[subjectId]?.[term];
  if (!entry) return [];
  const seen = new Set();
  return Data.gradingComponentsForLevel(level).flatMap(component => {
    const field = Data.scoreFieldForComponent(component);
    if (!field || seen.has(field)) return [];
    seen.add(field);
    // Legacy zero defaults do not establish that a mark was submitted.
    if (entry[field] == null || (Number(entry[field]) === 0 && !entry.locks?.[field] && !(field === 'midterm' && entry.parts))) return [];
    const parts = field === 'midterm' && Array.isArray(component.parts) ? component.parts : [];
    const values = parts.length && entry.parts
      ? parts.map(part => ({ label: part.label, score: entry.parts[part.key], max: Number(part.max) }))
      : [{ label: component.label, score: entry[field], max: Number(component.max) }];
    return values.filter(v => v.score != null && v.max > 0).map(v => ({
      label: v.label, value: Math.round(Number(v.score) / v.max * 1000) / 10,
      detail: `${v.score} of ${v.max} marks`
    }));
  });
}

export function teacherPerformance(pairs, classId, term, passMark) {
  const subjects = new Map();
  const all = [];
  const seen = new Set();
  pairs.filter(pair => !classId || String(pair.classId) === String(classId)).forEach(pair => {
    const key = `${pair.classId}:${pair.subjectId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const values = Data.studentsByClass(pair.classId)
      .map(student => Academic.subjectScore(student.id, pair.subjectId, term))
      .filter(value => value !== null && Number.isFinite(value));
    if (!values.length) return;
    const subject = subjects.get(pair.subjectId) || { label: pair.subject.name, values: [] };
    subject.values.push(...values);
    subjects.set(pair.subjectId, subject);
    all.push(...values);
  });
  const rows = [...subjects.values()];
  const averages = rows.map(({ label, values }) => ({ label,
    value: Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10,
    detail: `${values.length} scored entries` }));
  const passes = rows.map(({ label, values }) => {
    const passed = values.filter(value => value >= passMark).length;
    return { label, value: Math.round(passed / values.length * 100), detail: `${passed} of ${values.length} passed` };
  });
  const distribution = all.length ? [0, 20, 40, 60, 80].map(low => ({
    label: `${low}–${low === 80 ? 100 : low + 19}%`,
    value: all.filter(value => value >= low && (low === 80 ? value <= 100 : value < low + 20)).length
  })) : [];
  return { averages, passes, distribution };
}

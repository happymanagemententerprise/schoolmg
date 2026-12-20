// ============================================================
//  Happy Man Academy — StudentResults React component
//
//  Replaces the vanilla renderStudentResults() function.
//  Shows current-session results with a term selector, or a
//  PreviousSessionPanel when a past session is chosen via
//  SessionSelector.
// ============================================================
import { useState, useEffect } from 'react';
import { Data, Academic, Progression } from '../../data/index.js';
import { getCurrentUser } from '../../state.js';
import {
  gradeLabel, passMark, currentTerm,
  subjectChip, esc, printReportPdf,
} from '../../utils.js';
import SessionSelector from './SessionSelector.jsx';
import PreviousSessionPanel from './PreviousSessionPanel.jsx';
import RaphaelChart from './RaphaelChart.jsx';
import { assessmentPoints } from '../../charts/academic.js';
import { termNameOf } from '../../views/shared.js';

// ── Main component ───────────────────────────────────────────

export default function StudentResults() {
  const currentUser = getCurrentUser();
  const sid = currentUser?.studentId;

  const [selectedSessionId,   setSelectedSessionId]   = useState(null);
  const [selectedSessionName, setSelectedSessionName] = useState(null);
  const [activeTerm, setActiveTerm] = useState(currentTerm());
  const [trendSubject, setTrendSubject] = useState('');
  const [assessmentSubject, setAssessmentSubject] = useState('');

  const session = Data.session();

  if (!sid || !Data.student(sid)) {
    return <p className="muted-cell">This login is not linked to a student record.</p>;
  }
  const grading = Data.gradingBreakdownForLevel(Data.cls(Data.student(sid)?.classId)?.level);

  // ── Past session branch ──────────────────────────────────
  if (selectedSessionId !== null) {
    return (
      <>
        <SessionSelector
          studentId={sid}
          currentSessionName={session.name}
          selectedSessionId={selectedSessionId}
          onSelect={(id, name) => {
            setSelectedSessionId(id);
            setSelectedSessionName(name);
          }}
        />
        <PreviousSessionPanel
          studentId={sid}
          sessionId={selectedSessionId}
          sessionName={selectedSessionName}
          onPrint={printReportPdf}
        />
      </>
    );
  }

  // ── Current session branch ───────────────────────────────
  // Past terms need published full results. Only the current term may show
  // a mid-term release; a past session never exposes mid-term marks.
  const currentTermNum = currentTerm();
  const visibleTerms = session.terms.filter(t => {
    if (t.term > currentTermNum) return false;
    if (Data.published(t.term)) return true;
    return t.term === currentTermNum
      && Progression.midtermPublished(t.term)
      && Academic.termScores(sid, t.term).some(score => score.midterm !== null);
  });
  const displayTerm = visibleTerms.some(t => t.term === activeTerm)
    ? activeTerm
    : (visibleTerms[visibleTerms.length - 1]?.term ?? currentTerm());
  const isPublished = Data.published(displayTerm);
  const scores   = Academic.termScores(sid, displayTerm);
  const isTerm3  = displayTerm === 3;

  // Comparison columns are only for terms the school has released. Publishing
  // Term 3 must not reveal unpublished Term 1/2 marks through them.
  const showT2 = isTerm3 && isPublished && Data.published(2);
  const showT1 = isTerm3 && isPublished && Data.published(1);
  const showPrevAvg = showT2 || showT1;
  const t2Scores = showT2 ? Academic.termScores(sid, 2) : [];
  const t1Scores = showT1 ? Academic.termScores(sid, 1) : [];
  const t2ById   = Object.fromEntries(t2Scores.map(s => [s.subjectId, s.score]));
  const t1ById   = Object.fromEntries(t1Scores.map(s => [s.subjectId, s.score]));

  const pm = passMark();
  const subjectPoints = scores.filter(s => s.score !== null).map(s => ({ label: s.name, value: s.score }));
  const assessmentSubjects = scores.filter(s => Data.studentScores(sid)[s.subjectId]?.[displayTerm]);
  const assessmentId = assessmentSubjects.some(s => String(s.subjectId) === assessmentSubject)
    ? assessmentSubject : String(assessmentSubjects[0]?.subjectId || '');
  const assessmentTotal = assessmentId ? Academic.subjectScore(sid, assessmentId, displayTerm) : null;
  const trendPoints = visibleTerms.filter(t => Data.published(t.term)).map(t => {
    const termScores = Academic.termScores(sid, t.term);
    const score = trendSubject
      ? termScores.find(s => String(s.subjectId) === String(trendSubject))?.score ?? null
      : termScores.some(s => s.score !== null) ? Academic.termAverage(sid, t.term) : null;
    return { label: t.name || `Term ${t.term}`, value: score };
  });

  return (
    <>
      {/* Session selector always first */}
      <SessionSelector
        studentId={sid}
        currentSessionName={session.name}
        selectedSessionId={selectedSessionId}
        onSelect={(id, name) => {
          setSelectedSessionId(id);
          setSelectedSessionName(name);
        }}
      />

      {/* Nothing has been released yet */}
      {visibleTerms.length === 0 ? (
        <div className="results-locked-notice mt16" role="status">
          <span className="status review">Locked</span>
          <p>No results have been released for {termNameOf(currentTerm())} yet. Check back when the school publishes mid-term marks or term results.</p>
        </div>
      ) : !isPublished ? (
        <div className="panel mt16 student-results-panel">
          <div className="results-panel-heading">
            <div><h2>{session.terms.find(t => t.term === displayTerm)?.name || 'Term'} · mid-term results</h2>
              <p className="role-muted">Your school has released mid-term marks. Second-half CA, exam scores, totals, and grades stay hidden until the full term results are published.</p>
            </div>
            <select className="select-inline" value={displayTerm} aria-label="Results term" onChange={e => setActiveTerm(Number(e.target.value))}>
              {visibleTerms.map(t => <option key={t.term} value={t.term}>{esc(t.name)}</option>)}
            </select>
          </div>
          <div className="table-wrap mt16"><table className="student-results-table">
            <thead><tr><th>Subject</th><th>Type</th><th>{grading.fields.midterm.label} / {grading.fields.midterm.max}</th><th>Release</th></tr></thead>
            <tbody>{scores.filter(sub => sub.midterm !== null).map(sub => (
              <tr key={sub.subjectId}>
                <td><div className="student"><span dangerouslySetInnerHTML={{ __html: subjectChip(sub) }} />{esc(sub.name)}</div></td>
                <td className="muted-cell">{sub.type === 'core' ? 'Core' : 'Elective'}</td>
                <td><strong>{sub.midterm}</strong></td>
                <td><span className="status promoted">Released</span></td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      ) : (
        <div className="panel mt16 student-results-panel">
          {/* Meta + term selector row */}
          <div className="results-panel-heading">
            <div><p className="role-muted" style={{ marginBottom: '4px' }}>{session.name} &middot; {scores.filter(score => score.score !== null).length} subjects scored</p>
              <p className="role-muted">Published term results · average {Academic.termAverage(sid, displayTerm)}%</p>
            </div>
            <select className="select-inline" value={displayTerm} aria-label="Results term" onChange={e => setActiveTerm(Number(e.target.value))}>
              {visibleTerms.map(t => <option key={t.term} value={t.term}>{esc(t.name)}</option>)}
            </select>
          </div>

          <section className="chart-panel mt16" aria-label="Performance charts">
            <div className="chart-grid">
              <article><h3>Subject scores</h3><p className="role-muted">Published scores for the selected term</p>
                <RaphaelChart title="Subject scores" points={subjectPoints} /></article>
              <article><div className="panel-heading"><h3>Progress across terms</h3>
                <select className="select-inline" aria-label="Progress subject" value={trendSubject} onChange={e => setTrendSubject(e.target.value)}>
                  <option value="">Overall average</option>
                  {scores.map(s => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>)}
                </select></div>
                <RaphaelChart title="Term progress" points={trendPoints} type="line" /></article>
              <article><div className="panel-heading"><h3>Assessment comparison</h3>
                <select className="select-inline" aria-label="Assessment subject" value={assessmentId} onChange={e => setAssessmentSubject(e.target.value)}>
                  {assessmentSubjects.length ? assessmentSubjects.map(s => <option key={s.subjectId} value={s.subjectId}>{s.name}</option>) : <option value="">No scores</option>}
                </select></div>
                <p className="role-muted">{assessmentTotal === null ? 'Total pending' : `Total ${assessmentTotal}% · Grade ${gradeLabel(assessmentTotal)}`}</p>
                <RaphaelChart title="Assessment comparison" points={assessmentId ? assessmentPoints(sid, assessmentId, displayTerm) : []} /></article>
            </div>
          </section>
          <div className="table-wrap">
            <table>
              <thead>
                {isTerm3 ? (
                  <>
                    <tr>
                      <th rowSpan={2} style={{textAlign:'left'}}>Subject</th>
                      <th rowSpan={2}>Type</th>
                      <th colSpan={4}>Score breakdown</th>
                      {showT2 && <th rowSpan={2}>T2 Total</th>}
                      {showT1 && <th rowSpan={2}>T1 Total</th>}
                      {showPrevAvg && <th rowSpan={2}>{showT2 && showT1 ? '3-Term Avg' : '2-Term Avg'}</th>}
                      <th rowSpan={2}>Grade</th>
                      <th rowSpan={2}>Status</th>
                    </tr>
                    <tr className="cr-sub-row">
                      <th>{grading.fields.midterm.label}</th>
                      <th>{grading.fields.test.label}</th>
                      <th>{grading.fields.exam.label}</th>
                      <th>T3 Total</th>
                    </tr>
                  </>
                ) : (
                  <>
                    <tr>
                      <th rowSpan={2} style={{textAlign:'left'}}>Subject</th>
                      <th rowSpan={2}>Type</th>
                      <th colSpan={4}>Score breakdown</th>
                      <th rowSpan={2}>Grade</th>
                      <th rowSpan={2}>Status</th>
                    </tr>
                    <tr className="cr-sub-row">
                      <th>{grading.fields.midterm.label}</th>
                      <th>{grading.fields.test.label}</th>
                      <th>{grading.fields.exam.label}</th>
                      <th>Total</th>
                    </tr>
                  </>
                )}
              </thead>
              <tbody>
                {scores.length === 0 ? (
                  <tr>
                    <td
                      dangerouslySetInnerHTML={{ __html: 'No subject marks were recorded for this published term.' }}
                      colSpan={8 + (showT2 ? 1 : 0) + (showT1 ? 1 : 0) + (showPrevAvg ? 1 : 0)}
                      className="muted-cell"
                    />
                  </tr>
                ) : isTerm3 ? (
                  scores.map((sub, idx) => {
                    const midterm = sub.midterm ?? '—';
                    const ca    = sub.ca   ?? '—';
                    const exam  = sub.exam ?? '—';
                    const total = sub.score;
                    const t2    = t2ById[sub.subjectId] ?? null;
                    const t1    = t1ById[sub.subjectId] ?? null;
                    const vals  = [total, showT2 ? t2 : null, showT1 ? t1 : null]
                      .filter(v => v !== null && v !== undefined);
                    const avg3  = vals.length
                      ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)
                      : null;
                    const grade = avg3 !== null ? gradeLabel(avg3) : '—';
                    const pass  = avg3 !== null && avg3 >= pm;
                    return (
                      <tr key={sub.subjectId ?? idx}>
                        <td>
                          <div className="student">
                            <span
                              dangerouslySetInnerHTML={{ __html: subjectChip(sub) }}
                            />
                            {esc(sub.name)}
                          </div>
                        </td>
                        <td className="muted-cell">
                          {sub.type === 'core' ? 'Core' : 'Elective'}
                        </td>
                        <td>{midterm}</td>
                        <td>{ca}</td>
                        <td>{exam}</td>
                        <td><strong>{total ?? '—'}</strong></td>
                        {showT2 && <td className="muted-cell">{t2 ?? '—'}</td>}
                        {showT1 && <td className="muted-cell">{t1 ?? '—'}</td>}
                        {showPrevAvg && <td><strong>{avg3 ?? '—'}</strong></td>}
                        <td>{grade}</td>
                        <td>
                          <span
                            className={`status ${avg3 === null ? 'review' : pass ? 'promoted' : 'repeat'}`}
                          >
                            {avg3 === null ? '—' : pass ? 'Pass' : 'Fail'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  scores.map((sub, idx) => {
                    const midterm = sub.midterm ?? '—';
                    const ca    = sub.ca   ?? '—';
                    const exam  = sub.exam ?? '—';
                    const total = sub.score;
                    const grade = total !== null ? gradeLabel(total) : '—';
                    const pass  = total !== null && total >= pm;
                    return (
                      <tr key={sub.subjectId ?? idx}>
                        <td>
                          <div className="student">
                            <span
                              dangerouslySetInnerHTML={{ __html: subjectChip(sub) }}
                            />
                            {esc(sub.name)}
                          </div>
                        </td>
                        <td className="muted-cell">
                          {sub.type === 'core' ? 'Core' : 'Elective'}
                        </td>
                        <td>{midterm}</td>
                        <td>{ca}</td>
                        <td>{exam}</td>
                        <td><strong>{total ?? '—'}</strong></td>
                        <td>{grade}</td>
                        <td>
                          <span
                            className={`status ${total === null ? 'review' : pass ? 'promoted' : 'repeat'}`}
                          >
                            {total === null ? '—' : pass ? 'Pass' : 'Fail'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

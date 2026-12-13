// ============================================================
//  Happy Man Academy — StudentReportDrawer React component
// ============================================================
import { useState, useEffect } from 'react';
import { Data, Academic, Progression } from '../../data/index.js';
import { getCurrentUser } from '../../state.js';
import {
  esc, toneClass, gradeLabel, statusClass,
  currentTerm, passMark, printReportPdf,
  classRank, classRankForTerm, subjectSessionRank, ordinal
} from '../../utils.js';
import { openDrawer } from '../../router.js';
import { documentBrand } from '../../auth.js';
import { downloadReportCardPdf } from '../../pdf/reportPdf.js';
import SessionSelector from './SessionSelector.jsx';
import PreviousSessionPanel from './PreviousSessionPanel.jsx';
import resultFooter from '../../../assets/result-footer.png';

export default function StudentReportDrawer({ studentId, term: termProp = null, openToken = null }) {
  const currentUser = getCurrentUser();
  const s = Data.student(studentId);

  const [reportTerm, setReportTerm] = useState(termProp || currentTerm());
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [selectedSessionName, setSelectedSessionName] = useState(null);
  const [includePrevious, setIncludePrevious] = useState(false);
  const term = reportTerm;

  // Reset to the requested session/term whenever the drawer is pointed at a
  // different student or term, or reopened from a dashboard button. mount()
  // re-renders this component in place, so without these deps the previous
  // term, session, or "include previous results" choice would linger.
  useEffect(() => {
    setSelectedSessionId(null);
    setSelectedSessionName(null);
    setReportTerm(termProp || currentTerm());
    setIncludePrevious(false);
  }, [studentId, termProp, openToken]);

  // Open the drawer after mount / re-render
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { openDrawer(); }, [studentId, term, openToken]);

  if (!s) return null;

  const brand = documentBrand();
  const isDemo = !!Data.isDemoMode?.();
  const cl     = Data.cls(s.classId);
  const grading = Data.gradingBreakdownForLevel(cl?.level);
  const midtermParts = grading.midtermParts || [];
  const scoreHeaders = ['midterm', 'test', 'exam']
    .map(field => `${grading.fields[field].label} (${grading.fields[field].max})`);
  const avg    = Academic.termAverage(studentId, term);
  const status = Academic.promotionStatus(studentId, term);
  const mentor = Data.mentor(s.mentorId);

  const isConsumer    = currentUser && (currentUser.role === 'Student' || currentUser.role === 'Parent');
  const currentTermNum = currentTerm();
  const hasMidtermRelease = term === currentTermNum
    && Progression.midtermPublished(term)
    && Academic.termScores(studentId, term).some(score => score.midterm !== null);
  const locked        = isConsumer && !Data.published(term) && !hasMidtermRelease;
  const isConsumerView = !!isConsumer;
  const allTermsPublished = [1, 2, 3].every(t => Data.published(t));
  const showStatus    = !isConsumerView || allTermsPublished;

  if (locked) {
    const termName = Data.session().terms.find(t => t.term === Number(term))?.name || `Term ${term}`;
    return (
      <div className="drawer-content">
        <SessionSelector
          studentId={studentId}
          currentSessionName={Data.session().name}
          selectedSessionId={selectedSessionId}
          onSelect={(id, name) => { setSelectedSessionId(id); setSelectedSessionName(name); }}
        />
        {selectedSessionId !== null ? (
          <PreviousSessionPanel
            studentId={studentId}
            sessionId={selectedSessionId}
            sessionName={selectedSessionName}
            onPrint={printReportPdf}
          />
        ) : <>
        <ReportCardHead brand={brand} term={term} />
        <h2>{s.name}</h2>
        <p className="drawer-meta">{`${cl?.name || '—'} · ${esc(s.admissionNo || '—')}`}</p>
        <div className="report-score">
          <div><span>Overall score</span><strong>—</strong></div>
          <span className="promotion-badge review">Locked</span>
        </div>
        <p className="formula">
          Score = {grading.formula} · Attendance <strong>{Academic.attendancePct(studentId, term)}</strong>
        </p>
        <div className="report-subjects">
          <div className="subject-row">
            <div>
              <span className="status review">Locked</span>
              &nbsp;{termName} results have not been released yet — check back after the school publishes them.
            </div>
          </div>
        </div>
        {mentor && <MentorChip mentor={mentor} />}
        <ReportCardFooter brand={brand} isDemo={isDemo} />
        <div className="drawer-actions">
          <button className="btn-primary" disabled>Download PDF ↓</button>
        </div>
        </>}
      </div>
    );
  }

  // Current term with only the mid-term marks released.
  if (isConsumer && !Data.published(term) && hasMidtermRelease) {
    const midtermRows = Academic.termScores(studentId, term).filter(score => score.midterm !== null);
    return (
      <div className="drawer-content">
        <SessionSelector
          studentId={studentId}
          currentSessionName={Data.session().name}
          selectedSessionId={selectedSessionId}
          onSelect={(id, name) => { setSelectedSessionId(id); setSelectedSessionName(name); }}
        />
        {selectedSessionId !== null ? (
          <PreviousSessionPanel
            studentId={studentId}
            sessionId={selectedSessionId}
            sessionName={selectedSessionName}
            onPrint={printReportPdf}
          />
        ) : <>
          <ReportCardHead brand={brand} term={term} />
          <h2>{s.name}</h2>
          <p className="drawer-meta">{`${cl?.name || '—'} · ${esc(s.admissionNo || '—')}`}</p>
          <div className="report-score">
            <div><span>Overall score</span><strong>—</strong></div>
            <span className="promotion-badge review">Mid-term released</span>
          </div>
          <p className="formula">
            Mid-term marks are released. Second-half CA, exam scores, totals and grades stay hidden until the school publishes full term results.
          </p>
          <div className="report-subjects">
            <div className="table-wrap mt8">
              <table className="cr-report-table">
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Subject</th>
                    <th>Type</th>
                    <th>{esc(scoreHeaders[0])}</th>
                    <th>Release</th>
                  </tr>
                </thead>
                <tbody>
                  {midtermRows.map(sc => (
                    <tr key={sc.subjectId || sc.name}>
                      <td>{esc(sc.name)}</td>
                      <td className="muted-cell">{sc.type === 'core' ? 'Core' : 'Elective'}</td>
                      <td>
                        <strong>{sc.midterm}</strong>
                        {midtermParts.length > 0 && sc.parts && (
                          <small className="midterm-parts">
                            {midtermParts.map(part => `${part.label} ${sc.parts[part.key] ?? 0}`).join(' · ')}
                          </small>
                        )}
                      </td>
                      <td><span className="status promoted">Released</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {mentor && <MentorChip mentor={mentor} />}
          <ReportCardFooter brand={brand} isDemo={isDemo} />
          <div className="drawer-actions">
            <button className="btn-primary" disabled>Download PDF ↓</button>
          </div>
        </>}
      </div>
    );
  }

  const history = Data.promotionsFor(studentId);
  const scores  = Academic.termScores(studentId, term);
  const isTerm3 = term === 3;

  // For term 3: pull prior term totals per subject, but only when the
  // administrator opts to print previous results with the current term, and
  // only for terms the school has actually published. A parent must never see
  // T1/T2 marks just because the current term is released.
  const previousTerms = Data.session().terms
    .filter(t => t.term < term && Data.published(t.term))
    .map(t => t.term);
  const showT2 = isTerm3 && includePrevious && previousTerms.includes(2);
  const showT1 = isTerm3 && includePrevious && previousTerms.includes(1);
  const showPrevAvg = showT2 || showT1;
  const t2Scores = showT2 ? Academic.termScores(studentId, 2) : [];
  const t1Scores = showT1 ? Academic.termScores(studentId, 1) : [];
  const t2ById   = Object.fromEntries(t2Scores.map(s => [s.subjectId, s.score]));
  const t1ById   = Object.fromEntries(t1Scores.map(s => [s.subjectId, s.score]));
  const showAchievements = !isConsumerView || Data.published(term);
  const achievements = showAchievements
    ? buildReportAchievements(s, term, isTerm3)
    : [];
  const termName = Data.session().terms.find(t => t.term === term)?.name || `Term ${term}`;

  // Build a real PDF file from the same figures shown on screen. The current
  // term is the first (and default only) page set; earlier terms are appended
  // only when "Print all previous results" is ticked.
  const downloadReport = async () => {
    const button = document.getElementById('report-download-btn');
    if (button) { button.disabled = true; button.dataset.busy = 'true'; }
    try {
      await downloadReportCardPdf({
        brand,
        sessionName: Data.session().name,
        term,
        termName,
        student: {
          name: s.name,
          className: cl?.name || '',
          admissionNo: s.admissionNo || ''
        },
        grading,
        avg,
        status: showStatus ? status : null,
        attendance: Academic.attendancePct(studentId, term),
        scores,
        showT2,
        showT1,
        showPrevAvg,
        t2ById,
        t1ById,
        previousTerms: includePrevious
          ? previousTerms.map(prevTerm => ({
              term: prevTerm,
              termName: Data.session().terms.find(t => t.term === prevTerm)?.name || `Term ${prevTerm}`,
              rows: Academic.termScores(studentId, prevTerm)
            }))
          : [],
        achievements,
        mentor,
        isDemo
      });
    } catch (err) {
      console.error(err);
      window.alert('Could not create the PDF. Please try again.');
    } finally {
      if (button) { button.disabled = false; delete button.dataset.busy; }
    }
  };

  return (
    <div className="drawer-content">
      <SessionSelector
        studentId={studentId}
        currentSessionName={Data.session().name}
        selectedSessionId={selectedSessionId}
        onSelect={(id, name) => {
          setSelectedSessionId(id);
          setSelectedSessionName(name);
        }}
      />
      {selectedSessionId !== null ? (
        <PreviousSessionPanel
          studentId={studentId}
          sessionId={selectedSessionId}
          sessionName={selectedSessionName}
          onPrint={printReportPdf}
        />
      ) : (
        <>
          <label className="role-muted" htmlFor="report-term-select">Current-session report</label>
          <select
            id="report-term-select"
            className="select-inline"
            value={term}
            onChange={e => setReportTerm(Number(e.target.value))}
          >
            {Data.session().terms.filter(t =>
              t.term <= currentTermNum
              && (Data.published(t.term) || (t.term === currentTermNum && Progression.midtermPublished(t.term)))
            ).map(t => (
              <option key={t.term} value={t.term}>{t.name}</option>
            ))}
          </select>
          <ReportCardHead brand={brand} term={term} />
          <h2>{s.name}</h2>
          <p className="drawer-meta">{`${cl?.name || '—'} · ${s.admissionNo || '—'}`}</p>
          <div className="report-score">
            <div><span>Overall score</span><strong>{avg}%</strong></div>
            <span className={`promotion-badge ${showStatus ? statusClass(status) : 'review'}`}>
              {showStatus ? status : '—'}
            </span>
          </div>
          <p className="formula">
            Score = {grading.formula} · Attendance <strong>{Academic.attendancePct(studentId, term)}</strong>
          </p>
          <div className="report-subjects">
            {s.status === 'archived' && (
              <div className="subject-row">
                <div>
                  <span className="status repeat">Archived</span>
                  <small>This student cannot sign in; every previous record is kept in the database.</small>
                </div>
              </div>
            )}
            {history.length > 0 && (
              <div className="subject-row">
                <div>
                  <span>Previous sessions</span>
                  <small>
                    {history.map(h =>
                      `${h.outcome}${h.avg != null ? ' · avg ' + h.avg + '%' : ''}`
                    ).join(' → ')}
                  </small>
                </div>
              </div>
            )}
            <div className="table-wrap mt8">
              <table className="cr-report-table">
                <thead>
                  <tr>
                    <th rowSpan={2} style={{textAlign:'left'}}>Subject</th>
                    <th colSpan={4}>Score breakdown</th>
                    {showT2 && <th rowSpan={2}>T2</th>}
                    {showT1 && <th rowSpan={2}>T1</th>}
                    {showPrevAvg && <th rowSpan={2}>{showT2 && showT1 ? '3-Avg' : '2-Avg'}</th>}
                    <th rowSpan={2}>Grade</th>
                  </tr>
                  <tr className="cr-sub-row">
                    <th>{esc(grading.fields.midterm.label)}</th>
                    <th>{esc(grading.fields.test.label)}</th>
                    <th>{esc(grading.fields.exam.label)}</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {scores.map(sc => {
                    if (showPrevAvg) {
                      const t2   = t2ById[sc.subjectId] ?? null;
                      const t1   = t1ById[sc.subjectId] ?? null;
                      const vals = [sc.score, showT2 ? t2 : null, showT1 ? t1 : null]
                        .filter(v => v !== null && v !== undefined);
                      const avg3 = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
                      const pass = avg3 !== null && avg3 >= passMark();
                      return (
                        <tr key={sc.subjectId || sc.name}>
                          <td>{sc.name}<br/><small className="muted-cell">{sc.type === 'core' ? 'Core' : 'Elective'}</small></td>
                          <MidtermCell score={sc} partsConfig={midtermParts} />
                          <td className="cr-split">{sc.ca ?? '—'}</td>
                          <td className="cr-split">{sc.exam ?? '—'}</td>
                          <td className="cr-split"><b className={pass ? '' : 'text-danger'}>{sc.score ?? '—'}</b></td>
                          {showT2 && <td className="cr-split muted-cell">{t2 ?? '—'}</td>}
                          {showT1 && <td className="cr-split muted-cell">{t1 ?? '—'}</td>}
                          <td className="cr-split"><b>{avg3 ?? '—'}</b></td>
                          <td><small>{avg3 !== null ? gradeLabel(avg3) : '—'}</small></td>
                        </tr>
                      );
                    }
                    // Term 1 & 2
                    const pass = (sc.score ?? 0) >= passMark();
                    return (
                      <tr key={sc.subjectId || sc.name}>
                        <td>{sc.name}<br/><small className="muted-cell">{sc.type === 'core' ? 'Core' : 'Elective'}</small></td>
                        <MidtermCell score={sc} partsConfig={midtermParts} />
                        <td className="cr-split">{sc.ca ?? '—'}</td>
                        <td className="cr-split">{sc.exam ?? '—'}</td>
                        <td className="cr-split"><b className={pass ? '' : 'text-danger'}>{sc.score ?? '—'}</b></td>
                        <td><small>{sc.score !== null ? gradeLabel(sc.score) : '—'}</small></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {includePrevious && previousTerms.map(prevTerm => (
            <PreviousTermReport
              key={prevTerm}
              studentId={studentId}
              termNum={prevTerm}
              grading={grading}
            />
          ))}
          <ReportAchievements items={achievements} />
          {mentor && <MentorChip mentor={mentor} />}
          <ReportCardFooter brand={brand} isDemo={isDemo} />
          <div className="drawer-actions report-print-actions">
            {previousTerms.length > 0 && (
              <label className="report-print-option">
                <input
                  type="checkbox"
                  checked={includePrevious}
                  onChange={e => setIncludePrevious(e.target.checked)}
                />
                <span>Print all previous results</span>
              </label>
            )}
            <button
              className="btn-primary"
              id="report-download-btn"
              onClick={downloadReport}
            >
              Download PDF ↓
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function MentorChip({ mentor }) {
  return (
    <div className="drawer-mentor-chip mt16">
      <span className="chip-label">Mentor</span>
      <span className={`student-avatar xs-avatar ${toneClass(mentor.tone)}`}>
        {mentor.initials}
      </span>
      <span>
        {mentor.name} · {mentor.subject || 'Mentor'}
        {mentor.phone ? ` · ${mentor.phone}` : ''}
      </span>
    </div>
  );
}

function ReportCardHead({ brand, term }) {
  const name = brand.name;
  return (
    <div className="report-card-head">
      {brand.logoUrl
        ? <img className="report-card-logo" src={brand.logoUrl} alt={`${name} logo`} />
        : <span className="report-card-logo report-card-logo-fallback">{brand.initials}</span>}
      <div className="report-card-heading">
        <h3 className="report-card-school">{name}</h3>
        <p className="eyebrow">{`Term ${term} report · ${Data.session().name}`}</p>
        <p className="report-card-tagline">{brand.tagline}</p>
      </div>
    </div>
  );
}

function ReportCardFooter({ brand, isDemo }) {
  return (
    <div className="report-card-footer" aria-hidden="true">
      {isDemo
        ? <img className="report-card-footer-demo" src={resultFooter} alt="" />
        : <div className="report-card-footer-tenant">
            <strong>{brand.name}</strong>
            <span>{brand.tagline}</span>
          </div>}
    </div>
  );
}

// Collect the achievements that belong on a report card. Everything here is
// read-only and derived from records the school already verified: leadership
// portfolio artifacts (prefect posts), class position and subject position.
function buildReportAchievements(student, term, isTerm3) {
  const items = [];
  const studentId = student.id;
  const sessionId = Data.session()._id;

  const prefectPosts = (Data.artifacts() || [])
    .filter(a =>
      String(a.studentId) === String(studentId) &&
      a.status === 'verified' &&
      a.kind === 'leadership' &&
      (!sessionId || !a.sessionId || String(a.sessionId) === String(sessionId))
    )
    .map(a => String(a.title || a.name || '').trim())
    .filter(Boolean);
  [...new Set(prefectPosts)].forEach(post => {
    items.push({ icon: '🎖️', label: post, detail: 'Prefect post' });
  });

  const termRank = classRankForTerm(studentId, term);
  if (termRank !== null && termRank <= 5) {
    items.push({
      icon: '🏅',
      label: `${ordinal(termRank)} in class`,
      detail: `Term ${term} position`
    });
  }

  // The session position is only meaningful once the session is complete.
  if (isTerm3) {
    const sessionRank = classRank(studentId);
    if (sessionRank !== null && sessionRank <= 5) {
      items.push({
        icon: '🏆',
        label: `${ordinal(sessionRank)} in class`,
        detail: 'Session position'
      });
    }
  }

  if (isTerm3) {
    Data.subjects().forEach(subject => {
      const result = subjectSessionRank(studentId, subject.id);
      if (result && result.rank <= 3) {
        items.push({
          icon: '⭐',
          label: `${ordinal(result.rank)} in ${subject.name}`,
          detail: `Session position · ${result.average}%`
        });
      }
    });
  }

  return items;
}

function ReportAchievements({ items }) {
  if (!items.length) return null;
  return (
    <div className="report-achievements">
      <p className="eyebrow">Achievements</p>
      <ul className="report-achievement-list">
        {items.map((item, idx) => (
          <li key={`${item.label}-${idx}`}>
            <span className="report-achievement-icon" aria-hidden="true">{item.icon}</span>
            <span>
              <strong>{item.label}</strong>
              <small className="muted-cell">{item.detail}</small>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MidtermCell({ score, partsConfig = [] }) {
  return (
    <td className="cr-split">
      {score.midterm ?? '—'}
      {partsConfig.length > 0 && score.parts && (
        <small className="midterm-parts">
          {partsConfig.map(part => `${part.label} ${score.parts[part.key] ?? 0}`).join(' · ')}
        </small>
      )}
    </td>
  );
}

// Print a single earlier term from the same session when the administrator
// ticks "Print all previous results". Kept on its own page by print CSS.
function PreviousTermReport({ studentId, termNum, grading }) {
  const rows = Academic.termScores(studentId, termNum);
  const midtermParts = grading.midtermParts || [];
  const termName = Data.session().terms.find(t => t.term === termNum)?.name || `Term ${termNum}`;
  return (
    <div className="report-previous-term">
      <h3 className="report-previous-term-title">{termName}</h3>
      <div className="table-wrap">
        <table className="cr-report-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Subject</th>
              <th>{esc(grading.fields.midterm.label)}</th>
              <th>{esc(grading.fields.test.label)}</th>
              <th>{esc(grading.fields.exam.label)}</th>
              <th>Total</th>
              <th>Grade</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(sc => (
              <tr key={`${termNum}-${sc.subjectId || sc.name}`}>
                <td>{esc(sc.name)}</td>
                <MidtermCell score={sc} partsConfig={midtermParts} />
                <td className="cr-split">{sc.ca ?? '—'}</td>
                <td className="cr-split">{sc.exam ?? '—'}</td>
                <td className="cr-split"><b>{sc.score ?? '—'}</b></td>
                <td><small>{sc.score !== null ? gradeLabel(sc.score) : '—'}</small></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

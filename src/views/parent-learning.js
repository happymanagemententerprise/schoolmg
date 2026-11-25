// ============================================================
//  Happy Man Academy — Parent learning portal
//
//  Read-only view of each linked child's lessons, quiz results and class
//  discussions. Parents can follow the conversation but cannot submit quizzes
//  or post on behalf of a student.
// ============================================================

import { Data } from '../data/index.js';
import { getCurrentUser } from '../state.js';
import { $, $all, esc, formatDate } from '../utils.js';
import { currentChildId, rememberChild, assertParentChild } from '../parent-state.js';

let _mode = 'quizzes';

export function renderParentLearning() {
  const user = getCurrentUser();
  const children = (user.childIds || []).map(id => Data.student(String(id))).filter(Boolean);
  const sel = $('pl-child');
  const body = $('pl-body');
  if (!sel || !body) return;

  if (!children.length) {
    body.innerHTML = '<p class="muted-cell">No children are linked to your account.</p>';
    return;
  }

  sel.innerHTML = children.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  sel.value = currentChildId(user, children[0].id);
  sel.onchange = () => {
    if (!rememberChild(user, sel.value)) return;
    $('pl-thread').innerHTML = '';
    draw();
  };

  $all('#pl-tabs button').forEach(button => {
    button.onclick = () => {
      _mode = button.dataset.mode;
      $all('#pl-tabs button').forEach(b => b.classList.toggle('active', b === button));
      $('pl-thread').innerHTML = '';
      draw();
    };
  });

  $all('#pl-tabs button').forEach(b => b.classList.toggle('active', b.dataset.mode === _mode));
  draw();
}

function draw() {
  const user = getCurrentUser();
  const studentId = $('pl-child')?.value;
  const body = $('pl-body');
  if (!body || !assertParentChild(user, studentId)) return;
  const s = Data.student(studentId);
  if (!s) return;
  $('pl-meta').textContent = `${s.name} · ${Data.cls(s.classId)?.name || '—'}`;

  if (_mode === 'lessons') {
    const lessons = Data.lessonsFor(s.classId);
    body.innerHTML = lessons.length
      ? `<div class="table-wrap"><table><thead><tr><th>Subject</th><th>Topic</th><th>Teacher</th><th>Posted</th></tr></thead><tbody>${lessons.map(l => `<tr>
        <td>${esc(Data.subject(l.subjectId)?.name || '—')}</td>
        <td><strong>${esc(l.title)}</strong>${l.content ? `<div class="muted-cell quiz-item-desc">${esc(String(l.content).slice(0, 140))}</div>` : ''}</td>
        <td class="muted-cell">${esc(Data.user(l.teacherId)?.name || '—')}</td>
        <td class="muted-cell">${esc(formatDate(l.createdAt) || '—')}</td>
      </tr>`).join('')}</tbody></table></div>`
      : '<p class="muted-cell">No lessons have been posted for this class yet.</p>';
    return;
  }

  if (_mode === 'quizzes') {
    const quizzes = Data.quizzesFor(s.classId).filter(q => q.isPublished);
    body.innerHTML = quizzes.length
      ? `<div class="table-wrap"><table><thead><tr><th>Subject</th><th>Quiz</th><th>Questions</th><th>Your child's score</th></tr></thead><tbody>${quizzes.map(q => {
        const attempt = Data.attemptFor(q.id, s.id);
        return `<tr>
          <td>${esc(Data.subject(q.subjectId)?.name || '—')}</td>
          <td><strong>${esc(q.title)}</strong>${q.description ? `<div class="muted-cell quiz-item-desc">${esc(q.description)}</div>` : ''}</td>
          <td class="muted-cell">${Data.questionsForQuiz(q.id).length}</td>
          <td>${attempt ? `<span class="status promoted">${attempt.score} / ${attempt.total}</span>` : '<span class="muted-cell">Not attempted</span>'}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`
      : '<p class="muted-cell">No published quizzes for this class yet.</p>';
    return;
  }

  const discussions = Data.discussionsFor(s.classId);
  body.innerHTML = discussions.length
    ? `<div class="table-wrap"><table><thead><tr><th>Subject</th><th>Topic</th><th>Replies</th><th></th></tr></thead><tbody>${discussions.map(d => `<tr>
      <td>${esc(Data.subject(d.subjectId)?.name || '—')}</td>
      <td>${esc(d.title)}</td>
      <td class="muted-cell">${Data.postsFor(d.id).length}</td>
      <td><button class="text-button" data-pl-thread="${esc(d.id)}">View thread</button></td>
    </tr>`).join('')}</tbody></table></div>`
    : '<p class="muted-cell">No discussions are open for this class yet.</p>';

  $all('[data-pl-thread]').forEach(button => button.onclick = () => renderThread(button.dataset.plThread));
}

function renderThread(discussionId) {
  const box = $('pl-thread');
  const discussion = Data.lmsDiscussions().find(d => String(d.id) === String(discussionId));
  if (!box || !discussion) return;
  const postCard = (post, depth = 0) => {
    const author = Data.user(post.userId);
    return `<div class="thread-post" style="margin-left:${Math.min(depth, 5) * 18}px">
      <div class="thread-card">
        <p class="muted-cell" style="margin:0 0 4px"><strong>${esc(author?.name || '—')}</strong> · ${formatDate(post.createdAt)}</p>
        <p style="white-space:pre-wrap;margin:0">${esc(post.body)}</p>
      </div>
      ${(post.replies || []).map(reply => postCard(reply, depth + 1)).join('')}
    </div>`;
  };
  const tree = Data.threadFor(discussion.id);
  box.innerHTML = `<div class="panel mt16">
    <div class="panel-heading"><div><p class="eyebrow">Discussion · read only</p><h2>${esc(discussion.title)}</h2></div></div>
    <div class="thread-card mt8">
      <p class="muted-cell">${esc(Data.subject(discussion.subjectId)?.name || '')} · ${esc(Data.user(discussion.teacherId)?.name || '—')} · ${esc(formatDate(discussion.createdAt))}</p>
      ${discussion.body ? `<p style="white-space:pre-wrap;margin:8px 0 0">${esc(discussion.body)}</p>` : ''}
    </div>
    ${tree.length ? tree.map(post => postCard(post)).join('') : '<p class="muted-cell mt8">No replies yet.</p>'}
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

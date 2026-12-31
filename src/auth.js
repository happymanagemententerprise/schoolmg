// ============================================================
//  Happy Man Academy — Authentication, navigation and routing
// ============================================================

import { Data, DB } from './data/index.js';
import { clearPrevSessionCache } from './data/prevSessionCache.js';
import { getCurrentUser, setCurrentUser } from './state.js';
import { $, $q, $all, toast, avatarInitials } from './utils.js';
import { openModal, closeModal } from './modals.js';

// ── Capability helpers ───────────────────────────────────────
export function isTeacher(user) {
  return !!user && ['Subject Teacher', 'Class Teacher', 'HOD'].includes(user.role);
}
export function isAdmin(user)   { return user?.role === 'Administrator'; }
export function isPrincipal(user) { return user?.role === 'Administrator' && user.adminTier === 'principal'; }
export function isVicePrincipal(user) { return user?.role === 'Administrator' && user.adminTier === 'vice_principal'; }
// canManageUsers: only full admins (no admin_tier) can add/edit/delete users
export function canManageUsers(user) { return user?.role === 'Administrator' && !user.adminTier; }
export function hasCustomFeature(user, feature, access = 'view') {
  if (user?.role !== 'Custom staff' || !Data.hasFeature(feature)) return false;
  const granted = user.customFeatures?.[feature];
  const level = granted === true ? 'manage' : granted;
  return access === 'view' ? ['view', 'manage'].includes(level) : level === 'manage';
}
export function canViewFees(user) { return isAdmin(user) || hasCustomFeature(user, 'fees', 'view'); }
export function canManageFees(user) { return isAdmin(user) || hasCustomFeature(user, 'fees', 'manage'); }
export function isStudent(user) { return user?.role === 'Student'; }
export function isParent(user)  { return user?.role === 'Parent'; }
export function isHOD(user)     { return user?.role === 'HOD'; }

// Keep internal role keys for access checks, but show a school's chosen title
// everywhere people see the account's role.
export function displayRoleName(user) {
  if (!user) return '';
  if (user.adminTier === 'school_owner') return 'School Owner';
  if (user.adminTier === 'school_group_owner') return 'School Group Owner';
  if (user.adminTier === 'principal') return 'Principal';
  if (user.adminTier === 'vice_principal') return 'Vice Principal';
  if (user.role === 'Custom staff') return user.customTitle?.trim() || 'Custom staff';
  return user.role || '';
}

// ── Brand presentation ────────────────────────────────────────
// The local demo keeps the Happy Campus product identity. Signed-in schools
// see only their own school name in the shell, browser title and documents.
const PRODUCT_BRAND = {
  name: 'Happy Campus',
  subtitle: 'by Happy Management',
  peopleCopy: 'Staff, students, and parents at Happy Man Academy.'
};

export function schoolBrandName() {
  if (Data.isDemoMode?.()) return PRODUCT_BRAND.name;
  return Data.activeSchool?.()?.name?.trim() || PRODUCT_BRAND.name;
}

export function schoolBrandInitials() {
  const name = schoolBrandName();
  if (name === PRODUCT_BRAND.name) return 'H';
  const words = name.split(/\s+/).filter(Boolean);
  const initials = words.length > 1
    ? words.slice(0, 3).map(word => word[0]).join('')
    : name.slice(0, 2);
  return initials.toUpperCase();
}

// Printed/portable documents keep the local demo identity (Happy Man Academy)
// while onboarded schools see only their own active-school name and initial.
export function documentBrand() {
  if (Data.isDemoMode?.()) {
    return { name: 'Happy Man Academy', initials: 'HMA', tagline: 'EST. 2012', logoUrl: null };
  }
  const school = Data.activeSchool?.();
  const name = school?.name?.trim() || PRODUCT_BRAND.name;
  const words = name.split(/\s+/).filter(Boolean);
  return {
    name,
    initials: words.length > 1 ? words.slice(0, 3).map(word => word[0]).join('').toUpperCase() : name.slice(0, 2).toUpperCase(),
    tagline: 'SCHOOL',
    logoUrl: school?.logoUrl || null
  };
}

function setBrandText(name, subtitle, peopleCopy) {
  const set = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
  set('login-brand-name', name);
  set('sidebar-brand-name', name);
  set('login-brand-logo', name[0] || 'H');
  set('sidebar-brand-logo', name[0] || 'H');
  set('login-brand-subtitle', subtitle);
  set('sidebar-brand-subtitle', subtitle);
  set('admin-people-subcopy', peopleCopy);

  for (const id of ['login-brand-subtitle', 'sidebar-brand-subtitle']) {
    const el = document.getElementById(id);
    if (el) el.hidden = !subtitle;
  }
  document.title = name;
  const description = document.querySelector('meta[name="description"]');
  if (description) description.content = name;
}

export function restoreProductBranding() {
  setBrandText(PRODUCT_BRAND.name, PRODUCT_BRAND.subtitle, PRODUCT_BRAND.peopleCopy);
  document.body.classList.toggle('demo-document-brand', !!Data.isDemoMode?.());
}

export function applySchoolBranding() {
  const school = Data.activeSchool?.() || Data.publicTenantBrand?.();
  const demo = !!Data.isDemoMode?.();
  document.body.classList.toggle('demo-document-brand', demo);
  if (demo || !school || getCurrentUser()?.platformOwner) {
    restoreProductBranding();
    return;
  }
  const name = school.name?.trim();
  if (!name) { restoreProductBranding(); return; }
  setBrandText(name, '', `Staff, students, and parents at ${name}.`);
}

export function myClassRecord(user) {
  if (!user) return null;
  return Data.classes().find(c =>
    c.classTeacherId !== null &&
    String(c.classTeacherId) === String(user.id)
  ) || null;
}
export function hasClass(user) { return !!myClassRecord(user); }

export function myDepartments(user) {
  return Data.departments().filter(d => d.hodId === user?.id);
}

// ── Static nav for non-teacher roles ────────────────────────
export const STATIC_NAV = {
  'Administrator': [
    { page: 'view-admin-overview',   label: 'Overview',   icon: 'O' },
    { page: 'view-find-students',    label: 'Find students', icon: 'F' },
    { page: 'view-admin-people',     label: 'People',     icon: 'P' },
    { page: 'view-campus',           label: 'Campus safety', icon: '◆' },
    { page: 'view-admin-classes',    label: 'Classes',    icon: 'C' },
    { page: 'view-admin-subjects',   label: 'Subjects',   icon: 'S' },
    { page: 'view-admin-progression', label: 'Progression', icon: '⇈' },
    { page: 'view-admin-timetable',  label: 'Timetable',  icon: 'T' },
    { page: 'view-admin-analytics',  label: 'Analytics',  icon: 'A' },
    { page: 'view-admin-leaderboard', label: 'Leaderboard', icon: '🏆' },
    { page: 'view-admin-recognition', label: 'Recognition', icon: '★' },
    { page: 'view-admin-grading',    label: 'Grading',    icon: 'G' },
    { page: 'view-admin-fees',       label: 'Fees',       icon: '₦' },
    { page: 'view-admin-reports',    label: 'Reports',    icon: '▤' },
    { page: 'view-admin-setup',      label: 'Setup',      icon: '◎' },
    { page: 'view-audit-log',        label: 'Audit log',  icon: '◷' }
  ],
  'Student': [
    { page: 'view-student-dashboard',   label: 'Dashboard',      icon: 'D' },
    { page: 'view-student-results',     label: 'My Results',     icon: 'R' },
    { page: 'view-student-pathway',     label: 'Choose my path', icon: '⇈' },
    { page: 'view-student-lessons',     label: 'My Lessons',     icon: 'L' },
    { page: 'view-student-quizzes',     label: 'My Quizzes',     icon: 'Q' },
    { page: 'view-student-discussions', label: 'Discussions',    icon: '◇' },
    { page: 'view-student-attendance',  label: 'My Attendance',  icon: 'A' },
    { page: 'view-student-assignments', label: 'Assignments',    icon: '✎' },
    { page: 'view-student-timetable',   label: 'Timetable',      icon: 'T' },
    { page: 'view-session-history',    label: 'Past sessions',  icon: '⌛' }
  ],
  'Parent': [
    { page: 'view-parent-dashboard',   label: 'Dashboard',  icon: 'D' },
    { page: 'view-parent-attendance',  label: 'Attendance', icon: 'A' },
    { page: 'view-parent-exemptions',  label: 'Exemptions', icon: 'E' },
    { page: 'view-parent-assignments', label: 'Assignments', icon: '✎' },
    { page: 'view-parent-learning',    label: 'Learning',   icon: 'L' },
    { page: 'view-parent-timetable',   label: 'Timetable',  icon: 'T' },
    { page: 'view-parent-fees',        label: 'Fees',       icon: '₦' }
  ]
};

export function buildTeacherCapabilities(user) {
  const nav = [
    { page: 'view-subject-dashboard', label: 'Dashboard', icon: 'D' },
    { page: 'view-find-students',     label: 'Find students', icon: 'F' },
    { page: 'view-subject-scores',    label: 'Scores',    icon: '✎' }
  ];
  nav.push(
    { page: 'view-teacher-timetable',   label: 'Teaching timetable', icon: 'T' },
    { page: 'view-teacher-lessons',     label: 'Lessons',     icon: 'L' },
    { page: 'view-teacher-quizzes',     label: 'Quizzes',     icon: 'Q' },
    { page: 'view-teacher-discussions', label: 'Discussions', icon: '◇' }
  );
  const cl = myClassRecord(user);
  if (cl) {
    nav.push(
      { page: 'view-class-overview',   label: 'My Class',     icon: 'C' },
      { page: 'view-class-report',     label: 'Class Report', icon: 'R' },
      { page: 'view-class-attendance', label: 'Attendance',   icon: 'A' },
      { page: 'view-class-feedback',   label: 'Feedback',     icon: 'F' },
      { page: 'view-admin-timetable',  label: 'Timetable',    icon: 'T' }
    );
  } else {
    const teacherClasses = Data.classes().map(c => ({ name: c.name, classTeacherId: c.classTeacherId }));
    console.info('[HMA] No class found for teacher id=' + user.id +
      '. Classes with teachers:', JSON.stringify(teacherClasses));
  }
  if (isHOD(user)) nav.push({ page: 'view-hod-dashboard', label: 'Department', icon: 'D' });
  nav.push({ page: 'view-teacher-devices', label: 'Push devices', icon: '◆' });
  return nav;
}

export function navForUser(user) {
  if (user?.role === 'Administrator' && ['school_owner', 'school_group_owner'].includes(user.adminTier)) return [
    {
      page: 'view-school-owner-activity',
      label: user.adminTier === 'school_group_owner' ? 'Group activity' : 'School activity',
      icon: 'A'
    }
  ];
  if (user?.role === 'SaaS Owner') return [
    { page: 'view-owner-schools', label: 'Schools', icon: 'S' },
    { page: 'view-owner-accounting', label: 'Accounting', icon: 'A' },
    { page: 'view-owner-onboarding', label: 'Onboard school', icon: '+' },
    { page: 'view-audit-log', label: 'Audit log', icon: '◷' }
  ];
  if (user?.role === 'Security Guard') {
    if (!Data?.hasFeature?.('campus_gate')) return [];
    return [{ page: 'view-campus', label: 'Gate register', icon: 'G' }];
  }
  if (user?.role === 'Hostel Supervisor') {
    if (!Data?.hasFeature?.('hostel')) return [];
    return [{ page: 'view-campus', label: 'Hostel register', icon: 'H' }];
  }
  if (user?.role === 'Custom staff') {
    const moduleItems = [
      ['people', 'view-admin-people', 'People', 'P'], ['classes', 'view-admin-classes', 'Classes', 'C'],
      ['subjects', 'view-admin-subjects', 'Subjects', 'S'], ['timetable', 'view-admin-timetable', 'Timetable', 'T'],
      ['attendance', 'view-admin-analytics', 'Attendance', 'A'], ['grades', 'view-admin-grading', 'Grades', 'G'],
      ['report_cards', 'view-admin-analytics', 'Report cards', 'R'], ['promotion', 'view-admin-progression', 'Progression', '⇈'],
      ['fees', 'view-admin-fees', 'Fees & billing', '₦'], ['lms', 'view-teacher-lessons', 'Learning', 'L'],
      ['assignments', 'view-subject-dashboard', 'Assignments', '✎'], ['analytics', 'view-admin-analytics', 'Analytics', 'A'],
      ['leaderboards', 'view-admin-leaderboard', 'Leaderboards', '🏆'], ['push', 'view-teacher-devices', 'Push devices', '◆'],
      ['campus_gate', 'view-campus', 'Campus safety', '◆'], ['security_guard', 'view-campus', 'Gate register', 'G'],
      ['pickup_alerts', 'view-campus', 'Pickup alerts', 'P'], ['hostel', 'view-campus', 'Hostel', 'H']
    ];
    const byPage = new Map();
    moduleItems.filter(([feature]) => hasCustomFeature(user, feature)).forEach(([feature, page, label, icon]) => {
      const item = byPage.get(page) || { page, label, icon, features: [] };
      item.features.push(feature);
      if (item.label !== label) item.label = `${item.label} / ${label}`;
      byPage.set(page, item);
    });
    return [...byPage.values()];
  }
  if (isTeacher(user)) return buildTeacherCapabilities(user);
  if (isStudent(user)) {
    const nav = [...STATIC_NAV['Student']];
    const st   = Data.student(user.studentId);
    const cl   = st ? Data.cls(st.classId) : null;
    const year = cl?.year ?? null;
    const showPath = !!(cl && (cl.selectionMode === 'pool' || Progression.isCheckpoint(year)));
    if (!showPath) {
      return nav.filter(n => n.page !== 'view-student-pathway');
    }
    return nav;
  }
  const base = STATIC_NAV[user.role] || [];
  if (user?.role === 'Administrator' && user.adminTier === 'principal') {
    return [...base.filter(item => item.page !== 'view-audit-log'),
      { page: 'view-admin-approvals', label: 'Approvals', icon: '✓' }];
  }
  if (user?.role === 'Administrator' && user.adminTier === 'vice_principal') {
    return base.filter(item => item.page !== 'view-audit-log');
  }
  // The local demo Administrator sees the full Premium nav, including
  // Approvals, even though the bundled profile has no principal tier.
  if (user?.role === 'Administrator' && (user.adminTier === 'principal' || Data.isDemoMode?.())) {
    return [...base, { page: 'view-admin-approvals', label: 'Approvals', icon: '✓' }];
  }
  return base;
}

// ── Tier gating ──────────────────────────────────────────────
// Hide nav items whose page needs a Pro/Premium feature the active school's
// plan does not include. UX only — RLS is the real gate (see
// supabase/migrations/20261025000000_plan_tiers.sql). Pages not listed here
// are available on every tier.
export const FEATURE_FOR_PAGE = {
  'view-admin-people':       'people',
  'view-admin-classes':      'classes',
  'view-admin-subjects':     'subjects',
  'view-admin-timetable':    'timetable',
  'view-admin-grading':      'grades',
  'view-admin-progression':  'promotion',
  'view-teacher-lessons':    'lms',
  'view-teacher-devices':    'push',
  'view-admin-fees':         'fees',
  'view-admin-analytics':     'analytics',
  'view-admin-leaderboard':  'leaderboards',
  'view-campus':             'campus_gate',
  'view-student-lessons':    'lms',
  'view-student-quizzes':    'lms',
  'view-student-discussions':'lms',
  'view-teacher-lessons':    'lms',
  'view-teacher-quizzes':    'lms',
  'view-teacher-discussions':'lms',
  'view-parent-learning':    'lms',
  'view-student-assignments':'assignments',
  'view-parent-assignments': 'assignments',
  'view-parent-attendance':  'parent_attendance'
};

// A hostel-only role must not be blocked by the gate feature. The shared
// campus screen still works when only hostel is enabled.
export function requiredFeatureForPage(pageId, user) {
  if (pageId === 'view-campus' && user?.role === 'Hostel Supervisor') return 'hostel';
  return FEATURE_FOR_PAGE?.[pageId] || null;
}

export function gatedNavForUser(user) {
  const items = navForUser(user);
  if (user?.role === 'Custom staff') return items;
  if (typeof Data?.hasFeature !== 'function') return items;
  return items.filter(item => {
    const feature = requiredFeatureForPage(item.page, user);
    return !feature || Data.hasFeature(feature);
  });
}

export function isInviteLink() {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return query.get('type') === 'invite' || hash.get('type') === 'invite';
}

// ── Login / logout ───────────────────────────────────────────
// The public product index is a separate screen from the sign-in sheet. The
// index explains the product; both its actions land on the unchanged form,
// and the form keeps a small way back to the index.
function showSignInScreen({ demo = false } = {}) {
  const landing = $('landing-screen');
  const login = $('login-screen');
  if (login) login.hidden = false;
  if (landing) landing.hidden = true;
  if (demo) {
    document.querySelector('.demo-section')?.scrollIntoView({ block: 'center' });
    document.querySelector('.demo-btn')?.focus({ preventScroll: true });
    return;
  }
  window.scrollTo(0, 0);
  $('login-email')?.focus({ preventScroll: true });
}

function showLandingScreen() {
  const landing = $('landing-screen');
  const login = $('login-screen');
  if (login) login.hidden = true;
  if (!landing) return;
  landing.hidden = false;
  window.scrollTo(0, 0);
  document.querySelector('[data-landing-signin]')?.focus({ preventScroll: true });
}

export function initLogin() {
  const emailI = $('login-email'), pwI = $('login-password');

  if ($('landing-screen')) {
    $all('[data-landing-signin]').forEach(btn =>
      btn.addEventListener('click', () => showSignInScreen()));
    $all('[data-landing-demo]').forEach(btn =>
      btn.addEventListener('click', () => showSignInScreen({ demo: true })));
    $('login-back')?.addEventListener('click', showLandingScreen);

    // Expandable detail cards for the eight connected areas and capabilities.
    // One card stays open per group to keep the editorial layout readable.
    const setLandingCard = (trigger, open) => {
      const panel = trigger.getAttribute('aria-controls')
        && document.getElementById(trigger.getAttribute('aria-controls'));
      if (!panel) return;
      trigger.setAttribute('aria-expanded', String(open));
      const toggle = trigger.querySelector('.landing-card-toggle');
      if (toggle) toggle.textContent = open ? '−' : '+';
      panel.hidden = !open;
      trigger.closest('.landing-cap-row')?.classList.toggle('is-open', open);
      if (!open) return;
      const group = trigger.closest('[data-landing-card-group]');
      group?.querySelectorAll('[data-landing-card]').forEach(other => {
        if (other === trigger) return;
        other.setAttribute('aria-expanded', 'false');
        const otherToggle = other.querySelector('.landing-card-toggle');
        if (otherToggle) otherToggle.textContent = '+';
        const otherPanel = other.getAttribute('aria-controls')
          && document.getElementById(other.getAttribute('aria-controls'));
        if (otherPanel) otherPanel.hidden = true;
        other.closest('.landing-cap-row')?.classList.remove('is-open');
      });
    };
    $all('[data-landing-card]').forEach(trigger => {
      trigger.addEventListener('click', () => {
        setLandingCard(trigger, trigger.getAttribute('aria-expanded') !== 'true');
      });
    });

    // CAMPUS orbit: each role opens the expanding centre panel with plain-language
    // details grounded in the workspace tools for that role.
    const campusRoles = {
      C: {
        kicker: 'C / Connecting',
        title: 'One school, one set of records.',
        copy: 'CAMPUS connects the people who run, teach, learn in, and support a school. Each role opens the part it needs, backed by the same school records.',
        features: [
          'Role-based workspaces for administrators, teachers, students, parents and campus staff',
          'Shared people, classes, timetable and results records',
          'Publishing controls so families see only what the school releases',
          'Notifications and alerts tied to real school activity'
        ]
      },
      A: {
        kicker: 'A / Admins',
        title: 'Run the school from one office.',
        copy: 'Administrators set up the school, maintain records, and keep daily operations and reporting in one place.',
        features: [
          'Student admission, parent linking and staff records',
          'Classes, subjects, grading structure and promotion',
          'Timetable, attendance analytics and leaderboards',
          'Fees, receipts, gate, pickup and hostel operations',
          'Reports, exports, audit log and CSV import'
        ]
      },
      M: {
        kicker: 'M / Mentors',
        title: 'Guide the people in your care.',
        copy: 'Mentors and teachers work from the same class, attendance and results records that the office and families use.',
        features: [
          'Class register, daily and period attendance',
          'Scores, lessons, quizzes and assignments',
          'Class report, feedback and teaching timetable',
          'Push devices for class and school alerts'
        ]
      },
      P: {
        kicker: 'P / Parents',
        title: "Follow your child's school day.",
        copy: 'Parents see published information for their linked children, without seeing other families’ records.',
        features: [
          'Published term results and attendance',
          'Class timetable and assignments',
          'Fee invoices, receipts and balances',
          'Notifications, exemptions and pickup alerts'
        ]
      },
      U: {
        kicker: 'U / Union',
        title: 'Staff association, on shared records.',
        copy: 'A staff association or union works from the same staff records and internal tools the school already keeps up to date.',
        features: [
          'Staff records, roles and custom staff access',
          'Staff recognition and leaderboards',
          'Internal discussions and school notices',
          'Staff reports and CSV exports'
        ]
      },
      S: {
        kicker: 'S / Students',
        title: 'Your classes, results and work.',
        copy: 'Students get a personal view of their own school record, from timetable to published results.',
        features: [
          'Published results and past session history',
          'Attendance and class timetable',
          'Lessons, quizzes, discussions and assignments',
          'Pathway selection at promotion checkpoints'
        ]
      }
    };

    const campusStage = $('campus-stage');
    const campusPanel = $('campus-panel');
    let campusOpenKey = null;
    let campusCloseTimer = null;

    const setCampusActive = key => {
      $all('[data-campus-role]').forEach(el => {
        const active = el.dataset.campusRole === key;
        el.classList.toggle('is-active', active);
        if (el.hasAttribute('aria-controls')) el.setAttribute('aria-expanded', String(active));
      });
    };

    const closeCampusPanel = () => {
      if (!campusPanel || campusPanel.hidden) return;
      clearTimeout(campusCloseTimer);
      campusOpenKey = null;
      setCampusActive(null);
      campusPanel.classList.remove('is-open');
      const foldBack = () => {
        campusPanel.hidden = true;
        campusPanel.classList.remove('is-closing');
        campusStage?.classList.remove('has-panel');
        campusStage?.querySelector('.campus-orbit-track')?.removeAttribute('inert');
        campusStage?.querySelector('.campus-core')?.removeAttribute('inert');
      };
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { foldBack(); return; }
      campusPanel.classList.add('is-closing');
      campusCloseTimer = setTimeout(foldBack, 180);
    };

    const openCampusPanel = key => {
      const role = campusRoles[key];
      if (!role || !campusPanel) return;
      clearTimeout(campusCloseTimer);
      campusOpenKey = key;
      $('campus-panel-kicker').textContent = role.kicker;
      $('campus-panel-title').textContent = role.title;
      $('campus-panel-copy').textContent = role.copy;
      const list = $('campus-panel-features');
      list.replaceChildren(...role.features.map(feature => {
        const li = document.createElement('li');
        li.textContent = feature;
        return li;
      }));
      campusPanel.classList.remove('is-open', 'is-closing');
      campusPanel.hidden = false;
      void campusPanel.offsetWidth; // restart the entry animation when switching roles
      campusPanel.classList.add('is-open');
      campusStage?.classList.add('has-panel');
      campusStage?.querySelector('.campus-orbit-track')?.setAttribute('inert', '');
      campusStage?.querySelector('.campus-core')?.setAttribute('inert', '');
      setCampusActive(key);
      campusPanel.querySelector('[data-campus-close]')?.focus({ preventScroll: true });
    };

    $all('[data-campus-role]').forEach(btn => btn.addEventListener('click', () => {
      const key = btn.dataset.campusRole;
      if (key === campusOpenKey && !campusPanel?.classList.contains('is-closing')) closeCampusPanel();
      else openCampusPanel(key);
      if (btn.hasAttribute('data-campus-open')) {
        campusStage?.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'center'
        });
      }
    }));
    campusPanel?.querySelector('[data-campus-close]')?.addEventListener('click', closeCampusPanel);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && campusOpenKey) closeCampusPanel();
    });

    // Subtle reveal for landing sections (kept lightweight, respects reduced motion).
    if ('IntersectionObserver' in window
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const reveal = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          reveal.unobserve(entry.target);
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
      $all('.landing-reveal').forEach(el => reveal.observe(el));
    }
  }

  Data.onAuthStateChange?.((event, session) => {
    if (event === 'PASSWORD_RECOVERY' && session?.user) {
      openPasswordRecovery(session.user.email);
    } else if (event === 'SIGNED_IN' && session?.user && isInviteLink()) {
      // Invite links create an authenticated session; ask the recipient to
      // choose a password before allowing the normal app shell to open.
      Data.clearDemoSession();
      openPasswordRecovery(session.user.email);
    }
  });

  $('forgot-password-link').addEventListener('click', async () => {
    const email = emailI.value.trim().toLowerCase();
    const status = $('login-status');
    status.hidden = false;
    status.className = 'login-status muted-cell';
    if (!email) {
      status.textContent = 'Enter your email address above, then choose Forgot password?';
      emailI.focus();
      return;
    }

    const button = $('forgot-password-link');
    button.disabled = true;
    status.textContent = 'Sending password reset link…';
    try {
      const { error } = await Data.requestPasswordReset(email);
      if (error) throw new Error(error);
      status.textContent = 'If an account exists for this email, a reset link has been sent.';
    } catch (error) {
      status.textContent = error?.message || 'Could not send a reset link. Please try again.';
      status.className = 'login-status login-error';
    } finally {
      button.disabled = false;
    }
  });

  $('password-recovery-form').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('recovery-password').value;
    const confirm = $('recovery-password-confirm').value;
    const feedback = $('recovery-feedback');
    const submit = $('save-recovery-password');
    feedback.textContent = '';
    feedback.className = 'form-feedback mt8';

    if (password.length < 8) {
      feedback.textContent = 'Use at least 8 characters.';
      feedback.classList.add('error');
      return;
    }
    if (password !== confirm) {
      feedback.textContent = 'The passwords do not match.';
      feedback.classList.add('error');
      return;
    }

    submit.disabled = true;
    try {
      const { error } = await Data.updateOwnPassword(password);
      if (error) throw new Error(error);
      const session = await Data.getSession();
      const email = session?.user?.email || emailI.value.trim().toLowerCase();
      await Data.signOut();
      closeModal('auth-recovery-modal');
      $('password-recovery-form').reset();
      window.history.replaceState(null, '', window.location.pathname);
      $('app-shell').hidden = true;
      $('landing-screen').hidden = true;
      $('login-screen').hidden = false;
      emailI.value = email;
      statusMessage('Password updated. Sign in with your new password.');
    } catch (error) {
      feedback.textContent = error?.message || 'Could not update your password. Request a new reset link and try again.';
      feedback.classList.add('error');
    } finally {
      submit.disabled = false;
    }
  });

  $all('.demo-btn').forEach(btn => btn.addEventListener('click', async () => {
    emailI.value = btn.dataset.email;
    pwI.value    = '';
    Alpine.store('loginError', '');
    restoreProductBranding();
    const user = await Data.startDemoMode(btn.dataset.email);
    if (!user) {
      Alpine.store('loginError', 'This demo role is not available in the bundled school data.');
      return;
    }
    if (Data.accountBlocked(user)) {
      Alpine.store('loginError', 'This demo account has been archived. Contact the school office.');
      return;
    }
    login(user);
  }));

  $('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const email    = emailI.value.trim().toLowerCase();
    const password = pwI.value;
    Alpine.store('loginError', '');

    const { session, error } = await Data.signIn({ email, password });
    if (!session) {
      Alpine.store('loginError', error || 'Incorrect email or password.');
      return;
    }

    const user = Data.platformUser(session.user) || Data.userForAuthUser(session.user);
    if (!user) {
      Alpine.store('loginError', 'This account has no school access or active SaaS-owner membership.');
      return;
    }
    if (!user.platformOwner && Data.accountBlocked(user)) {
      await Data.signOut();
      Alpine.store('loginError', 'This account has been archived. Contact the school office.');
      return;
    }
    login(user);
  });
}

function statusMessage(message) {
  const status = $('login-status');
  status.hidden = false;
  status.className = 'login-status muted-cell';
  status.textContent = message;
}

export function openPasswordRecovery(email = '') {
  if (email) $('login-email').value = email;
  $('landing-screen').hidden = true;
  $('login-screen').hidden = false;
  $('app-shell').hidden = true;
  openModal('auth-recovery-modal');
  $('recovery-password').focus();
}

export function login(user) {
  if (Data.tenantSlug?.() && !Data.tenantMatchesActiveSchool?.()) {
    const message = 'This account does not have access to this school. Open your own school link or contact the school office.';
    const status = $('login-status');
    if (status) { status.hidden = false; status.className = 'login-status error'; status.textContent = message; }
    Alpine.store('loginError', message);
    return false;
  }
  setCurrentUser(user);
  Data.startRealtime();
  const demoBanner = $('demo-mode-banner');
  if (demoBanner) demoBanner.hidden = !Data.isDemoMode();
  import('./pwa.js').then(({ showPWAActions }) => showPWAActions());
  $('landing-screen').hidden = true;
  $('login-screen').hidden = true;
  $('app-shell').hidden    = false;
  window.scrollTo(0, 0);
  applyTenantBranding();
  applySchoolBranding();
  buildNav(user);
  updateSidebarUser(user);
  routeToDefaultView(user);
}

export async function logout() {
  window.dispatchEvent(new Event('hma:logout'));
  await Data.signOut();
  const demoBanner = $('demo-mode-banner');
  if (demoBanner) demoBanner.hidden = true;
  setCurrentUser(null);
  resetTenantBranding();
  // The signed-out shell is product-branded again: a school name (or colours)
  // must never bleed into the public login screen.
  restoreProductBranding();
  clearPrevSessionCache();
  $('app-shell').hidden    = true;
  $('landing-screen').hidden = true;
  $('login-screen').hidden = false;
  $('login-email').value = '';
  $('login-password').value = '';
}

export function buildNav(user) {
  const items = gatedNavForUser(user);
  const groups = navGroupsForUser(user, items);
  const iconPaths = {
    Today: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    Teaching: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21z"/><path d="M4 5.5v15.5M8 7h8M8 11h8"/>',
    Classroom: '<path d="M3 4h18v13H3zM8 21h8M12 17v4M7 8h10M7 12h6"/>',
    Learning: '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 4.5v15M8 7h8M8 11h8M8 15h5"/>',
    Academics: '<path d="m12 3 9 5-9 5-9-5zM5 11v5l7 4 7-4v-5M21 8v7"/>',
    Planning: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    People: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1zM16 5.5a3 3 0 0 1 0 5.8M18 14a5 5 0 0 1 3 4.6V20h-4"/>',
    Family: '<path d="M3 11.5 12 4l9 7.5M5 10v10h14V10M9 20v-6h6v6"/>',
    School: '<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-7h6v7M8 10h.01M12 10h.01M16 10h.01"/>',
    Settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.8 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.8-1l-1.7.7-1.4-2.4 1.4-1.1a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.8-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.8 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1 0 2Z" transform="translate(-1 -1) scale(1.08)"/>',
    Dashboard: '<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="5" rx="1"/><rect x="13" y="10" width="8" height="11" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/>',
    Overview: '<path d="M3 19h18M5 16l4-5 4 3 6-8"/>',
    'Find students': '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6M11 8v6"/>',
    Schools: '<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-7h6v7"/>',
    'Onboard school': '<path d="M12 5v14M5 12h14"/><circle cx="12" cy="12" r="9"/>',
    People: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-1a6 6 0 0 1 12 0v1zM16 5.5a3 3 0 0 1 0 5.8M18 14a5 5 0 0 1 3 4.6V20h-4"/>',
    'Campus safety': '<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/>',
    Classes: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21zM4 5.5v15.5M8 7h8M8 11h8"/>',
    Subjects: '<path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/>',
    Progression: '<path d="M4 19h16M7 16V9m5 7V5m5 11v-5M5 9l7-4 5 7 3-3"/>',
    Timetable: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h3M14 14h3M8 17h3"/>',
    Attendance: '<path d="M4 19V5m0 14h16M7 14l4-4 3 2 5-6"/>',
    Analytics: '<path d="M4 19V5m0 14h16M7 14l4-4 3 2 5-6"/><circle cx="7" cy="14" r="1"/><circle cx="14" cy="12" r="1"/>',
    'My Results': '<path d="M5 3h14v18H5zM8 8h8M8 12h8M8 16h5"/>',
    Scores: '<path d="M5 3h14v18H5zM8 8h8M8 12h3M14 12h2M8 16h8"/>',
    Assignments: '<path d="M7 3h10v18H7zM10 8h4M10 12h4M10 16h4"/>',
    Lessons: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21zM4 5.5v15.5M8 7h8M8 11h8M8 15h5"/>',
    Quizzes: '<path d="M5 3h14v18H5zM9 8h6M9 12h6M9 16l2 2 4-4"/>',
    Discussions: '<path d="M4 5h16v12H9l-5 4zM8 9h8M8 13h5"/>',
    Leaderboard: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM12 13v5M8 21h8M8 17h8M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4"/>',
    Recognition: '<path d="m12 3 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.7-5 2.7.9-5.6-4-3.9 5.6-.8z"/>',
    Grading: '<path d="M4 19h16M7 16V9m5 7V5m5 11v-5"/>',
    Approvals: '<path d="M5 12l4 4L19 7"/>',
    Fees: '<path d="M5 4v16M5 4h11M5 8h9M5 12h9M5 16h9M9 20l4-4"/>',
    'Push devices': '<path d="M7 3h10v18H7zM11 18h2M9 6h6"/>',
    'Gate register': '<path d="M4 21V5l8-3 8 3v16M4 11h16M9 11v10M15 11v10M9 7h.01M15 7h.01"/>',
    'Hostel register': '<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-7h6v7M8 10h.01M12 10h.01M16 10h.01"/>'
  };
  $('main-nav').innerHTML = groups.map(group =>
    `<section class="nav-group" aria-label="${group.label}">
       <p class="nav-label">${group.label}</p>
       ${group.items.map(n =>
         `<button class="nav-item" data-page="${n.page}">
            <span class="nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${iconPaths[n.label] || iconPaths[group.label] || iconPaths.School}</svg></span>${n.label}
          </button>`
       ).join('')}
     </section>`
  ).join('') +
    '<section class="nav-group nav-account" aria-label="Account"><p class="nav-label">Account</p>' +
    '<button class="nav-item" id="nav-logout"><span class="nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17l5-5-5-5M15 12H3M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg></span>Sign out</button></section>';

  $all('.nav-item').forEach(btn => btn.addEventListener('click', () => {
    if (btn.id === 'nav-logout') { logout(); return; }
    // Import showView / renderView lazily to avoid circular deps
    import('./router.js').then(({ showView, renderView }) => {
      showView(btn.dataset.page);
      renderView(btn.dataset.page);
    });
  }));
}

function navGroupsForUser(user, items) {
  const definitions = {
    'SaaS Owner': [['Platform', ['view-owner-schools', 'view-owner-accounting', 'view-owner-onboarding', 'view-audit-log']]],
    Administrator: [
      ['Today', ['view-admin-overview', 'view-find-students']],
      ['People', ['view-admin-people', 'view-campus', 'view-admin-recognition']],
      ['Academics', ['view-admin-classes', 'view-admin-subjects', 'view-admin-progression', 'view-admin-grading', 'view-admin-fees']],
      ['Planning', ['view-admin-timetable', 'view-admin-analytics', 'view-admin-leaderboard']],
      ['Settings', ['view-admin-reports', 'view-admin-setup', 'view-admin-approvals', 'view-audit-log']]
    ],
    Teacher: [
      ['Today', ['view-subject-dashboard', 'view-find-students']],
      ['Teaching', ['view-subject-scores', 'view-teacher-lessons', 'view-teacher-quizzes', 'view-teacher-discussions']],
      ['Classroom', ['view-class-overview', 'view-class-report', 'view-class-attendance', 'view-class-feedback', 'view-admin-timetable', 'view-hod-dashboard']],
      ['Settings', ['view-teacher-devices']]
    ],
    Student: [
      ['Today', ['view-student-dashboard']],
      ['Academics', ['view-student-results', 'view-student-pathway', 'view-student-attendance', 'view-student-timetable', 'view-session-history']],
      ['Learning', ['view-student-lessons', 'view-student-quizzes', 'view-student-discussions', 'view-student-assignments']]
    ],
    Parent: [
      ['Family', ['view-parent-dashboard', 'view-parent-attendance', 'view-parent-assignments', 'view-parent-timetable', 'view-parent-fees']]
    ]
  };
  const role = user?.role === 'Administrator' ? 'Administrator'
    : ['Subject Teacher', 'Class Teacher', 'HOD'].includes(user?.role) ? 'Teacher'
    : user?.role;
  const defs = user?.role === 'Security Guard' || user?.role === 'Hostel Supervisor'
    ? [['School', items.map(item => item.page)]]
    : (definitions[role] || [['School', items.map(item => item.page)]]);
  const groups = defs.map(([label, pages]) => ({ label, items: items.filter(item => pages.includes(item.page)) }))
    .filter(group => group.items.length);
  const assigned = new Set(groups.flatMap(group => group.items.map(item => item.page)));
  const ungrouped = items.filter(item => !assigned.has(item.page));
  if (ungrouped.length) groups.push({ label: 'School', items: ungrouped });
  return groups;
}

export function updateSidebarUser(user) {
  $('sidebar-name').textContent   = user.name;
  $('sidebar-role').textContent   = displayRoleName(user);
  $('sidebar-avatar').textContent = avatarInitials(user.name);
  $('sidebar-avatar').className   = `avatar ${user.tone}`;
  $('topbar-name').textContent    = user.name.split(' ')[0];
  $('topbar-avatar').textContent  = avatarInitials(user.name);
  $('topbar-avatar').className    = `avatar sm-avatar ${user.tone}`;
  const sess = Data.session();
  const school = Data.activeSchool();
  const planLabel = school?.planName ? ` · ${school.planName}` : '';
  $('sidebar-session').textContent = user.platformOwner
    ? 'SaaS platform owner'
    : sess ? `${sess.name} · Term ${sess.currentTerm}${planLabel}` : `School account${planLabel}`;
  const notices = $('notif-btn');
  if (notices) notices.hidden = !!user.platformOwner;
}

export function routeToDefaultView(user) {
  const first = gatedNavForUser(user)[0];
  if (first) {
    import('./router.js').then(({ showView, renderView }) => {
      showView(first.page);
      renderView(first.page);
    });
  }
}

// ── Multi-tenant branding ────────────────────────────────────
// Inject the active school's logo + colors at runtime: favicon, CSS
// variables (--primary-color, --tenant-logo-url, --tenant-color-N), and a
// faded logo watermark shown only in print (report cards / fee receipts).
// Pre-login, subdomain-based branding needs server/DNS resolution + a public
// ── Tenant branding ───────────────────────────────────────────
// Derives a full 7-token palette from the school's primary_color and
// applies it as CSS custom-property overrides on :root. Only brand
// tokens are overridden — readability tokens (--paper, --white, --ink,
// --line, --muted) stay constant so text contrast is never broken.
//
// Palette mapping:
//   --academy        primary (buttons, active nav fill, input focus border)
//   --academy-soft   primary at 10% on white (chip/badge soft backgrounds)
//   --focus-ring     primary shadow ring on focus
//   --brass          warm accent at +30° hue shift (active nav icon, kbd focus outline)
//   --navy           very dark primary shade (sidebar background)
//   --sidebar-active semi-transparent primary (active nav item highlight)

// Parse any CSS hex/rgb/hsl color string to [h, s, l] in degrees/percent.
function _hexToHsl(hex) {
  let r, g, b;
  const h = hex.replace('#', '');
  if (h.length === 3) {
    r = parseInt(h[0] + h[0], 16);
    g = parseInt(h[1] + h[1], 16);
    b = parseInt(h[2] + h[2], 16);
  } else {
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  }
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let hue, sat, lit = (max + min) / 2;
  if (max === min) {
    hue = sat = 0;
  } else {
    const d = max - min;
    sat = lit > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: hue = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: hue = ((b - r) / d + 2) / 6; break;
      default: hue = ((r - g) / d + 4) / 6;
    }
  }
  return [Math.round(hue * 360), Math.round(sat * 100), Math.round(lit * 100)];
}

function _hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function _deriveSchoolPalette(primaryHex) {
  if (!primaryHex || !/^#[0-9a-fA-F]{3,6}$/.test(primaryHex)) return null;
  const [h, s, l] = _hexToHsl(primaryHex);

  // Clamp saturation and lightness so the brand color always reads well
  const ss = Math.max(30, Math.min(s, 72));  // not too washed, not too neon
  const ll = Math.max(22, Math.min(l, 52));  // dark enough for white text

  const academy      = _hslToHex(h, ss, ll);
  const academyHover = _hslToHex(h, ss, Math.max(ll - 7, 16));
  const academySoft  = `hsl(${h} ${Math.min(ss, 60)}% ${Math.min(ll + 46, 95)}%)`;
  const focusRing    = `0 0 0 3px hsl(${h} ${ss}% ${ll}% / 0.22)`;
  const brass        = _hslToHex((h + 32) % 360, Math.min(ss + 10, 75), Math.min(ll + 14, 62));
  const navy         = _hslToHex(h, Math.min(ss + 8, 40), Math.max(ll - 20, 12));
  const sidebarActive = `hsl(${h} ${ss}% 80% / 0.13)`;
  const sidebarActiveBox = `inset 3px 0 ${brass}`;

  return { academy, academyHover, academySoft, focusRing, brass, navy, sidebarActive, sidebarActiveBox, h, s: ss, l: ll };
}

const TENANT_BRAND_PROPS = [
  '--academy', '--academy-hover', '--academy-soft', '--focus-ring', '--brass', '--navy',
  '--sidebar-active-bg', '--sidebar-active-box', '--tenant-accent-2',
  '--tenant-logo-url'
];

// Restore the product's default palette before the login screen is shown.
// Without this the previous school's colours (and favicon) leak into the
// next sign-in, which is especially confusing when switching schools.
export function resetTenantBranding() {
  const root = document.documentElement;
  TENANT_BRAND_PROPS.forEach(prop => root.style.removeProperty(prop));

  document.querySelector('link[rel="icon"]')?.remove();

  const topLogo = document.getElementById('topbar-school-logo');
  if (topLogo) {
    topLogo.hidden = true;
    topLogo.removeAttribute('src');
    topLogo.removeAttribute('alt');
  }

  const watermark = document.getElementById('tenant-watermark');
  if (watermark) watermark.style.backgroundImage = '';
}

export function applyTenantBranding() {
  const school = Data.activeSchool() || Data.publicTenantBrand?.();
  if (!school) return;
  const root = document.documentElement;

  // Derive and apply full palette from primary_color
  const palette = _deriveSchoolPalette(school.primaryColor);
  if (palette) {
    root.style.setProperty('--academy',          palette.academy);
    root.style.setProperty('--academy-hover',    palette.academyHover);
    root.style.setProperty('--academy-soft',     palette.academySoft);
    root.style.setProperty('--focus-ring',       palette.focusRing);
    root.style.setProperty('--brass',            palette.brass);
    root.style.setProperty('--navy',             palette.navy);
    root.style.setProperty('--sidebar-active-bg',   palette.sidebarActive);
    root.style.setProperty('--sidebar-active-box',  palette.sidebarActiveBox);
  }

  // Additional accent colors from additionalColors[0] if present
  const accent2 = school.additionalColors?.[0];
  if (accent2 && /^#[0-9a-fA-F]{3,6}$/.test(accent2)) {
    root.style.setProperty('--tenant-accent-2', accent2);
  }

  // Favicon and top-bar logo: use the school logo if available
  const topLogo = document.getElementById('topbar-school-logo');
  if (school.logoUrl) {
    let icon = document.querySelector('link[rel="icon"]');
    if (!icon) { icon = document.createElement('link'); icon.rel = 'icon'; document.head.appendChild(icon); }
    icon.href = school.logoUrl;
    root.style.setProperty('--tenant-logo-url', `url("${school.logoUrl}")`);
    if (topLogo) { topLogo.src = school.logoUrl; topLogo.alt = `${school.name} logo`; topLogo.hidden = false; }
  } else {
    const icon = document.querySelector('link[rel="icon"]');
    if (icon) icon.removeAttribute('href');
    root.style.removeProperty('--tenant-logo-url');
    if (topLogo) {
      topLogo.hidden = true;
      topLogo.removeAttribute('src');
    }
  }

  // Watermark (print only)
  ensureWatermarkStyle();
  let wm = document.getElementById('tenant-watermark');
  if (!wm) { wm = document.createElement('div'); wm.id = 'tenant-watermark'; wm.className = 'tenant-watermark'; document.body.appendChild(wm); }
  wm.style.backgroundImage = school.logoUrl ? `url("${school.logoUrl}")` : '';
}

function ensureWatermarkStyle() {
  if (document.getElementById('tenant-watermark-style')) return;
  const style = document.createElement('style');
  style.id = 'tenant-watermark-style';
  style.textContent = `
    .tenant-watermark{display:none;position:fixed;inset:0;z-index:0;pointer-events:none;background-repeat:repeat;background-size:220px;}
    @media print{body.printing-report #tenant-watermark{display:block!important;visibility:visible!important;opacity:0.12;}}
  `;
  document.head.appendChild(style);
}

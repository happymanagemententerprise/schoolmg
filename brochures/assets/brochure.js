(function () {
  'use strict';

  // Screen / print-proof toggle. The choice is per page load, never stored.
  var viewButtons = document.querySelectorAll('[data-view]');
  viewButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      var proof = button.getAttribute('data-view') === 'proof';
      document.body.classList.toggle('print-proof', proof);
      viewButtons.forEach(function (other) {
        other.setAttribute('aria-pressed', String((other.getAttribute('data-view') === 'proof') === proof));
      });
    });
  });

  var printButton = document.querySelector('[data-print]');
  if (printButton) {
    printButton.addEventListener('click', function () { window.print(); });
  }

  // One role map is shared by the school-leaders brochure.
  var roleButtons = document.querySelectorAll('[data-role]');
  if (!roleButtons.length) { return; }

  var views = {
    administrator: {
      title: 'Administrator · the whole school',
      items: ['People, classes and subjects', 'Timetables, attendance and reports', 'Progression and analytics'],
      note: 'Illustrative local demo data'
    },
    teacher: {
      title: 'Teacher · the assigned classes',
      items: ['Score entry and gradebook', 'Lessons, quizzes and assignments', 'Attendance for your classes'],
      note: 'Illustrative local demo data'
    },
    student: {
      title: 'Student · your own record',
      items: ['Results and attendance', 'Assignments and timetable', 'Mentor and school updates'],
      note: 'Illustrative local demo data'
    },
    parent: {
      title: 'Parent · linked children only',
      items: ['Results and attendance', 'Assignments and timetable', 'School updates and mentor contact'],
      note: 'Illustrative local demo data'
    },
    security: {
      title: 'Security guard · the gate register',
      items: ['Gate check-in', 'Pickup alerts', 'Campus safety register'],
      note: 'Illustrative local demo data'
    },
    hostel: {
      title: 'Hostel supervisor · the residence register',
      items: ['Residence register', 'Check-in and checkout', 'Separate from campus safety'],
      note: 'Illustrative local demo data'
    }
  };

  var panelTitle = document.getElementById('role-panel-title');
  var panelList = document.getElementById('role-panel-list');
  var panelNote = document.getElementById('role-panel-note');
  var panel = document.getElementById('role-panel');

  function selectRole(button) {
    var view = views[button.getAttribute('data-role')];
    if (!view) { return; }
    roleButtons.forEach(function (other) {
      other.setAttribute('aria-pressed', String(other === button));
    });
    panelTitle.textContent = view.title;
    panelList.replaceChildren.apply(panelList, view.items.map(function (item) {
      var li = document.createElement('li');
      li.textContent = item;
      return li;
    }));
    panelNote.textContent = view.note;
    if (panel) { panel.setAttribute('aria-label', view.title); }
  }

  roleButtons.forEach(function (button) {
    button.addEventListener('click', function () { selectRole(button); });
  });

  // Settle the authored line-draw moment once, without hiding content by default.
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.body.classList.add('motion-ready');
  }
})();

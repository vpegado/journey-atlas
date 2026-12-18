// The journey inspector's workspace: finds journeys and states in the sidebar, and turns the
// state page's panel into tabs. Without it the pages work as they are: the sidebar lists
// everything and the panel's sections read one after another.
(function () {
  'use strict';

  // The theme switch: System, Light or Dark, kept by theme.js, which the previews follow too.
  var themeSwitch = document.querySelector('.inspector-theme');
  var themes = window.atlasInspectorTheme;
  if (themeSwitch && themes) {
    var select = themeSwitch.querySelector('select');
    select.value = themes.get() || '';
    select.addEventListener('change', function () {
      themes.set(select.value || null);
    });
    themeSwitch.hidden = false;
  }

  // The sidebar's search: "/" goes to it, Escape clears it.
  var search = document.querySelector('.inspector-search');
  var input = search && search.querySelector('input');
  var tree = document.querySelector('.inspector-tree');
  if (input && tree) {
    search.hidden = false;
    var noMatch = document.querySelector('.inspector-no-match');
    var journeys = Array.prototype.slice.call(tree.children);
    journeys.forEach(function (li) {
      var details = li.querySelector('details');
      details.dataset.open = String(details.open);
    });

    var filter = function () {
      var q = input.value.trim().toLowerCase();
      var any = false;
      journeys.forEach(function (li) {
        var details = li.querySelector('details');
        var named = details.querySelector('summary').textContent.toLowerCase().indexOf(q) !== -1;
        var shown = 0;
        details.querySelectorAll('a').forEach(function (a) {
          var hit = !q || named || a.textContent.toLowerCase().indexOf(q) !== -1;
          a.parentElement.hidden = !hit;
          if (hit) shown++;
        });
        details.querySelectorAll('.inspector-tree-stage').forEach(function (stage) {
          stage.hidden = !stage.querySelector('li:not([hidden])');
        });
        li.hidden = shown === 0;
        details.open = q ? shown > 0 : details.dataset.open === 'true';
        if (shown) any = true;
      });
      if (noMatch) noMatch.hidden = any;
    };

    input.addEventListener('input', filter);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && input.value) {
        input.value = '';
        filter();
      }
    });
    document.addEventListener('keydown', function (e) {
      var t = e.target;
      var typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName));
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        input.focus();
      }
    });
  }

  // Keep the page shown in view in a long sidebar.
  var current = document.querySelector('.inspector-tree [aria-current="page"]');
  if (current) current.scrollIntoView({ block: 'nearest' });

  // The state page's panel as tabs, named by each section's heading. The tab chosen last is
  // chosen again on the next state, so a reviewer can walk the states with the copy open.
  var KEY = 'atlas-inspector-tab';
  document.querySelectorAll('.inspector-panel').forEach(function (panel) {
    var sections = Array.prototype.slice.call(panel.querySelectorAll(':scope > .inspector-tab'));
    if (!sections.length) return;
    var list = document.createElement('div');
    list.className = 'inspector-tabs';
    list.setAttribute('role', 'tablist');
    var tabs = sections.map(function (section) {
      var tab = document.createElement('button');
      tab.type = 'button';
      tab.id = section.id + '-tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', section.id);
      tab.textContent = section.querySelector('h2').textContent;
      section.setAttribute('role', 'tabpanel');
      section.setAttribute('aria-labelledby', tab.id);
      section.tabIndex = 0;
      list.appendChild(tab);
      return tab;
    });
    var select = function (i, focus) {
      tabs.forEach(function (tab, j) {
        tab.setAttribute('aria-selected', String(i === j));
        tab.tabIndex = i === j ? 0 : -1;
        sections[j].hidden = i !== j;
      });
      if (focus) tabs[i].focus();
      try {
        sessionStorage.setItem(KEY, sections[i].dataset.tab);
      } catch (e) {
        // Storage may be off; the first tab is chosen then.
      }
    };
    list.addEventListener('click', function (e) {
      var i = tabs.indexOf(e.target.closest('[role="tab"]'));
      if (i !== -1) select(i, false);
    });
    list.addEventListener('keydown', function (e) {
      var i = tabs.indexOf(document.activeElement);
      var next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined || i === -1) return;
      e.preventDefault();
      select((next + tabs.length) % tabs.length, true);
    });
    var saved = null;
    try {
      saved = sessionStorage.getItem(KEY);
    } catch (e) {
      // As above.
    }
    var start = sections.findIndex(function (s) { return s.dataset.tab === saved; });
    panel.classList.add('is-tabbed');
    panel.insertBefore(list, panel.firstChild);
    select(Math.max(start, 0), false);
  });
})();

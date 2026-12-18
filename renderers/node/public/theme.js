// The journey inspector's theme. System follows the operating system; Light or Dark is kept in
// this browser and set as data-theme on the page before it is drawn, which the inspector's own
// styles and the design system's both follow. Loaded by the inspector's pages and by its step
// previews, which follow a change made in the inspector through the storage event.
(function () {
  'use strict';

  var KEY = 'atlas-inspector-theme';

  function read() {
    try {
      var theme = localStorage.getItem(KEY);
      return theme === 'light' || theme === 'dark' ? theme : null;
    } catch (e) {
      return null;
    }
  }

  function apply(theme) {
    var root = document.documentElement;
    if (theme) root.dataset.theme = theme;
    else delete root.dataset.theme;
  }

  apply(read());
  window.addEventListener('storage', function (e) {
    if (e.key === KEY || e.key === null) apply(read());
  });

  // For the inspector's switch: the chosen theme, or null for System, and a way to choose one.
  window.atlasInspectorTheme = {
    get: read,
    set: function (theme) {
      try {
        if (theme) localStorage.setItem(KEY, theme);
        else localStorage.removeItem(KEY);
      } catch (e) {
        // Storage may be off; the choice then lasts for this page only.
      }
      apply(theme);
    },
  };
})();

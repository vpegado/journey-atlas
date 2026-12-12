// The journey inspector's preview frame: an action moves the inspector to the state the action's
// transition leads to, instead of posting to the engine. The section lists each action's state
// page in data-targets. Actions no person fired, such as a waiting step's check, are ignored.
(function () {
  'use strict';

  var ACTION = document.currentScript.dataset.actionEvent;

  document.addEventListener(ACTION, function (e) {
    e.stopPropagation();
    if (e.detail && e.detail.auto) return;
    var section = document.getElementById('journey');
    var targets = JSON.parse((section && section.dataset.targets) || '{}');
    var href = e.detail && targets[e.detail.action];
    if (href) window.top.location.assign(href);
  }, true);
})();

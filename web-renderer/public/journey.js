// The htmx extension that connects the design system's ds-action event to the engine's events.
// A step's <section> carries hx-trigger="ds-action" and the available actions in data-actions;
// this extension posts to the action's URL, with the values a ds-form attached, as JSON.
(function () {
  'use strict';

  htmx.defineExtension('ds-journey', {
    onEvent: function (name, evt) {
      if (name !== 'htmx:configRequest') return true;
      var trigger = evt.detail.triggeringEvent;
      if (!trigger || trigger.type !== 'ds-action') return true;
      var actions = JSON.parse(evt.detail.elt.dataset.actions || '{}');
      var href = actions[trigger.detail.action];
      if (!href) {
        evt.preventDefault();
        return false;
      }
      evt.detail.path = href;
      evt.detail.headers['Content-Type'] = 'application/json';
      evt.detail.elt.dsValues = trigger.detail.values || {};
      return true;
    },
    encodeParameters: function (xhr, parameters, elt) {
      var values = elt.dsValues || {};
      elt.dsValues = null;
      return JSON.stringify(values);
    },
  });

  // After a new step is swapped in: update the title and move focus to its heading, so screen
  // readers announce the step and keyboard users start from the top of it.
  document.addEventListener('htmx:afterSettle', function (evt) {
    var section = document.getElementById('journey');
    if (!section || evt.detail.elt !== section) return;
    if (section.dataset.title) document.title = section.dataset.title;
    var step = section.querySelector('[data-renderer-notice]') || section.querySelector('[data-step]');
    if (!step) return;
    customElements.whenDefined(step.localName).then(function () {
      return step.updateComplete;
    }).then(function () {
      if (typeof step.focusHeading === 'function') step.focusHeading();
      else {
        step.setAttribute('tabindex', '-1');
        step.focus();
      }
    });
  });

  // When the renderer cannot be reached, say so above the step instead of doing nothing.
  function offline() {
    var section = document.getElementById('journey');
    if (!section || section.querySelector('[data-offline]')) return;
    var notice = document.createElement('ds-notice');
    notice.setAttribute('tone', 'critical');
    notice.setAttribute('data-offline', '');
    notice.textContent = section.lang === 'sv'
      ? 'Det gick inte att nå tjänsten. Kontrollera anslutningen och försök igen.'
      : "We couldn't reach the service. Check your connection and try again.";
    section.prepend(notice);
  }
  document.addEventListener('htmx:sendError', offline);
  document.addEventListener('htmx:responseError', offline);
  document.addEventListener('htmx:beforeRequest', function () {
    var old = document.querySelector('#journey [data-offline]');
    if (old) old.remove();
  });
})();

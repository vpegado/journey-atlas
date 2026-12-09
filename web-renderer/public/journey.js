// The htmx extension that connects the design system's ds-action event to the engine's events.
// A step's <section> carries hx-trigger="ds-action" and the available actions in data-actions;
// this extension posts to the action's URL, with the values a ds-form attached, as JSON.
(function () {
  'use strict';

  var shownState = null; // the state on screen when the last request was sent
  var pending = null; // a user action that arrived while a request was in flight

  htmx.defineExtension('ds-journey', {
    onEvent: function (name, evt) {
      if (name === 'htmx:configRequest') {
        var trigger = evt.detail.triggeringEvent;
        if (!trigger || trigger.type !== 'ds-action') return true;
        var actions = JSON.parse(evt.detail.elt.dataset.actions || '{}');
        var href = actions[trigger.detail.action];
        if (!href) {
          evt.preventDefault();
          return false;
        }
        shownState = evt.detail.elt.dataset.state || null;
        evt.detail.path = href;
        evt.detail.headers['Content-Type'] = 'application/json';
        evt.detail.elt.dsValues = trigger.detail.values || {};
      } else if (name === 'htmx:beforeSwap') {
        // The same step again, such as a waiting step with a new status: update it in place, so
        // focus, the live region and the element's timer survive. A new step replaces the old.
        var incoming = /data-state="([^"]*)"/.exec(evt.detail.serverResponse || '');
        var target = evt.detail.target;
        if (incoming && target && target.dataset && incoming[1] === target.dataset.state && !evt.detail.swapOverride) {
          evt.detail.swapOverride = 'morph';
        }
      }
      return true;
    },
    encodeParameters: function (xhr, parameters, elt) {
      var values = elt.dsValues || {};
      elt.dsValues = null;
      return JSON.stringify(values);
    },
  });

  // While a request is in flight, htmx drops new ones. A waiting step's automatic check can be
  // dropped, but not a person's click: keep the last one and send it once the step is updated.
  document.addEventListener(
    'ds-action',
    function (e) {
      var section = document.getElementById('journey');
      if (!section || !section.contains(e.target) || !section.classList.contains('htmx-request')) return;
      e.stopPropagation();
      if (!e.detail.auto) pending = e.detail.action;
    },
    true,
  );

  function replay(section, action) {
    var actions = JSON.parse(section.dataset.actions || '{}');
    if (!actions[action]) return;
    var source = section.querySelector('ds-button[action="' + CSS.escape(action) + '"]');
    // From the button itself, so a surrounding form checks and adds its fields as usual.
    (source || section).dispatchEvent(new CustomEvent('ds-action', { detail: { action: action }, bubbles: true, composed: true }));
  }

  function focusStep(step) {
    customElements
      .whenDefined(step.localName)
      .then(function () {
        return step.updateComplete;
      })
      .then(function () {
        if (typeof step.focusHeading === 'function') step.focusHeading();
        else {
          step.setAttribute('tabindex', '-1');
          step.focus();
        }
      });
  }

  // After a step is shown: update the title, and when the step is new, or the renderer added a
  // notice, move focus to it, so screen readers announce it and keyboard users start from the top.
  document.addEventListener('htmx:afterSettle', function (evt) {
    var section = document.getElementById('journey');
    if (!section || evt.detail.elt !== section) return;
    if (section.dataset.title) document.title = section.dataset.title;
    var notice = section.querySelector('[data-renderer-notice]');
    var step = notice || section.querySelector('[data-step]');
    if (step && (notice || section.dataset.state !== shownState)) focusStep(step);
    if (pending) {
      var action = pending;
      pending = null;
      replay(section, action);
    }
  });

  // When the renderer cannot be reached, say so above the step instead of doing nothing.
  function offline() {
    var section = document.getElementById('journey');
    if (!section || section.querySelector('[data-offline]')) return;
    var notice = document.createElement('ds-notice');
    notice.setAttribute('tone', 'critical');
    notice.setAttribute('data-offline', '');
    notice.textContent =
      section.lang === 'sv'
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

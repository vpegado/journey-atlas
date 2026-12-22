// The htmx extension that connects the design system's action event to the engine's events.
// The event's name is in this script's data-action-event. A step's <section> carries it in
// hx-trigger and the available actions in data-actions; this extension posts to the action's
// URL, with the values a form attached to the event, as JSON.
(function () {
  'use strict';

  var ACTION = document.currentScript.dataset.actionEvent;

  var shownState = null; // the state on screen when the last request was sent
  var pending = null; // a user action that arrived while a request was in flight
  var behind = 0; // a newer version the engine announced while a request was in flight
  var acted = null; // the action a person sent, with its values, while its request is in flight

  htmx.defineExtension('atlas-journey', {
    onEvent: function (name, evt) {
      if (name === 'htmx:configRequest') {
        var trigger = evt.detail.triggeringEvent;
        if (!trigger || trigger.type !== ACTION) return true;
        var actions = JSON.parse(evt.detail.elt.dataset.actions || '{}');
        var href = actions[trigger.detail.action];
        if (!href) {
          evt.preventDefault();
          return false;
        }
        shownState = evt.detail.elt.dataset.state || null;
        if (!travel && !trigger.detail.auto) acted = { action: trigger.detail.action, values: trigger.detail.values || {} };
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
        // A fetch after a change that finds the version already on screen changes nothing, so a
        // notice the renderer showed, or what the person was typing, stays.
        if (evt.detail.requestConfig && evt.detail.requestConfig.headers['Journey-Sync'] && target && target.dataset) {
          var etag = /data-etag="([^"]*)"/.exec(evt.detail.serverResponse || '');
          if (etag && etag[1].replaceAll('&quot;', '"') === target.dataset.etag) evt.detail.shouldSwap = false;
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
    ACTION,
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
    var source = section.querySelector('[data-action="' + CSS.escape(action) + '"]');
    // From the button itself, so a surrounding form checks and adds its fields as usual.
    (source || section).dispatchEvent(new CustomEvent(ACTION, { detail: { action: action }, bubbles: true, composed: true }));
  }

  // Every window that shows an instance follows it, wherever it changes: in another window, on
  // another device or by a timer. While the window is visible it listens to the instance's change
  // stream, whose first event is the current version, and fetches the current step whenever the
  // stream is ahead of the step on screen. ETags are "v<n>", where n grows by one with each
  // transition. A hidden window closes its stream, so it holds no connection, and opens it again
  // when it is shown, which also catches it up.
  var source = null;
  var sourceUrl = null;

  function version(etag) {
    var m = /v(\d+)/.exec(etag || '');
    return m ? Number(m[1]) : 0;
  }

  function instanceOf(section) {
    return section.dataset.etag ? section.getAttribute('hx-post') : null;
  }

  function sync(section) {
    if (!instanceOf(section)) return;
    shownState = section.dataset.state || null;
    htmx.ajax('GET', instanceOf(section), { source: section, target: section, swap: 'outerHTML', headers: { 'Journey-Sync': '1' } });
  }

  function changed(url, e) {
    var section = document.getElementById('journey');
    if (!section || instanceOf(section) + '/changes' !== url) return;
    var announced = version(JSON.parse(e.data).etag);
    if (announced <= version(section.dataset.etag)) return;
    if (section.classList.contains('htmx-request')) behind = Math.max(behind, announced);
    else sync(section);
  }

  // Opens, keeps or closes the stream for what is on screen. A finished journey needs none.
  function follow() {
    var section = document.getElementById('journey');
    var instance = section && !section.dataset.outcome && instanceOf(section);
    var url = instance && document.visibilityState === 'visible' ? instance + '/changes' : null;
    if (url === sourceUrl) return;
    if (source) source.close();
    source = null;
    sourceUrl = url;
    if (!url || typeof EventSource !== 'function') return;
    source = new EventSource(url);
    source.addEventListener('change', function (e) {
      changed(url, e);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var section = document.getElementById('journey');
    if (section) record(section);
    follow();
  });
  document.addEventListener('visibilitychange', follow);
  // A page the browser kept and shows again, such as on going back from a journey this one called,
  // has an old step: ask for its address again, which leads to the current one.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) location.reload();
  });

  function focusStep(step) {
    // A custom element may still be loading; a plain element is ready now.
    var ready = step.localName.indexOf('-') > 0 ? customElements.whenDefined(step.localName) : Promise.resolve();
    ready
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
    record(section);
    follow();
    if (pending) {
      var action = pending;
      pending = null;
      behind = 0;
      replay(section, action);
    } else if (behind > version(section.dataset.etag)) {
      behind = 0;
      sync(section);
    } else behind = 0;
  });

  // The browser's back and forward buttons move the journey where its state machine allows. A
  // person's action that leads to another state adds a history entry at the step's address, and
  // the entry keeps the action and its values, and the stage. Going to an entry whose stage the
  // step on screen can enter, as its `data-enter` says, sends the event that enters it, however
  // far back or forward the entry is. Otherwise back sends the step's `back` event, and forward
  // sends the entry's action again with the same values, each only when the step lists it. When
  // none applies, or while a request is in flight, the browser goes back to the entry it left, so
  // the address bar always shows the step on screen. Entries count up from 0 in `i`.
  var index = 0; // the position of the entry on screen
  var travel = null; // the entry a back or forward step is going to, while its request is in flight
  var bouncing = false; // a history step the script took itself, to undo one it refused

  function entry(section, i, via) {
    return {
      atlas: { i: i, instance: instanceOf(section), state: section.dataset.state || null, stage: section.dataset.stage || null, via: via || null },
    };
  }

  // Puts the step on screen in the address bar and the browser's history.
  function record(section) {
    var address = section.dataset.address;
    var current = history.state && history.state.atlas;
    var action = acted;
    acted = null;
    if (!address || !instanceOf(section)) return abandon();
    if (travel) {
      index = travel.i;
      history.replaceState(entry(section, travel.i, travel.via), '', address);
      travel = null;
    } else if (action && current && current.instance === instanceOf(section) && current.state !== section.dataset.state) {
      index = current.i + 1;
      history.pushState(entry(section, index, action), '', address);
    } else {
      var same = current && current.instance === instanceOf(section);
      index = same ? current.i : 0;
      history.replaceState(entry(section, index, same ? current.via : null), '', address);
    }
  }

  // A back or forward step that did not lead to a step: go back to the entry on screen.
  function abandon() {
    if (!travel) return;
    var delta = index - travel.i;
    travel = null;
    bouncing = true;
    history.go(delta);
  }

  window.addEventListener('popstate', function (e) {
    if (bouncing) {
      bouncing = false;
      return;
    }
    var to = e.state && e.state.atlas;
    var section = document.getElementById('journey');
    if (!to || !section || !instanceOf(section)) return;
    // An entry of another instance, from before a journey went on to the next one: show it.
    if (to.instance !== instanceOf(section)) return location.reload();
    var delta = to.i - index;
    if (delta === 0) return;
    var actions = JSON.parse(section.dataset.actions || '{}');
    var enter = JSON.parse(section.dataset.enter || '{}');
    var move = null;
    if (to.stage && enter[to.stage] && actions[enter[to.stage].event]) move = { action: enter[to.stage].event, values: enter[to.stage].values || {} };
    else if (delta === -1 && actions.back) move = { action: 'back', values: {} };
    else if (delta === 1 && to.via && actions[to.via.action]) move = to.via;
    if (!move || travel || section.classList.contains('htmx-request')) {
      bouncing = true;
      history.go(-delta);
      return;
    }
    travel = { i: to.i, via: to.via };
    section.dispatchEvent(new CustomEvent(ACTION, { detail: { action: move.action, values: move.values }, bubbles: true, composed: true }));
  });

  // When the renderer cannot be reached, say so above the step instead of doing nothing, with the
  // notice the renderer put in the section's template, in the step's language.
  function offline() {
    var section = document.getElementById('journey');
    var template = section && section.querySelector('template[data-offline-notice]');
    if (!template || section.querySelector('[data-offline]')) return;
    var notice = template.content.firstElementChild;
    if (notice) template.after(notice.cloneNode(true));
  }
  document.addEventListener('htmx:sendError', offline);
  document.addEventListener('htmx:responseError', offline);
  document.addEventListener('htmx:sendError', abandon);
  document.addEventListener('htmx:responseError', abandon);
  document.addEventListener('htmx:beforeRequest', function () {
    var old = document.querySelector('#journey [data-offline]');
    if (old) old.remove();
  });
})();

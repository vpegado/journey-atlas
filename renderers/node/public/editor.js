// The journey editor in the browser: keeps the draft in this browser's storage, posts each change
// with the draft to the renderer, and swaps in the redrawn editor. The renderer keeps no drafts.
// What is shown follows the address's hash: #journey, #state=<name>, #problems or #download.
(function () {
  'use strict';

  var root = document.getElementById('atlas-editor');
  if (!root) return;
  var endpoint = root.dataset.endpoint;
  var key = 'atlas-draft:' + root.dataset.journey;
  var draft = JSON.parse(document.getElementById('atlas-draft').textContent);
  var busy = false;
  var queued = null;

  var selected = function () {
    return decodeURIComponent(location.hash.slice(1)) ? location.hash.slice(1) : 'journey';
  };

  var store = function () {
    try {
      localStorage.setItem(key, JSON.stringify(draft));
    } catch (e) {
      // Storage full or off: the draft lives only in this page until it is downloaded.
    }
  };

  var post = function (request) {
    if (busy) {
      queued = request;
      return;
    }
    busy = true;
    root.setAttribute('aria-busy', 'true');
    var panel = root.querySelector('.editor-panel');
    var scroll = panel ? panel.scrollTop : 0;
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request),
    })
      .then(function (res) {
        if (!res.ok) throw new Error('The editor answered ' + res.status);
        return res.json();
      })
      .then(function (answer) {
        root.innerHTML = answer.html;
        draft = answer.draft;
        store();
        if (answer.select !== selected()) history.replaceState(null, '', '#' + answer.select);
        var next = root.querySelector('.editor-panel');
        if (next) next.scrollTop = scroll;
      })
      .catch(function (err) {
        root.insertAdjacentHTML('afterbegin', '<p class="editor-banner" role="alert"></p>');
        root.firstChild.textContent = err.message;
      })
      .finally(function () {
        busy = false;
        root.removeAttribute('aria-busy');
        if (queued) {
          var again = queued;
          queued = null;
          again.draft = draft;
          post(again);
        }
      });
  };

  var download = function (name, text) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
    }, 1000);
  };

  // Each form names its operation; its fields are the operation's. An unticked box is posted as false.
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form.dataset || !form.dataset.op || !root.contains(form)) return;
    e.preventDefault();
    var op = { op: form.dataset.op };
    new FormData(form).forEach(function (value, name) {
      op[name] = String(value);
    });
    form.querySelectorAll('input[type=checkbox]').forEach(function (box) {
      if (!box.checked) op[box.name] = 'false';
    });
    post({ draft: draft, select: selected(), op: op });
  });

  window.addEventListener('hashchange', function () {
    post({ draft: draft, select: selected() });
  });

  document.addEventListener('click', function (e) {
    var button = e.target.closest && e.target.closest('button[data-editor]');
    if (!button) return;
    var action = button.dataset.editor;
    if (action === 'save-draft') download(root.dataset.journey + '.draft.json', JSON.stringify(draft, null, 2));
    else if (action === 'keep') post({ draft: draft, select: selected(), op: { op: 'rebase' } });
    else if (action === 'restart' && window.confirm(button.textContent + '?')) {
      localStorage.removeItem(key);
      post({ draft: null, select: 'journey' });
    }
  });

  document.addEventListener('change', function (e) {
    if (!e.target.matches || !e.target.matches('input[data-editor=open-draft]') || !e.target.files[0]) return;
    e.target.files[0].text().then(function (text) {
      post({ draft: JSON.parse(text), select: 'journey' });
    });
  });

  // Start from the draft kept in this browser, if there is one for this journey.
  var kept = null;
  try {
    kept = JSON.parse(localStorage.getItem(key));
  } catch (e) {
    kept = null;
  }
  if (kept && kept.id === draft.id) {
    draft = kept;
    post({ draft: draft, select: selected() });
  } else if (selected() !== 'journey') post({ draft: draft, select: selected() });
})();

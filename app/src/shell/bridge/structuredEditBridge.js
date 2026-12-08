// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Structured edit bridge for AUTHORED Napkin apps. Injected by the viewer
// (trusted). Unlike the legacy bridge it does NOT patch rendered HTML — it
// writes the DATA layer via clan://patch-data with attribution
// (agent: human, pinned: true), so human edits are co-equal, typed entries in
// the decision chain (the provenance-native co-authorship model).
//
// Two ways an authored app participates:
//  1. Declarative: annotate elements with data-clan-field="dot.path" (and
//     optionally data-clan-type="number"). In edit mode the bridge makes them
//     editable and commits the value on blur.
//  2. Programmatic: call window.clan.patchData(path, value, opts) directly, or
//     window.clan.apiProxy(kind, input) for AI inference, etc.
//
// On a successful write the bridge updates window.__CLAN__.data in place and
// dispatches a `clan:dataupdated` CustomEvent — no iframe reload, so the app's
// own state is preserved.
//
// napkin-host reads this file (crates/napkin-host/src/frame.rs, include_str!)
// and puts it in the frame page as it is, after these leading `//` lines. The
// frame golden (crates/napkin-host/tests/frame_golden.rs) holds its bytes.

(function() {
  var clanScheme = window.navigator.userAgent.includes('Windows') ? 'http://clan.localhost' : 'clan://localhost';
  if (window.__clan_structured_bridge) return;
  window.__clan_structured_bridge = true;
  window.__CLAN__ = window.__CLAN__ || { data: {} };
  window.__clan_edit_mode = false;

  function setByPath(obj, path, value) {
    var parts = path.split('.');
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var k = parts[i];
      if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    cur[parts[parts.length - 1]] = value;
  }
  function getByPath(obj, path) {
    return path.split('.').reduce(function(o, k) { return (o == null) ? undefined : o[k]; }, obj);
  }
  function nest(path, value) {
    var root = {};
    setByPath(root, path, value);
    return root;
  }

  // RFC 7386 JSON merge patch, as napkin-host's json_merge applies it: objects merge key by key, null deletes, anything else replaces.
  function mergePatch(target, patch) {
    Object.keys(patch).forEach(function(k) {
      var v = patch[k];
      if (v === null) { delete target[k]; return; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
        mergePatch(target[k], v);
      } else {
        target[k] = v;
      }
    });
    return target;
  }
  // The same, with the arrays at appendKeys ('review.edits') added to rather than replaced, as the host does.
  function mergeAppending(target, patch, appendKeys) {
    if (!appendKeys.length) return mergePatch(target, patch);
    var rest = JSON.parse(JSON.stringify(patch)), adds = [];
    appendKeys.forEach(function(k) {
      var parts = k.split('.'), cur = rest;
      for (var i = 0; i < parts.length - 1; i++) { cur = cur && typeof cur === 'object' ? cur[parts[i]] : undefined; }
      var last = parts[parts.length - 1];
      if (!cur || typeof cur !== 'object' || !(last in cur)) return;
      adds.push([k, cur[last]]);
      delete cur[last];
    });
    mergePatch(target, rest);
    adds.forEach(function(a) {
      var have = getByPath(target, a[0]);
      setByPath(target, a[0], (Array.isArray(have) ? have : have == null ? [] : [have]).concat(a[1]));
    });
    return target;
  }

  // patchData('dot.path', value, opts)  OR  patchData({k:v, ...}, opts) for a
  // multi-field write recorded as ONE attributed decision.
  function patchData(path, value, opts) {
    var patchObj, isObj = (path !== null && typeof path === 'object');
    if (isObj) { patchObj = path; opts = value || {}; } else { opts = opts || {}; patchObj = nest(path, value); }
    var body = {
      patch: patchObj,
      agent: opts.actor || 'human',
      action: opts.action || 'edit',
      rationale: opts.rationale || '',
      pinned: opts.pinned !== false
    };
    // A person's structured reasoning, in the spec's shape; the host checks it.
    if (opts.reasoning) body.reasoning = opts.reasoning;
    // What the write changed, as addresses on this document (`<doc>#board.ideas.<id>.theme`), and what it rests on: the host takes
    // both (/patch-data), so a person's decision names the leaf it set and an agent step can tell which paths that person holds.
    if (Array.isArray(opts.targets) && opts.targets.length) body.targets = opts.targets;
    if (Array.isArray(opts.cites) && opts.cites.length) body.cites = opts.cites;
    // Arrays the write adds to rather than replaces ('review.edits'): the host lays the document's array in front of the patch's
    // items, so a write that sends only its new entry never drops one another tab wrote meanwhile.
    var appendKeys = Array.isArray(opts.append_keys) ? opts.append_keys.filter(function(k) { return typeof k === 'string' && k; }) : [];
    if (appendKeys.length) body.append_keys = appendKeys;
    // What the page showed at each field when the person began ({'insight': <value then>}): the host holds a field someone else changed
    // meanwhile as a second version for a person to pick, instead of writing over it (multi-user-sync, the field picker).
    if (opts.read && typeof opts.read === 'object' && !Array.isArray(opts.read)) body.read = opts.read;
    return fetch(clanScheme + '/patch-data', { method: 'POST', body: JSON.stringify(body) })
      .then(function(r) { return r.json(); })
      .then(function(res) {
        if (res && res.ok && Array.isArray(res.contested) && res.contested.length) {
          // Some of it was held as a second version (or joined an open one): the page reads the document as the host now has it.
          window.dispatchEvent(new CustomEvent('clan:contested', { detail: { paths: res.contested, contests: res.contests || [], applied: res.applied !== false } }));
          return refreshData('contested').then(function() { return res; });
        }
        if (res && res.ok) {
          // The page's copy takes the patch as the host did: a JSON merge patch (nested objects merged, null removes a key). Replacing
          // each top-level key dropped its other fields: an 'Edit beats' write of run.decisions wiped run.gate on the page until a reload.
          if (isObj || appendKeys.length) { mergeAppending(window.__CLAN__.data, patchObj, appendKeys); }
          else { setByPath(window.__CLAN__.data, path, value); }
          window.dispatchEvent(new CustomEvent('clan:dataupdated', { detail: {} }));
        }
        return res;
      });
  }

  // The document as the host holds it now (clan://document-now), into the page's copy: after a write held as a second version, and,
  // for a page that follows other people's writes (followRemote), whenever the shell says this document changed.
  function refreshData(source) {
    return fetch(clanScheme + '/document-now')
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(doc) {
        if (doc && doc.data && typeof doc.data === 'object') {
          window.__CLAN__.data = doc.data;
          if (doc.edits) window.__CLAN__.edits = doc.edits;
          window.dispatchEvent(new CustomEvent('clan:dataupdated', { detail: { source: source || 'remote', version: doc.version } }));
        }
        return doc;
      }, function() { return null; });
  }

  function apiProxy(kind, payload) {
    return fetch(clanScheme + '/api-proxy', {
      method: 'POST',
      body: JSON.stringify({ request_kind: kind || 'agent', payload: payload })
    }).then(function(r) { return r.json(); })
      .then(function(res) {
        // When the host applied a middleware change it hands back the document
        // as it now stands. Refresh from the host's copy, the way patchData
        // refreshes from its own merge, so the view re-renders.
        if (res && res.clan && res.clan.data) {
          window.__CLAN__.data = res.clan.data;
          window.dispatchEvent(new CustomEvent('clan:dataupdated', { detail: { source: 'middleware', version: res.clan.version } }));
        }
        return res;
      });
  }

  function uploadAsset(name, bytes, agent) {
    var q = '?name=' + encodeURIComponent(name) + (agent ? '&agent=' + encodeURIComponent(agent) : '');
    return fetch(clanScheme + '/upload-asset' + q, { method: 'POST', body: bytes })
      .then(function(r) { return r.json(); });
  }

  function fork(agents, contexts) {
    return fetch(clanScheme + '/fork', { method: 'POST', body: JSON.stringify({ agents: agents, contexts: contexts }) })
      .then(function(r) { return r.json(); });
  }

  function setTitle(title) {
    return fetch(clanScheme + '/set-title', { method: 'POST', body: JSON.stringify({ title: title }) })
      .then(function(r) { return r.json(); });
  }

  function requestSave() {
    return fetch(clanScheme + '/request-save', { method: 'POST' }).then(function(r) { return r.json(); });
  }

  function setContext(markdown, append) {
    return fetch(clanScheme + '/set-context', { method: 'POST', body: JSON.stringify({ markdown: markdown, append: !!append }) })
      .then(function(r) { return r.json(); });
  }

  // Export a standalone document. kind is 'html' | 'pdf'; the host stashes the
  // HTML and the shell runs a native save dialog to pick the destination.
  function exportDoc(kind, filename, html) {
    return fetch(clanScheme + '/export', { method: 'POST', body: JSON.stringify({ kind: kind, filename: filename, html: html }) })
      .then(function(r) { return r.json(); });
  }

  // Who is signed in, as the host acts for them: { actor: 'human:<id>', id,
  // name } — name is null until the host knows one. Asked of the shell once
  // ("clan:me?" → "clan:me"); null when there is no shell to answer (the app
  // opened on its own), so the app can fall back to asking the person.
  var mePromise = null;
  function me() {
    if (mePromise) return mePromise;
    mePromise = new Promise(function(resolve) {
      if (window.parent === window) { resolve(null); return; }
      var timer = setTimeout(function() { done(null); }, 2000);
      function done(v) {
        clearTimeout(timer);
        window.removeEventListener('message', onMe);
        if (v) { window.__CLAN__.me = v; }
        resolve(v);
      }
      function onMe(e) {
        if (e.source !== window.parent || !e.data || e.data.type !== 'clan:me') return;
        done(e.data.actor ? { actor: e.data.actor, id: e.data.id, name: e.data.name || null, agency: e.data.agency || null } : null);
      }
      window.addEventListener('message', onMe);
      window.parent.postMessage({ type: 'clan:me?' }, '*');
    });
    return mePromise;
  }

  // Public API authored apps can call.
  window.clan = {
    me: me,
    data: function() { return window.__CLAN__.data; },
    patchData: patchData,
    apiProxy: apiProxy,
    uploadAsset: uploadAsset,
    fork: fork,
    setTitle: setTitle,
    requestSave: requestSave,
    setContext: setContext,
    exportDoc: exportDoc,
    refreshData: refreshData,
    // A page that shows other people's writes as they land asks for them: followRemote(true). Off by default.
    followRemote: function(on) { window.__clan_follow_remote = on !== false; },
    isEditing: function() { return window.__clan_edit_mode; }
  };

  // Scoped host capabilities — populated ONLY for trusted (signed) apps. An
  // untrusted app sees window.napkin.trusted === false and no privileged
  // methods. The allowlist is host-enforced; this just mirrors it.
  window.napkin = { trusted: false, allowed: [] };
  fetch(clanScheme + '/capabilities').then(function(r){ return r.json(); }).then(function(c){
    window.napkin.trusted = !!c.trusted;
    window.napkin.allowed = c.allowed || [];
    if ((c.allowed || []).indexOf('notify') !== -1) {
      window.napkin.notify = function(title, body) {
        return fetch(clanScheme + '/notify', { method: 'POST', body: JSON.stringify({ title: title, body: body }) })
          .then(function(r){ return r.json(); });
      };
    }
    if ((c.allowed || []).indexOf('set-theme') !== -1) {
      // Recolor the viewer chrome (trusted apps only). colors: {accent, teal, bg, surface, text}
      window.napkin.setTheme = function(colors) {
        return fetch(clanScheme + '/set-theme', { method: 'POST', body: JSON.stringify(colors || {}) })
          .then(function(r){ return r.json(); });
      };
    }
    window.dispatchEvent(new CustomEvent('napkin:ready', { detail: c }));
  }).catch(function(){});

  // ── Colour scheme, pushed by the shell ────────────────────────────────────
  // Cosmetic only, and one-way: the shell tells the app what it is wearing.
  // An app styles html[data-color-scheme="light"] or listens for
  // 'clan:colorscheme'; one that does neither keeps its own palette.
  function applyColorScheme(scheme) {
    if (scheme !== 'light' && scheme !== 'dark') return;
    document.documentElement.setAttribute('data-color-scheme', scheme);
    document.documentElement.style.colorScheme = scheme;
    window.__CLAN__ = window.__CLAN__ || {};
    window.__CLAN__.colorScheme = scheme;
    window.dispatchEvent(new CustomEvent('clan:colorscheme', { detail: { scheme: scheme } }));
  }
  window.addEventListener('message', function(e) {
    if (e.source !== window.parent) return;
    var m = e.data;
    if (m && m.type === 'clan:colorscheme') applyColorScheme(m.scheme);
    // The shell changed the document outside the app (a client's answer, a
    // suggestion settled): the app reads it again as after its own write.
    if (m && m.type === 'clan:dataupdated') {
      window.dispatchEvent(new CustomEvent('clan:dataupdated', { detail: { source: 'shell' } }));
    }
    // Someone else wrote this document (the shell heard it on its event stream): a page that follows remote writes reads it again.
    if (m && m.type === 'clan:remote-data' && window.__clan_follow_remote) refreshData('remote');
    // The shell is about to compose an export from this document's markup,
    // which for a client-rendered app is the empty shell it started as. Offer
    // the app the job first: call preventDefault() on clan:export to take it,
    // then deliver through clan.exportDoc as usual.
    if (m && m.type === 'clan:export-request') {
      var ev = new CustomEvent('clan:export', {
        detail: { kind: m.kind }, cancelable: true,
      });
      var claimed = !window.dispatchEvent(ev);
      window.parent.postMessage(
        { type: 'clan:export-ack', id: m.id, handled: claimed }, '*');
    }
  });

  // --- Declarative data-clan-field editing ---
  function fieldValue(el) {
    var raw = (el.textContent || '').trim();
    if (el.getAttribute('data-clan-type') === 'number') {
      var n = Number(raw);
      return isNaN(n) ? raw : n;
    }
    return raw;
  }

  function activate() {
    document.querySelectorAll('[data-clan-field]').forEach(function(el) {
      if (!el.dataset.clanFieldSetup) {
        el.dataset.clanFieldSetup = 'true';
        el.dataset.origOutline = el.style.outline || '';
        el.addEventListener('focus', function() {
          if (!window.__clan_edit_mode) return;
          el.__clanOrig = fieldValue(el);
        });
        el.addEventListener('blur', function() {
          if (!window.__clan_edit_mode) return;
          el.removeAttribute('contenteditable');
          var v = fieldValue(el);
          if (v === el.__clanOrig) return;
          patchData(el.getAttribute('data-clan-field'), v, { actor: 'human', pinned: true, action: 'edit field' });
        });
        el.addEventListener('keydown', function(e) {
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
        });
        el.addEventListener('click', function() {
          if (!window.__clan_edit_mode) return;
          el.setAttribute('contenteditable', 'true');
          el.focus();
        });
      }
      el.style.outline = '2px solid rgba(99,102,241,0.55)';
      el.style.cursor = 'text';
    });
  }
  function deactivate() {
    document.querySelectorAll('[data-clan-field]').forEach(function(el) {
      el.style.outline = el.dataset.origOutline || '';
      el.style.cursor = '';
      el.removeAttribute('contenteditable');
    });
  }

  // ── Edit mode, pushed by the shell ───────────────────────────────────────
  // The shell posts { type: 'clan:edit-mode', active } on every load and on
  // every change (features/edit-mode-pushed.clan); the page no longer asks
  // clan://edit-mode on a timer. While on, fields the app draws later are
  // wired as they appear, as the old poll's every-tick activate() did.
  var fieldWatch = null;
  var fieldWatchDue = false;
  function watchFields(on) {
    if (!on) {
      if (fieldWatch) { fieldWatch.disconnect(); fieldWatch = null; }
      return;
    }
    if (fieldWatch || typeof MutationObserver === 'undefined') return;
    fieldWatch = new MutationObserver(function() {
      if (fieldWatchDue) return;
      fieldWatchDue = true;
      setTimeout(function() {
        fieldWatchDue = false;
        if (window.__clan_edit_mode) activate();
      }, 0);
    });
    fieldWatch.observe(document.documentElement, { childList: true, subtree: true });
  }
  function applyEditMode(active) {
    if (active !== window.__clan_edit_mode) {
      window.__clan_edit_mode = active;
      window.dispatchEvent(new CustomEvent('clan:editmode', { detail: { active: active } }));
      if (active) activate(); else deactivate();
    } else if (active) {
      activate();
    }
    watchFields(active);
  }
  window.addEventListener('message', function(e) {
    if (e.source !== window.parent) return;
    var m = e.data;
    if (m && m.type === 'clan:edit-mode') applyEditMode(m.active === true);
  });
})();

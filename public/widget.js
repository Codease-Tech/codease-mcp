/*
 * CodEase Process Assistant: a widget plugged into the CodEase Chat Shell (codease-shell).
 * Add it to the shell's module list like this:
 *   {"id":"mcp-process","name":"Process Assistant","widgetUrl":"https://<server>/widget.js"}
 *
 *   init(ctx): visible to everyone for now (the visibility rule will come from RPC via ctx.payload).
 *   mount(root, ctx): draws the chat UI into the Shadow DOM root given by the shell. The server address is this script's own origin.
 * Language: UI strings follow ctx.locale ('tr' | 'en' | 'de' | 'fi', English fallback); the raw ctx.culture is sent to the
 * server as `X-Codease-Culture`, so server messages and the assistant's answers use the user's CodEase language too.
 * The catalogs below are injected by the server from src/i18n when it serves this file.
 * All model/user text is rendered with textContent; innerHTML is never used.
 */
(function () {
  'use strict';

  // Filled in by the server (src/i18n, keys without the 'widget.' prefix); left as a string when the file is opened raw.
  var CATALOGS = '__CODEASE_I18N__';

  /** UI strings for a locale, falling back to English per key. */
  function stringsFor(locale) {
    var all = typeof CATALOGS === 'object' && CATALOGS ? CATALOGS : {};
    var en = all.en || {};
    var own = all[locale] || {};
    var out = {};
    for (var key in en) if (Object.prototype.hasOwnProperty.call(en, key)) out[key] = own[key] || en[key];
    return out;
  }

  var script = document.currentScript;
  var base = (script && script.src ? new URL('.', script.src).href : location.origin).replace(/\/+$/, '');

  if (!window.CodeaseShell) {
    if (window.console) console.warn('[codease-mcp] CodeaseShell not found; the widget only works inside the CodEase Chat Shell.');
    return;
  }

  var CSS =
    ':host{all:initial}*{box-sizing:border-box}' +
    '.panel{height:100%;display:flex;flex-direction:column;font:400 14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1c2430;background:#fff}' +
    '.top{display:flex;align-items:center;justify-content:space-between;padding:8px 14px;border-bottom:1px solid #e3e8ef;font-weight:600}' +
    '.top button{font:inherit;font-weight:400;font-size:12px;border:1px solid #cfd6e0;background:#fff;border-radius:6px;padding:3px 10px;cursor:pointer}' +
    '.list{flex:1;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:10px}' +
    '.m{max-width:78%;padding:8px 12px;border-radius:10px;white-space:pre-wrap;word-break:break-word}' +
    '.m.me{align-self:flex-end;background:#1f6feb;color:#fff}' +
    '.m.assistant{align-self:flex-start;background:#f0f3f8}' +
    '.m.error{align-self:flex-start;background:#fdecea;color:#8a1f17}' +
    '.status{align-self:flex-start;font-size:12px;color:#6b7684}' +
    '.confirm{align-self:flex-start;max-width:90%;border:2px solid #e65100;background:#fff8f0;border-radius:10px;padding:10px 12px}' +
    '.confirm b{display:block;margin-bottom:4px}' +
    '.confirm pre{margin:6px 0;max-height:180px;overflow:auto;background:#fff;border:1px solid #f0d9c4;border-radius:6px;padding:6px;font:12px/1.4 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word}' +
    '.confirm button{font:inherit;padding:5px 14px;border-radius:6px;border:1px solid #cfd6e0;background:#fff;cursor:pointer;margin-right:8px}' +
    '.confirm button.yes{background:#1f6feb;color:#fff;border-color:#1f6feb}' +
    '.confirm .result{font-size:12px;color:#6b7684}' +
    '.bottom{display:flex;gap:8px;padding:10px 14px;border-top:1px solid #e3e8ef}' +
    'textarea{flex:1;resize:none;font:inherit;padding:8px 10px;border:1px solid #cfd6e0;border-radius:8px;min-height:40px;max-height:140px}' +
    '.send{font:inherit;padding:0 16px;border:0;border-radius:8px;background:#1f6feb;color:#fff;cursor:pointer}' +
    '.send[disabled]{opacity:.5;cursor:default}';

  function el(name, cls, text) {
    var e = document.createElement(name);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** Headers of a chat request: token, tenant root and the user's raw CodEase culture (the server reduces it to a locale). */
  function requestHeaders(ctx, token) {
    var headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token, 'x-codease-root': ctx.codeaseRoot };
    if (ctx.culture) headers['x-codease-culture'] = ctx.culture;
    else if (ctx.locale) headers['x-codease-culture'] = ctx.locale;
    return headers;
  }

  var abortController = null;

  function init(ctx) {
    ctx.show(true);
  }

  function mount(host, ctx) {
    var text = stringsFor(ctx.locale);
    var sessionId = null;
    var busy = false;

    var style = document.createElement('style');
    style.textContent = CSS;
    host.appendChild(style);

    var root = el('div', 'panel');
    var parent = el('div', 'top');
    parent.appendChild(el('span', '', ''));
    var newChat = el('button', '', text.newChat);
    newChat.type = 'button';
    parent.appendChild(newChat);
    var list = el('div', 'list');
    list.setAttribute('role', 'log');
    list.setAttribute('aria-live', 'polite');
    var bottom = el('div', 'bottom');
    var input = document.createElement('textarea');
    input.rows = 1;
    input.placeholder = text.placeholder;
    var push = el('button', 'send', text.send);
    push.type = 'button';
    bottom.appendChild(input);
    bottom.appendChild(push);
    root.appendChild(parent);
    root.appendChild(list);
    root.appendChild(bottom);
    host.appendChild(root);

    function append(cls, content) {
      var m = el('div', 'm ' + cls, content);
      list.appendChild(m);
      list.scrollTop = list.scrollHeight;
      return m;
    }

    function setBusy(d) {
      busy = d;
      push.disabled = d;
    }

    /** Shows the assistant's pending CodEase change with Approve / Decline; the answer goes to POST /api/confirm. */
    function askConfirm(data) {
      var box = el('div', 'confirm');
      box.appendChild(el('b', '', text.confirmTitle));
      box.appendChild(el('div', '', text.confirmTool.replace('{tool}', data.tool)));
      box.appendChild(el('pre', '', data.details || ''));
      var yes = el('button', 'yes', text.approve);
      var no = el('button', '', text.reject);
      yes.type = 'button';
      no.type = 'button';
      box.appendChild(yes);
      box.appendChild(no);
      list.appendChild(box);
      list.scrollTop = list.scrollHeight;

      function answer(approve) {
        yes.disabled = true;
        no.disabled = true;

        Promise.resolve(ctx.getToken()).then(function (token) {
          return fetch(base + '/api/confirm', {
            method: 'POST',
            headers: requestHeaders(ctx, token),
            body: JSON.stringify({ sessionId: data.sessionId, id: data.id, approve: approve }),
          });
        }).then(function (res) {
          if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.message || text.requestFailed.replace('{status}', String(res.status))); });
          box.textContent = '';
          box.appendChild(el('div', 'result', (approve ? text.approved : text.declined).replace('{tool}', data.tool)));
        }).catch(function (e) {
          yes.disabled = false;
          no.disabled = false;
          append('error', (e && e.message) || text.connectionError);
        });
      }

      yes.addEventListener('click', function () { answer(true); });
      no.addEventListener('click', function () { answer(false); });
    }

    function handleEvent(event, data, state) {
      if (event === 'status') {
        if (!state.line) state.line = el('div', 'status');
        state.line.textContent = data.text;
        list.appendChild(state.line);
      } else if (event === 'confirm') {
        askConfirm(data);
      } else if (event === 'chunk') {
        if (!state.bubble) state.bubble = append('assistant', '');
        state.bubble.textContent += data.text;
      } else if (event === 'done') {
        if (!state.bubble) state.bubble = append('assistant', '');
        state.bubble.textContent = data.text;
        sessionId = data.sessionId || sessionId;
        state.done = true;
      } else if (event === 'error') {
        append('error', data.message || text.genericError);
        state.done = true;
      }
      list.scrollTop = list.scrollHeight;
    }

    // SSE: events are separated by a blank line; chunks may split an event.
    function readStream(res, state) {
      var reader = res.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';

      function splitEvents() {
        var last;
        while ((last = buffer.indexOf('\n\n')) >= 0) {
          var block = buffer.slice(0, last);
          buffer = buffer.slice(last + 2);
          var event = /^event: (.*)$/m.exec(block);
          var data = /^data: (.*)$/m.exec(block);
          if (!event || !data) continue;
          try { handleEvent(event[1], JSON.parse(data[1]), state); } catch (e) { /* a broken event is skipped */ }
        }
      }

      function read() {
        return reader.read().then(function (r) {
          if (r.value) buffer += decoder.decode(r.value, { stream: !r.done });
          splitEvents();
          return r.done ? null : read();
        });
      }

      return read();
    }

    function send() {
      var message = input.value.trim();
      if (!message || busy) return;

      input.value = '';
      append('me', message);
      setBusy(true);
      abortController = new AbortController();
      var state = { line: null, bubble: null, done: false };

      Promise.resolve(ctx.getToken()).then(function (token) {
        if (!token) throw new Error(text.noToken);

        return fetch(base + '/api/chat', {
          method: 'POST',
          headers: requestHeaders(ctx, token),
          body: JSON.stringify({ text: message, sessionId: sessionId || undefined }),
          signal: abortController.signal,
        });
      }).then(function (res) {
        if (res.ok) return readStream(res, state);

        return res.json().catch(function () { return {}; }).then(function (j) {
          throw new Error(j.message || text.requestFailed.replace('{status}', String(res.status)));
        });
      }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        append('error', (e && e.message) || text.connectionError);
      }).then(function () {
        if (state.line && state.line.parentNode) state.line.parentNode.removeChild(state.line);
        setBusy(false);
        input.focus();
      });
    }

    push.addEventListener('click', send);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    newChat.addEventListener('click', function () {
      if (abortController) abortController.abort();
      sessionId = null;
      list.textContent = '';
      setBusy(false);
    });

    append('assistant', text.greeting);
  }

  function unmount() {
    if (abortController) abortController.abort();
  }

  window.CodeaseShell.register({ id: 'mcp-process', init: init, mount: mount, unmount: unmount });
})();

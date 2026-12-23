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
    ':host{all:initial;display:block;width:100%;height:100%;min-height:0}*{box-sizing:border-box}[hidden]{display:none!important}' +
    '.shell{--sheet:#fff;--paper:#f0f4f9;--hover:#e3e8ef;--ink:#1f1f1f;--ink-weak:#5f6368;--line:#c9cdd2;--blue:#0b57d0;--blue-deep:#0842a0;--blue-tint:#d3e3fd;--on-blue:#fff;--on-tint:#041e49;--bubble:#e9eef6;--red:#b3261e;--red-tint:#fceeee;--warn:#7a4d00;--warn-tint:#fff4dc;--g1:#4285f4;--g2:#9b72cb;--g3:#d96570;' +
    'height:100%;display:flex;flex-direction:column;color-scheme:light;font:400 15px/1.65 "Google Sans Text","Google Sans",Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--sheet);-webkit-font-smoothing:antialiased}' +
    '.shell[data-theme="dark"]{--sheet:#131314;--paper:#1e1f20;--hover:#333537;--ink:#e3e3e3;--ink-weak:#9aa0a6;--line:#444746;--blue:#a8c7fa;--blue-deep:#d3e3fd;--blue-tint:#1f3760;--on-blue:#062e6f;--on-tint:#d3e3fd;--bubble:#333537;--red:#f2b8b5;--red-tint:#3a2020;--warn:#ffd98a;--warn-tint:#3a2f14;color-scheme:dark}' +
    '.shell{container-type:inline-size;position:relative}' +
    '.main{flex:1;min-height:0;display:grid;grid-template-columns:300px minmax(0,1fr);transition:grid-template-columns .2s ease}' +
    '.main[data-apps="collapsed"]{grid-template-columns:72px minmax(0,1fr)}' +
    '.chat{position:relative;min-height:0;display:flex;flex-direction:column}' +
    '.chat>*{width:100%;max-width:680px;margin-inline:auto}' +
    '.chat>.messages{max-width:none;margin-inline:0}' +
    '.apps{min-height:0;overflow-x:hidden;overflow-y:auto;display:flex;flex-direction:column;background:var(--paper);padding:0 12px}' +
    '.apps-head{position:sticky;top:0;z-index:1;flex:none;height:88px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 0 24px 12px;background:var(--paper)}' +
    '.brand{display:inline-flex;align-items:center;min-width:0}.brand-logo{display:block;height:22px;width:auto}.brand-logo.for-dark{display:none}' +
    '.shell[data-theme="dark"] .brand-logo.for-light{display:none}.shell[data-theme="dark"] .brand-logo.for-dark{display:block}' +
    '.apps-toggle{flex:none;width:40px;height:40px;border:0;border-radius:50%;background:none;color:var(--ink-weak);cursor:pointer;display:grid;place-items:center}' +
    '.apps-toggle:hover{background:var(--hover);color:var(--ink)}' +
    '.apps-body{flex:1;padding-bottom:12px}' +
    '.menu-item{display:flex;align-items:center;gap:12px;width:100%;margin-top:8px;padding:10px 16px;border:0;border-radius:999px;background:none;text-align:left;font:inherit;font-size:12pt;font-weight:300;color:var(--ink);cursor:pointer}' +
    '.menu-item svg{flex:none;color:var(--ink-weak)}.menu-item:hover{background:var(--hover)}' +
    '.apps-title{font-size:12pt;font-weight:300;color:var(--ink-weak);padding:20px 16px 8px}' +
    '.chats{list-style:none;margin:0;padding:0}' +
    '.chat-row{display:flex;align-items:center;border-radius:999px}.chat-row:hover{background:var(--hover)}.chat-row.is-current{background:var(--blue-tint);color:var(--on-tint)}' +
    '.chat-name{flex:1;min-width:0;display:block;padding:9px 16px;border:0;background:none;text-align:left;font:inherit;font-size:12pt;font-weight:300;line-height:1.4;color:inherit;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.chat-del{flex:none;width:32px;height:32px;margin-right:4px;border:0;border-radius:50%;background:none;color:inherit;font-size:18px;line-height:1;cursor:pointer;opacity:0}' +
    '.chat-row:hover .chat-del,.chat-del:focus-visible{opacity:.7}.chat-del:hover{opacity:1}' +
    '.quiet{color:var(--ink-weak);font-size:13px;padding:6px 16px}' +
    '.main[data-apps="collapsed"] .apps-body,.main[data-apps="collapsed"] .brand{display:none}.main[data-apps="collapsed"] .apps-head{justify-content:center;padding:0 0 24px}' +
    '.chat{padding-top:var(--shell-top,0px)}' +
    '@container (max-width:700px){.main{display:block;position:relative}.chat{height:100%}.apps{position:absolute;z-index:5;top:0;bottom:0;left:0;width:86%;max-width:340px;border-radius:0 20px 20px 0;box-shadow:0 12px 40px rgba(0,0,0,.28)}.main[data-apps="collapsed"] .apps{display:none}.opener{display:grid!important}}' +
    '.opener{display:none;position:absolute;z-index:4;top:10px;left:10px}' +
    '.messages{flex:1;min-height:0;overflow-y:auto;padding:16px 16px 12px;display:flex;flex-direction:column;gap:24px}' +
    '.msg{overflow-wrap:anywhere}' +
    '.msg.user{align-self:flex-end;max-width:85%;padding:12px 20px;background:var(--bubble);border-radius:24px 6px 24px 24px;white-space:pre-wrap}' +
    '.msg.assistant{font-size:16px;line-height:1.75}' +
    '.msg.assistant p{margin:0 0 10px}.msg.assistant p:last-child{margin-bottom:0}' +
    '.msg.assistant ul,.msg.assistant ol{margin:4px 0 10px;padding-left:24px}.msg.assistant li{margin:3px 0}' +
    '.msg.assistant strong{font-weight:600}' +
    '.tablewrap{overflow-x:auto;margin:6px 0 10px}.msg.assistant table{border-collapse:collapse;font-size:14px}.msg.assistant th,.msg.assistant td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}.msg.assistant th{background:var(--paper);font-weight:600}' +
    '.msg.assistant em{font-style:italic}.msg.assistant .md-h{font-size:17px;margin:14px 0 6px}.msg.assistant blockquote{margin:6px 0;padding:2px 14px;border-left:3px solid var(--line);color:var(--ink-weak)}.msg.assistant hr{border:0;border-top:1px solid var(--line);margin:12px 0}.msg.assistant pre{margin:6px 0 10px;padding:10px 12px;border-radius:12px;background:var(--paper);overflow:auto;font:13px/1.45 ui-monospace,Menlo,monospace;white-space:pre}' +
    '.msg.assistant code{font:13px/1.4 ui-monospace,Menlo,monospace;background:var(--paper);border-radius:6px;padding:1px 5px}' +
    '.msg.error{font-size:14px;color:var(--red);background:var(--red-tint);padding:12px 16px;border-radius:16px}' +
    '.open{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:14px;font-weight:500;border:0;border-radius:999px;background:var(--blue-tint);color:var(--on-tint);padding:4px 14px;margin:2px 2px;cursor:pointer;text-decoration:none}' +
    '.open:hover{filter:brightness(.96)}' +
    '.status{align-self:flex-start;font-size:13px;color:var(--ink-weak)}' +
    '.confirm{align-self:stretch;border-radius:20px;background:var(--warn-tint);color:var(--warn);padding:14px 18px}' +
    '.confirm b{display:block;margin-bottom:2px;font-weight:600}' +
    '.confirm pre{margin:8px 0;max-height:180px;overflow:auto;background:var(--sheet);color:var(--ink);border-radius:12px;padding:8px 10px;font:12px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word}' +
    '.confirm .row{display:flex;gap:8px;flex-wrap:wrap}' +
    '.btn{font:inherit;font-size:14px;font-weight:500;padding:8px 18px;border:1px solid var(--line);border-radius:999px;background:transparent;color:var(--ink);cursor:pointer}' +
    '.btn:hover{background:var(--hover)}.btn:disabled{opacity:.55;cursor:default}' +
    '.btn.primary{background:var(--blue);border-color:var(--blue);color:var(--on-blue)}.btn.primary:hover{background:var(--blue-deep);border-color:var(--blue-deep)}' +
    '.confirm .result{font-size:13px}' +
    '.hero{display:none;text-align:center;font-size:36px;font-weight:500;line-height:1.2;letter-spacing:-.01em;padding:0 16px 4px;margin-block:0;background:linear-gradient(90deg,var(--g1) 10%,var(--g2) 50%,var(--g3) 90%);-webkit-background-clip:text;background-clip:text;color:transparent}' +
    '.hero-mark{display:none;width:min(432px,64vw,48vh);height:auto;aspect-ratio:9/8;margin:0 auto -24px}.hero-mark canvas,.hero-mark svg{display:block;width:100%;height:100%}.hero-mark .mark-fallback{padding:28px 40px}' +
    '.chat>.composer{max-width:none;margin-inline:24px;width:auto}' +
    '.composer{flex:none;display:grid;grid-template-columns:minmax(0,1fr) auto auto;grid-template-areas:"field field field" "hint mode send";align-items:center;gap:0 8px;margin-bottom:20px;padding:14px 14px 12px 20px;border-radius:24px;background:var(--sheet);border:1px solid var(--line);box-shadow:0 4px 24px rgba(80,70,200,.10)}' +
    '.composer textarea{grid-area:field}.composer .hint{grid-area:hint;font-size:13px;color:var(--ink-weak);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.composer .mode{grid-area:mode}.composer .send{grid-area:send}' +
    'textarea{border:0;background:transparent;color:inherit;resize:none;font:inherit;font-size:16px;line-height:1.5;padding:8px 0;min-height:40px;max-height:180px;outline:none}' +
    'textarea::placeholder{color:var(--ink-weak)}' +
    '.send{width:40px;height:40px;border:0;border-radius:50%;background:var(--blue);color:var(--on-blue);display:grid;place-items:center;cursor:pointer}' +
    '.send:hover{background:var(--blue-deep)}.send[disabled]{opacity:.4;cursor:default}' +
    '.shell[data-empty="true"] .chat{gap:20px}' +
    '.shell[data-empty="true"] .hero-mark{margin-top:auto}.shell[data-empty="true"] .hero{margin-bottom:auto}' +
    '.shell[data-empty="true"] .hero-mark{display:block}.shell[data-empty="true"] .hero{display:block}.shell[data-empty="true"] .messages{display:none}' +
    ':focus-visible{outline:2px solid var(--blue);outline-offset:2px}' +
    'textarea:focus,textarea:focus-visible{outline:none}' +
    '.composer:focus-within{box-shadow:inset 0 0 0 1px var(--line)}' +
    '.mode{align-self:end;height:40px;max-width:150px;border:0;border-radius:999px;background:transparent;color:var(--ink-weak);font:inherit;font-size:13px;font-weight:500;padding:0 8px;cursor:pointer}' +
    '.mode:hover{background:var(--hover);color:var(--ink)}.mode option{color:#1f1f1f;background:#fff}' +
    '.confirm .lines{margin:6px 0;padding:0;list-style:none;font-size:14px;color:var(--ink);overflow-wrap:anywhere;white-space:pre-wrap}' +
    '.confirm .raw-toggle{font:inherit;font-size:13px;border:0;background:none;color:inherit;text-decoration:underline;cursor:pointer;padding:2px 0;margin:2px 0 6px}' +
    '.note{align-self:flex-start;font-size:13px;color:var(--ink-weak)}';

  function el(name, cls, text) {
    var e = document.createElement(name);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  var SVG = 'http://www.w3.org/2000/svg';

  function icon(d) {
    var svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }
  var ICON_MENU = 'M4 7h16M4 12h16M4 17h16';
  var ICON_PLUS = 'M12 5v14M5 12h14';

  /** Chat history lives in this browser only (localStorage, per CodEase address); the server keeps no transcripts. */
  var MAX_CHATS = 30;
  var MAX_TEXT = 8000;
  function loadChats(key) {
    try { var v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function saveChats(key, chats) {
    try { localStorage.setItem(key, JSON.stringify(chats.slice(0, MAX_CHATS))); } catch (e) { /* storage disabled or full */ }
  }

  /** The round "send" arrow, built with DOM calls (no innerHTML anywhere in this file). */
  function arrowIcon() {
    var svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', 'M10 16V4m0 0-5 5m5-5 5 5');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  /**
   * Renders assistant text safely (only textContent / createElement): paragraphs, "- " lists, **bold**, `code`, and http(s)
   * links as an "open in CodEase" button that goes through ctx.open (the shell minimizes itself and navigates).
   */
  function renderRich(box, source, openUrl, openLabel) {
    while (box.firstChild) box.removeChild(box.firstChild);

    // **bold**, __bold__, *italic*, _italic_, `code`, http(s) links; bold/italic may contain each other and code.
    var INLINE = /\*\*(\S(?:[\s\S]*?\S)?)\*\*|__(\S(?:[\s\S]*?\S)?)__|`([^`]+)`|(https?:\/\/[^\s)<>"']+)|\*(\S(?:[^*\n]*?\S)?)\*|\b_(\S(?:[^_\n]*?\S)?)_\b/g;
    function inline(parent, line) {
      var re = new RegExp(INLINE.source, 'g');
      var at = 0;
      var m;
      while ((m = re.exec(line))) {
        if (m.index > at) parent.appendChild(document.createTextNode(line.slice(at, m.index)));
        at = m.index + m[0].length;
        if (m[1] !== undefined || m[2] !== undefined) { var strong = el('strong'); inline(strong, m[1] !== undefined ? m[1] : m[2]); parent.appendChild(strong); }
        else if (m[3] !== undefined) parent.appendChild(el('code', '', m[3]));
        else if (m[4] !== undefined) {
          var link = el('a', 'open', openLabel);
          link.href = m[4];
          link.title = m[4];
          link.addEventListener('click', (function (url) { return function (e) { e.preventDefault(); openUrl(url); }; })(m[4]));
          parent.appendChild(link);
        } else { var em = el('em'); inline(em, m[5] !== undefined ? m[5] : m[6]); parent.appendChild(em); }
      }
      if (at < line.length) parent.appendChild(document.createTextNode(line.slice(at)));
    }

    var list = null;
    var table = null;
    var fence = null;
    function cells(line) { return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
    String(source).split('\n').forEach(function (raw) {
      var line = raw.replace(/\s+$/, '');
      if (/^\s*\|.*\|\s*$/.test(line)) {
        list = null;
        if (/^[\s|:\-]+$/.test(line)) return; // the header separator row
        if (!table) {
          var wrap = el('div', 'tablewrap');
          table = el('table');
          wrap.appendChild(table);
          box.appendChild(wrap);
          table.header = true;
        }
        var tr = el('tr');
        cells(line).forEach(function (c) {
          var td = el(table.header ? 'th' : 'td');
          inline(td, c.replace(/<br\s*\/?>/gi, ' '));
          tr.appendChild(td);
        });
        table.appendChild(tr);
        table.header = false;
        return;
      }
      table = null;
      if (/^\s*```/.test(line)) { fence = fence ? null : el('pre'); if (fence) box.appendChild(fence); return; }
      if (fence) { fence.appendChild(document.createTextNode((fence.textContent ? '\n' : '') + raw)); return; }
      var bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
      var numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      if (bullet || numbered) {
        var kind = bullet ? 'ul' : 'ol';
        if (!list || list.nodeName.toLowerCase() !== kind) { list = el(kind); if (numbered && numbered[1] !== '1') list.start = Number(numbered[1]); box.appendChild(list); }
        var li = el('li');
        inline(li, bullet ? bullet[1] : numbered[2]);
        list.appendChild(li);
        return;
      }
      list = null;
      if (!line.trim()) return;
      var heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
      if (heading) { var h = el('p', 'md-h'); var hs = el('strong'); inline(hs, heading[1].replace(/\s*#+\s*$/, '')); h.appendChild(hs); box.appendChild(h); return; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { box.appendChild(el('hr')); return; }
      var quote = /^\s*>\s?(.*)$/.exec(line);
      var p = el(quote ? 'blockquote' : 'p');
      inline(p, quote ? quote[1] : line);
      box.appendChild(p);
    });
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

    var root = el('div', 'shell');
    root.setAttribute('data-empty', 'true');
    root.setAttribute('data-theme', ctx.theme || 'light');
    if (ctx.onTheme) ctx.onTheme(function (theme) { root.setAttribute('data-theme', theme); });
    var main = el('div', 'main');
    var apps = el('nav', 'apps');
    apps.setAttribute('aria-label', text.historyTitle);
    var appsHead = el('div', 'apps-head');
    var brand = el('div', 'brand');
    brand.setAttribute('role', 'heading');
    brand.setAttribute('aria-level', '2');
    ['light', 'dark'].forEach(function (v) {
      var img = el('img', 'brand-logo for-' + v);
      img.src = base + '/branding/logo-' + v;
      img.alt = text.brand;
      img.height = 22;
      brand.appendChild(img);
    });
    var toggle = el('button', 'apps-toggle');
    toggle.type = 'button';
    toggle.appendChild(icon(ICON_MENU));
    appsHead.appendChild(brand);
    appsHead.appendChild(toggle);
    var appsBody = el('div', 'apps-body');
    var newChat = el('button', 'menu-item');
    newChat.type = 'button';
    newChat.appendChild(icon(ICON_PLUS));
    newChat.appendChild(el('span', '', text.newChat));
    var historyTitle = el('div', 'apps-title', text.historyTitle);
    var chatList = el('ul', 'chats');
    appsBody.appendChild(newChat);
    appsBody.appendChild(historyTitle);
    appsBody.appendChild(chatList);
    apps.appendChild(appsHead);
    apps.appendChild(appsBody);
    var opener = el('button', 'apps-toggle opener');
    opener.type = 'button';
    opener.appendChild(icon(ICON_MENU));
    var chat = el('div', 'chat');
    var list = el('div', 'messages');
    list.setAttribute('role', 'log');
    list.setAttribute('aria-live', 'polite');
    var heroMark = el('div', 'hero-mark');
    heroMark.setAttribute('aria-hidden', 'true');
    var hero = el('h1', 'hero', text.hero);
    var composer = el('form', 'composer');
    var input = document.createElement('textarea');
    input.rows = 1;
    input.placeholder = text.placeholder;
    input.setAttribute('aria-label', text.placeholder);
    var push = el('button', 'send');
    push.type = 'submit';
    push.setAttribute('aria-label', text.send);
    push.appendChild(arrowIcon());
    var mode = document.createElement('select');
    mode.className = 'mode';
    mode.setAttribute('aria-label', text.modeLabel);
    [['ask', text.modeAsk, text.modeAskHint], ['auto', text.modeAuto, text.modeAutoHint], ['full', text.modeFull, text.modeFullHint]].forEach(function (m) {
      var o = el('option', '', m[1]);
      o.value = m[0];
      o.title = m[2];
      mode.appendChild(o);
    });
    var modeKey = 'codease-mcp:approval-mode';
    var modeStored = null;
    try { modeStored = localStorage.getItem(modeKey); } catch (e) { /* storage disabled */ }
    mode.value = modeStored === 'ask' || modeStored === 'auto' || modeStored === 'full' ? modeStored : 'full';
    mode.title = text.modeLabel;
    mode.addEventListener('change', function () {
      try { localStorage.setItem(modeKey, mode.value); } catch (e) { /* storage disabled */ }
    });
    composer.appendChild(input);
    composer.appendChild(el('span', 'hint', text.hint));
    composer.appendChild(mode);
    composer.appendChild(push);
    chat.appendChild(list);
    chat.appendChild(heroMark);
    chat.appendChild(hero);
    chat.appendChild(composer);
    chat.appendChild(opener);
    main.appendChild(apps);
    main.appendChild(chat);
    root.appendChild(main);
    host.appendChild(root);

    // History: this browser only. current = the open chat record; carry = transcript sent once when an old chat is continued.
    var storeKey = 'codease-mcp:chats:' + (ctx.codeaseRoot || '');
    var chats = loadChats(storeKey);
    var current = null;
    var carry = null;
    var appsKey = 'codease-mcp:apps-collapsed';
    var collapsed;
    try { collapsed = localStorage.getItem(appsKey); } catch (e) { collapsed = null; }
    var hostWidth = ((host && host.host) || host || {}).clientWidth || window.innerWidth || 0;
    var narrow = hostWidth > 0 && hostWidth < 700;
    collapsed = narrow ? true : collapsed === '1';

    function setCollapsed(value, remember) {
      collapsed = value;
      main.setAttribute('data-apps', value ? 'collapsed' : 'open');
      var label = value ? text.menuExpand : text.menuCollapse;
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('aria-expanded', String(!value));
      toggle.title = label;
      opener.setAttribute('aria-label', text.menuExpand);
      if (remember) { try { localStorage.setItem(appsKey, value ? '1' : '0'); } catch (e) { /* storage disabled */ } }
    }
    setCollapsed(collapsed, false);
    toggle.addEventListener('click', function () { setCollapsed(!collapsed, true); });
    opener.addEventListener('click', function () { setCollapsed(false, false); });

    function remember(role, content) {
      if (!current) {
        current = { id: String(Date.now()) + Math.random().toString(36).slice(2, 7), title: '', updated: 0, messages: [] };
        chats.unshift(current);
      }
      if (!current.title && role === 'user') current.title = content.replace(/\s+/g, ' ').slice(0, 60);
      current.messages.push({ role: role, text: String(content).slice(0, MAX_TEXT) });
      current.updated = Date.now();
      chats.sort(function (a, b) { return b.updated - a.updated; });
      saveChats(storeKey, chats);
      renderChats();
    }

    function renderChats() {
      chatList.textContent = '';
      if (chats.length === 0) { chatList.appendChild(el('li', 'quiet', text.noChats)); return; }
      chats.forEach(function (c) {
        var row = el('li', 'chat-row' + (c === current ? ' is-current' : ''));
        var open = el('button', 'chat-name', c.title || text.newChat);
        open.type = 'button';
        open.title = c.title;
        open.addEventListener('click', function () { openChat(c); });
        var del = el('button', 'chat-del', '\u00d7');
        del.type = 'button';
        del.setAttribute('aria-label', text.deleteChat);
        del.title = text.deleteChat;
        del.addEventListener('click', function () {
          chats = chats.filter(function (x) { return x !== c; });
          saveChats(storeKey, chats);
          if (current === c) resetChat();
          else renderChats();
        });
        row.appendChild(open);
        row.appendChild(del);
        chatList.appendChild(row);
      });
    }

    function resetChat() {
      if (abortController) abortController.abort();
      sessionId = null;
      current = null;
      carry = null;
      list.textContent = '';
      setEmpty(true);
      setBusy(false);
      renderChats();
    }

    function openChat(c) {
      if (busy) return;
      resetChat();
      current = c;
      carry = c.messages.filter(function (m) { return m.role !== 'auto'; }).slice(-12);
      c.messages.forEach(function (m) {
        if (m.role !== 'auto') append(m.role === 'user' ? 'user' : 'assistant', m.text);
      });
      renderChats();
      if (narrow) setCollapsed(true, false);
    }

    // The rotating 3D C mark of the empty chat (mark3d.js, same file as the assistant's): loaded on first display, stopped while messages are shown.
    var markReady = null;
    function markOf(on) {
      if (!on && !markReady) return;
      if (!markReady) {
        markReady = Promise.resolve().then(function () { return import(base + '/mark3d.js'); }).then(function (m) { return m.mountMark(heroMark); }).catch(function () { return null; });
      }
      markReady.then(function (mark) { if (mark) { if (on) mark.start(); else mark.stop(); } });
    }
    function setEmpty(empty) { root.setAttribute('data-empty', empty ? 'true' : 'false'); markOf(empty); }

    function openUrl(url) { if (ctx.open) ctx.open(url); }

    function append(cls, content) {
      setEmpty(false);
      var m = el('div', 'msg ' + cls);
      if (cls === 'assistant') renderRich(m, content, openUrl, text.openInCodease);
      else m.textContent = content;
      list.appendChild(m);
      list.scrollTop = list.scrollHeight;
      return m;
    }

    function setBusy(d) {
      busy = d;
      push.disabled = d;
    }

    /** Shows the assistant's pending CodEase change with Approve / Decline; the answer goes to POST /api/confirm. */
    function askConfirm(data, answered) {
      setEmpty(false);
      var box = el('div', 'confirm');
      box.appendChild(el('b', '', text.confirmTitle));
      box.appendChild(el('div', '', data.title || text.confirmTool.replace('{tool}', data.tool)));
      if (data.lines && data.lines.length) {
        var ul = el('ul', 'lines');
        data.lines.forEach(function (l) { ul.appendChild(el('li', '', l)); });
        box.appendChild(ul);
      }
      var raw = el('pre', '', data.details || '');
      raw.hidden = true;
      var rawToggle = el('button', 'raw-toggle', text.showRaw);
      rawToggle.type = 'button';
      rawToggle.addEventListener('click', function () {
        raw.hidden = !raw.hidden;
        rawToggle.textContent = raw.hidden ? text.showRaw : text.hideRaw;
      });
      box.appendChild(rawToggle);
      box.appendChild(raw);
      var row = el('div', 'row');
      var yes = el('button', 'btn primary', text.approve);
      var no = el('button', 'btn', text.reject);
      yes.type = 'button';
      no.type = 'button';
      row.appendChild(yes);
      row.appendChild(no);
      box.appendChild(row);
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
          answered();
        }).catch(function (e) {
          yes.disabled = false;
          no.disabled = false;
          append('error', (e && e.message) || text.connectionError);
        });
      }

      yes.addEventListener('click', function () { answer(true); });
      no.addEventListener('click', function () { answer(false); });
    }

    // The one progress line of a running turn; always the last item of the list.
    function showThinking(state) {
      if (state.done) return;
      if (!state.line) state.line = el('div', 'status', text.thinking);
      list.appendChild(state.line);
      list.scrollTop = list.scrollHeight;
    }

    function hideThinking(state) {
      if (state.line && state.line.parentNode) state.line.parentNode.removeChild(state.line);
    }

    function handleEvent(event, data, state) {
      if (event === 'status') {
        showThinking(state);
      } else if (event === 'confirm') {
        hideThinking(state); // waiting for the user, not thinking
        askConfirm(data, function () { showThinking(state); });
      } else if (event === 'chunk') {
        state.raw += data.text;
        if (!state.bubble) state.bubble = append('assistant', state.raw);
        else renderRich(state.bubble, state.raw, openUrl, text.openInCodease);
        showThinking(state);
      } else if (event === 'done') {
        if (!state.bubble) state.bubble = append('assistant', data.text);
        else renderRich(state.bubble, data.text, openUrl, text.openInCodease);
        sessionId = data.sessionId || sessionId;
        remember('assistant', data.text || state.raw);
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
      input.style.height = '';
      append('user', message);
      remember('user', message);
      var outgoing = message;
      if (carry && !sessionId) {
        outgoing = text.previousChat + '\n' + carry.map(function (m) { return (m.role === 'user' ? '> ' : '') + m.text; }).join('\n\n').slice(-6000) + '\n\n' + text.newMessage + '\n' + message;
      }
      carry = null;
      setBusy(true);
      abortController = new AbortController();
      var state = { line: null, bubble: null, raw: '', done: false };
      showThinking(state);

      Promise.resolve(ctx.getToken()).then(function (token) {
        if (!token) throw new Error(text.noToken);

        return fetch(base + '/api/chat', {
          method: 'POST',
          headers: requestHeaders(ctx, token),
          body: JSON.stringify({ text: outgoing, sessionId: sessionId || undefined, approvalMode: mode.value }),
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
        state.done = true;
        hideThinking(state);
        setBusy(false);
        input.focus();
      });
    }

    composer.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    input.addEventListener('input', function () {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 180) + 'px';
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    newChat.addEventListener('click', function () { resetChat(); if (narrow) setCollapsed(true, false); });
    renderChats();
    markOf(true);
  }

  function unmount() {
    if (abortController) abortController.abort();
  }

  window.CodeaseShell.register({ id: 'mcp-process', init: init, mount: mount, unmount: unmount });
})();

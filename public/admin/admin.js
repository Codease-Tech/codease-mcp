(function () {
  'use strict';

  var I18n = window.CodeaseAdminI18n;
  var picked = I18n.pickLocale({ cookie: document.cookie, stored: I18n.storedLocale(), navigatorLanguage: navigator.language });
  var locale = picked.locale;
  var text = I18n.stringsFor(locale);

  function $(id) { return document.getElementById(id); }

  /** Writes the UI strings of the current locale into every element marked with data-i18n. */
  function applyLanguage() {
    text = I18n.stringsFor(locale);
    document.documentElement.lang = locale;
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      var value = text[nodes[i].getAttribute('data-i18n')];
      if (value) nodes[i].textContent = value;
    }
    $('language').value = locale;
    showProvider();
  }

  // With a readable CodEase cultPref cookie the language follows CodEase; otherwise the user may pick one.
  $('language-box').hidden = picked.source === 'cookie';
  $('language').addEventListener('change', function () {
    locale = I18n.reduce($('language').value) || 'en';
    I18n.storeLocale(locale);
    applyLanguage();
  });
  applyLanguage();

  function notice(box, type, message) {
    box.hidden = !message;
    box.className = 'notice ' + type;
    box.textContent = message || '';
  }

  function api(method, path, body) {
    var headers = { 'x-codease-culture': locale };
    if (body) headers['content-type'] = 'application/json';

    return fetch('/admin/api/' + path, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (!res.ok) { var e = new Error(j.message || I18n.format(text.requestFailed, { status: res.status })); e.status = res.status; throw e; }
        return j;
      });
    });
  }

  function tenantsToText(list) {
    return (list || []).map(function (t) { return t.address + (t.writeEnabled === false ? ' | read-only' : ''); }).join('\n');
  }

  function textToTenants(value) {
    return value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean).map(function (line) {
      var parts = line.split('|');
      return {
        address: parts[0].trim(),
        writeEnabled: (parts[1] || '').trim().toLowerCase() !== 'read-only',
      };
    });
  }

  function lines(value) { return value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean); }

  function showProvider() {
    var provider = $('settings-provider').value;
    ['anthropic', 'openrouter', 'gemini'].forEach(function (p) { $('key-' + p).hidden = p !== provider; });
    $('settings-model-hint').textContent = { anthropic: text.modelHintAnthropic, gemini: text.modelHintGemini }[provider] || text.modelHint;
  }

  // The field is always emptied (the server never sends a key back), so the saved state is spelled out below it.
  function showKey(id, masked) {
    $(id).value = '';
    $(id).placeholder = masked || text.keyNotSet;
    $(id + '-state').textContent = masked ? text.keySaved.replace('{key}', masked) : text.keyNotSet;
  }

  // Each provider spells model names its own way: a name that cannot belong to the chosen one is replaced by a suggestion.
  var MODELS = {
    anthropic: { fits: /^(anthropic\/)?claude-/, suggested: 'claude-opus-5-6' },
    openrouter: { fits: /\//, suggested: 'anthropic/claude-opus-5.6' },
    gemini: { fits: /^(google\/)?gemini-/, suggested: 'gemini-pro-latest' },
  };

  $('settings-provider').addEventListener('change', function () {
    var model = MODELS[$('settings-provider').value];
    if (!model.fits.test($('settings-model').value.trim())) $('settings-model').value = model.suggested;
    showProvider();
  });

  var LOGOS = ['light', 'dark'];

  function refreshLogos() {
    LOGOS.forEach(function (v) { $('logo-' + v + '-preview').src = '/branding/logo-' + v + '?t=' + Date.now(); });
  }

  function sendLogo(variant, method, body) {
    return fetch('/admin/api/branding/logo-' + variant, { method: method, body: body, credentials: 'same-origin', headers: { 'x-codease-culture': locale, 'content-type': 'application/octet-stream' } })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (j) {
          if (!res.ok) throw new Error(j.message || I18n.format(text.requestFailed, { status: res.status }));
          notice($('logo-notice'), 'ok', text.logoSaved);
          refreshLogos();
        });
      })
      .catch(function (e) { notice($('logo-notice'), 'error', e.message); });
  }

  LOGOS.forEach(function (v) {
    $('logo-' + v + '-file').addEventListener('change', function (e) {
      var file = e.target.files[0];
      e.target.value = '';
      if (file) sendLogo(v, 'PUT', file);
    });
    $('logo-' + v + '-reset').addEventListener('click', function () { sendLogo(v, 'DELETE'); });
  });

  function showSettings(s) {
    var operator = s.scope === 'operator';
    $('operator-fields').hidden = !operator;
    if (operator) refreshLogos();
    $('tenant-fields').hidden = operator;

    if (!operator) {
      $('tenant-write').checked = s.writeEnabled === true;
      return;
    }

    $('settings-daily-limit').value = s.tenantDailyMessageLimit || 0;
    $('settings-provider').value = s.provider || 'openrouter';
    showProvider();
    showKey('settings-gemini-key', s.geminiApiKey);
    showKey('settings-key', s.openrouterApiKey);
    showKey('settings-anthropic-key', s.anthropicApiKey);
    $('settings-effort').value = s.anthropicEffort;
    $('settings-model').value = s.model;
    $('settings-tenants').value = tenantsToText(s.tenants);
    $('settings-origins').value = (s.allowedOrigins || []).join('\n');
    $('settings-step-limit').value = s.stepLimit;
    $('settings-history-limit').value = s.historyLimit;
    $('settings-session-minutes').value = s.sessionMinutes;
  }

  var operatorMode = false;

  function screens(loggedIn) {
    $('login').hidden = loggedIn || operatorMode;
    $('operator-login').hidden = loggedIn || !operatorMode;
    $('settings').hidden = !loggedIn;
    $('usage').hidden = true;
  }

  function usageTable(id, rows, date) {
    var table = $(id);
    table.textContent = '';
    var line = function (tag, cells) {
      var tr = table.insertRow();
      cells.forEach(function (c) { var cell = document.createElement(tag); cell.textContent = c; tr.appendChild(cell); });
      return tr;
    };
    if (!rows.length) { line('td', [text.usageEmpty]); return; }
    line('th', [text.usageDate, text.usageCalls, text.usageInput, text.usageOutput, text.usageCost]);
    rows.forEach(function (r) {
      var n = function (v) { return v.toLocaleString(locale); };
      var cost = '$' + r.usd.toFixed(2);
      if (r.unpriced) cost = r.unpriced === r.calls ? text.usageUnpriced : cost + ' + ' + r.unpriced + ' × ' + text.usageUnpriced;
      line('td', [date(r), n(r.calls), n(r.input) + ' (' + n(r.cached) + ')', n(r.output), cost]).title = r.models.join(', ');
    });
  }

  function loadUsage() {
    return api('GET', 'usage').then(function (u) {
      usageTable('usage-days', u.days, function (r) { return r.day; });
      usageTable('usage-turns', u.turns, function (r) { return new Date(r.at).toLocaleString(locale); });
      $('usage').hidden = false;
    });
  }

  function loadSettings() {
    return Promise.all([api('GET', 'me'), api('GET', 'settings')]).then(function (r) {
      $('settings-who').textContent = r[0].operator ? r[0].name : r[0].name + ' (' + r[0].tenant + ')';
      showSettings(r[1]);
      screens(true);
      if (r[0].operator) loadUsage().catch(function (e) { notice($('settings-notice'), 'error', e.message); });
    });
  }

  $('login-submit').addEventListener('click', function () {
    notice($('login-notice'), 'error', '');
    var body = { email: $('login-email').value, password: $('login-password').value };
    if ($('login-root').value.trim()) body.root = $('login-root').value.trim();

    api('POST', 'login', body).then(function () {
      $('login-password').value = '';
      return loadSettings();
    }).catch(function (e) { notice($('login-notice'), 'error', e.message); });
  });

  $('login-to-operator').addEventListener('click', function (e) { e.preventDefault(); operatorMode = true; screens(false); });
  $('operator-to-login').addEventListener('click', function (e) { e.preventDefault(); operatorMode = false; screens(false); });

  $('operator-submit').addEventListener('click', function () {
    notice($('operator-notice'), 'error', '');

    api('POST', 'operator-login', { key: $('operator-key').value }).then(function () {
      $('operator-key').value = '';
      return loadSettings();
    }).catch(function (e) { notice($('operator-notice'), 'error', e.message); });
  });

  $('settings-save').addEventListener('click', function () {
    var saved = function (s) {
      showSettings(s);
      notice($('settings-notice'), 'ok', text.saved);
    };
    var failed = function (e) {
      if (e.status === 401) { screens(false); notice($('login-notice'), 'error', text.sessionExpired); return; }
      notice($('settings-notice'), 'error', e.message);
    };

    if (!$('tenant-fields').hidden) {
      api('PUT', 'settings', { writeEnabled: $('tenant-write').checked }).then(saved).catch(failed);
      return;
    }

    var body = {
      provider: $('settings-provider').value,
      model: $('settings-model').value.trim(),
      anthropicEffort: $('settings-effort').value,
      tenants: textToTenants($('settings-tenants').value),
      allowedOrigins: lines($('settings-origins').value),
      stepLimit: Number($('settings-step-limit').value),
      historyLimit: Number($('settings-history-limit').value),
      sessionMinutes: Number($('settings-session-minutes').value),
      tenantDailyMessageLimit: Number($('settings-daily-limit').value),
    };
    if ($('settings-gemini-key').value.trim()) body.geminiApiKey = $('settings-gemini-key').value.trim();
    if ($('settings-anthropic-key').value.trim()) body.anthropicApiKey = $('settings-anthropic-key').value.trim();
    if ($('settings-key').value.trim()) body.openrouterApiKey = $('settings-key').value.trim();

    api('PUT', 'settings', body).then(saved).catch(failed);
  });

  $('settings-logout').addEventListener('click', function () {
    api('POST', 'logout', {}).catch(function () {}).then(function () { screens(false); });
  });

  loadSettings().catch(function () { screens(false); });
})();

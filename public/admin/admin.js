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
    var gemini = $('settings-provider').value === 'gemini';
    $('key-gemini').hidden = !gemini;
    $('key-openrouter').hidden = gemini;
  }

  $('settings-provider').addEventListener('change', showProvider);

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
    $('settings-gemini-key').value = '';
    $('settings-gemini-key').placeholder = s.geminiApiKey || text.keyNotSet;
    $('settings-key').value = '';
    $('settings-key').placeholder = s.openrouterApiKey || text.keyNotSet;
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
  }

  function loadSettings() {
    return Promise.all([api('GET', 'me'), api('GET', 'settings')]).then(function (r) {
      $('settings-who').textContent = r[0].operator ? r[0].name : r[0].name + ' (' + r[0].tenant + ')';
      showSettings(r[1]);
      screens(true);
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
      tenants: textToTenants($('settings-tenants').value),
      allowedOrigins: lines($('settings-origins').value),
      stepLimit: Number($('settings-step-limit').value),
      historyLimit: Number($('settings-history-limit').value),
      sessionMinutes: Number($('settings-session-minutes').value),
      tenantDailyMessageLimit: Number($('settings-daily-limit').value),
    };
    if ($('settings-gemini-key').value.trim()) body.geminiApiKey = $('settings-gemini-key').value.trim();
    if ($('settings-key').value.trim()) body.openrouterApiKey = $('settings-key').value.trim();

    api('PUT', 'settings', body).then(saved).catch(failed);
  });

  $('settings-logout').addEventListener('click', function () {
    api('POST', 'logout', {}).catch(function () {}).then(function () { screens(false); });
  });

  loadSettings().catch(function () { screens(false); });
})();

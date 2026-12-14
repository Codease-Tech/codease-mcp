/**
 * English catalog: the source of truth. Every other catalog must have exactly these keys and the same `{placeholders}`
 * (checked by the compiler for keys and by test/i18n.test.ts for placeholders).
 */
export const en = {
  // ---- HTTP / generic ----
  'error.unexpected': 'Unexpected error.',
  'error.notFound': 'Not found.',
  'error.badRequestTarget': 'Invalid request address.',
  'error.bodyTooLarge': 'The request body is too large (at most 64 KB).',
  'error.bodyInvalidJson': 'The request body is not valid JSON.',
  'error.crossOrigin': 'Cross-origin request rejected.',

  // ---- Chat (/api/chat) ----
  'chat.rootHeaderRequired': 'The X-Codease-Root header is required.',
  'chat.tenantNotEnabled': 'Chat is not enabled for this CodEase address.',
  'chat.sessionRequired': 'A CodEase session is required.',
  'chat.emptyMessage': 'The message cannot be empty.',
  'chat.notConfigured': 'The assistant is not configured yet; your administrator must enter the model key in /admin.',
  'chat.busy': 'A reply is still being generated in this session; wait for it to finish.',
  'chat.sessionNotFound': 'Chat session not found.',
  'chat.sessionLimit': 'You can have at most {limit} open chat sessions; you can open a new one when older ones expire.',
  'chat.stepLimit': 'Step limit reached ({limit}); the work may be incomplete. Tell me if you want me to continue.',
  'chat.toolRunning': '{tool} is running…',
  'chat.tenantUnsafe': 'This CodEase address is not allowed: it must use https and resolve only to public network addresses.',
  'chat.tenantUnresolvable': 'The CodEase address could not be resolved.',
  'chat.dailyLimit': 'This CodEase address has reached its daily limit of {limit} messages; try again after midnight (UTC).',

  // ---- CodEase identity ----
  'auth.invalidSession': 'The CodEase session is not valid.',

  // ---- CodEase password login (admin panel, terminal login) ----
  'login.pageUnreachable': 'Could not reach the login page ({status} {url}).',
  'login.noLoginCookie': 'The login session cookie (CEOpenAuth) was not received.',
  'login.failedWithMessage': 'Login failed: {message}',
  'login.badCredentials': 'Login failed: wrong user name or password.',
  'login.unexpectedResponse': 'Unexpected response during login ({status}).',
  'login.redirectMissing': 'The login redirect is missing.',
  'login.noSessionCookie': 'The session cookie was not received (last step {status} {url}).',
  'login.noApiToken': 'Logged in, but the API token could not be obtained.',
  'login.redirectLoop': 'The login redirect chain is too long.',

  // ---- Admin API ----
  'admin.loginRequired': 'Administrator login required.',
  'admin.tooManyAttempts': 'Too many failed login attempts; wait a while and try again.',
  'admin.credentialsRequired': 'Email and password are required.',
  'admin.rootRequired': 'Specify which CodEase address to log in to (root).',
  'admin.notAdmin': 'This user is not a CodEase administrator.',
  'admin.settingsMustBeObject': 'Settings must be sent as an object.',

  // ---- Settings validation ----
  'settings.fileUnreadable': 'The settings file cannot be read or is corrupt: {file}. Fix or delete the file.',
  'settings.fileNotObject': 'The settings file must contain an object: {file}',
  'settings.intRange': '{field} must be an integer between {min} and {max}.',
  'settings.mustBeList': '{field} must be a list.',
  'settings.required': '{field} cannot be empty.',
  'settings.keyMustBeText': 'The OpenRouter key must be text.',
  'settings.invalidTenant': 'Invalid tenant entry.',
  'settings.originInvalid': 'Invalid allowed origin "{value}": use https://host, https://*.domain or http://localhost[:port].',
  'settings.tenantInvalid': 'Invalid tenant "{value}": use a host name (company.codease.io), https://host/ or *.domain (the domain needs at least two labels; no IP addresses).',
  'settings.tenantDuplicate': 'Tenant listed twice: "{value}".',
  'settings.mustBeBoolean': '{field} must be true or false.',
  'field.model': 'Model',
  'field.tenants': 'Tenants',
  'field.writeFolders': 'Write folders',
  'field.allowedOrigins': 'Allowed origins',
  'field.stepLimit': 'Step limit',
  'field.historyLimit': 'History limit',
  'field.sessionMinutes': 'Session timeout (minutes)',
  'field.workRoot': 'Work root',
  'field.platformKnowledgePath': 'Platform knowledge path',
  'field.tenantDailyMessageLimit': 'Daily message limit per tenant',

  // ---- Site addresses (environments and tenants) ----
  'address.empty': 'The address of "{name}" is empty.',
  'address.invalid': 'The address of "{name}" is not a valid address: {value}',
  'address.https': 'The address of "{name}" must start with https://: {value}',
  'address.plain': 'The address of "{name}" must be a plain site address (no user, password or query).',
  'address.root': 'The address of "{name}" must be the site root ("{origin}/"), without the path "{path}".',

  // ---- Model provider (OpenRouter) ----
  'llm.emptyResponse': 'The model returned an empty response.',
  'llm.streamBroken': 'The model stream was interrupted: {detail}',
  'llm.invalidKey': 'The OpenRouter key is not valid{detail}',
  'llm.noCredit': 'The OpenRouter account has insufficient credit{detail}',
  'llm.rateLimited': 'The OpenRouter rate limit was reached{detail}',
  'llm.temporary': 'OpenRouter returned a temporary error{detail}',
  'llm.rejected': 'OpenRouter rejected the request ({status}){detail}',

  // ---- Chat widget ----
  'widget.newChat': 'New chat',
  'widget.placeholder': 'Ask about your processes or request a change…',
  'widget.send': 'Send',
  'widget.greeting': 'Hello! We can review and edit your CodEase processes together. What would you like to do?',
  'widget.noToken': 'Could not get the CodEase session; reload the page and log in again.',
  'widget.requestFailed': 'Request failed ({status}).',
  'widget.connectionError': 'Connection error.',
  'widget.genericError': 'Something went wrong.',

  // ---- Admin panel ----
  'adminUi.pageTitle': 'CodEase Process Assistant — Administration',
  'adminUi.heading': 'Process Assistant — Administration',
  'adminUi.language': 'Language',
  'adminUi.loginIntro': 'Log in as a CodEase administrator. Your account is used only for this check; the password is not stored.',
  'adminUi.rootLabel': 'CodEase address',
  'adminUi.rootHint': 'One of the listed tenants, e.g. https://company.codease.io',
  'adminUi.emailLabel': 'Email / user name',
  'adminUi.passwordLabel': 'Password',
  'adminUi.loginButton': 'Log in',
  'adminUi.loggedInAs': 'Logged in:',
  'adminUi.logoutButton': 'Log out',
  'adminUi.keyLabel': 'OpenRouter API key',
  'adminUi.keyHint': 'Leave empty to keep the current key.',
  'adminUi.keyNotSet': 'Not entered yet',
  'adminUi.modelLabel': 'Model',
  'adminUi.modelHint': 'OpenRouter name, e.g. anthropic/claude-sonnet-5.5 or google/gemini-3.8-flash',
  'adminUi.tenantsLabel': 'Tenants and write folders',
  'adminUi.tenantsHint': 'One per line: address | folders open for writing (comma separated). The address may be a pattern: *.codease.io covers exactly one extra label (a.codease.io, not a.b.codease.io). An exact address beats a pattern. With no folder, writing is off for that tenant.',
  'adminUi.originsLabel': 'Allowed page origins (CORS)',
  'adminUi.originsHint': 'Extra page origins allowed to call the assistant, one per line: https://host, https://*.domain or http://localhost:port. The origins of the tenants above are always allowed.',
  'adminUi.stepLimitLabel': 'Maximum tool steps per turn (1–100)',
  'adminUi.historyLimitLabel': 'Maximum messages kept in history (4–200)',
  'adminUi.sessionMinutesLabel': 'Session timeout, minutes (5–1440)',
  'adminUi.dailyLimitLabel': 'Daily message limit per tenant (0 = no limit)',
  'adminUi.saveButton': 'Save',
  'adminUi.saved': 'Saved.',
  'admin.operatorOnly': 'Only the server operator can change this. Tenant administrators can edit only their own write folders.',
  'admin.operatorDisabled': 'Operator login is not enabled on this server (CODEASE_MCP_OPERATOR_KEY is not set).',
  'admin.operatorKeyInvalid': 'The operator key is not valid.',
  'adminUi.operatorLink': 'Server operator? Log in with the operator key',
  'adminUi.tenantLink': 'Tenant administrator? Log in with CodEase',
  'adminUi.operatorIntro': 'Log in with the operator key (CODEASE_MCP_OPERATOR_KEY). It manages the model key, the tenant list and the global limits.',
  'adminUi.operatorKeyLabel': 'Operator key',
  'adminUi.operatorButton': 'Log in as operator',
  'adminUi.tenantScopeIntro': 'As a tenant administrator you can change only the folders this assistant may write to in your own CodEase. Everything else is managed by the server operator.',
  'adminUi.tenantFoldersLabel': 'Write folders of your tenant',
  'adminUi.tenantFoldersHint': 'Comma separated. Empty = the assistant is read-only for your tenant.',
  'adminUi.sessionExpired': 'Your session has expired; log in again.',
  'adminUi.requestFailed': 'Request failed ({status}).',
};

export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;

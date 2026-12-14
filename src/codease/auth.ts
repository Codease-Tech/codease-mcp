import { AppError, userError } from '../errors.ts';
import { CookieJar } from './cookies.ts';

/**
 * Login with user name / password. The chain on the server (Src/CodEase.Workflow.Web/Pages/Login.cs,
 * OrganizationLogin.cs, OpenAuthHandler.cs, Framework/Security/OpenAuth/Server/Provider.cs):
 *
 *   GET  /app/login.aspx?service=Organization
 *     → 302 /oauth/auth?response_type=code&client_id=Default&redirect_uri=…/oauth/callback&state=<token>
 *     → (CEOpenAuth "session" cookie) 302 /oauth/login   (200, form: session, username, password, rememberme)
 *   POST /oauth/login  (application/x-www-form-urlencoded; the password is encodeURIComponent'ed on the client,
 *                      the server decodes it with Uri.UnescapeDataString)
 *     → success: 302 /oauth/callback?code=…&state=… → 302 /app/login.aspx?code=…&state=…
 *       → Login.cs exchanges the code via /oauth/token + /oauth/userinfo, SessionHandler.CreateSession,
 *         session cookie (.CodEase.Auth / .ASPXAUTH) → 302 /app/
 *     → failure: 200, the page contains <div class="ui-message error">
 *   POST /rpc/Login/getAuthenticationToken (with the cookie) → 30-day Bearer token (RPC/Login.cs:23)
 *
 * Live check: the GET steps and form fields were verified on demo.codease.io on 3 November 2026.
 */

export interface LoginResult {
  token: string;
  /** Cookie-based session (if needed). */
  jar: CookieJar;
}

export interface AuthOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Maximum number of steps to follow in the redirect chain. */
  maxRedirects?: number;
}

const MAX_REDIRECTS = 10;

export async function loginWithPassword(username: string, password: string, options: AuthOptions): Promise<LoginResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const jar = new CookieJar();
  const base = options.baseUrl;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;

  // 1) Follow the redirects up to the login page (the CEOpenAuth session cookie is received here).
  const loginPage = await follow(fetchImpl, jar, new URL('app/login.aspx?service=Organization', base).toString(), maxRedirects);

  if (loginPage.status !== 200 || !/\/oauth\/login/i.test(loginPage.url)) {
    throw userError('login.pageUnreachable', { status: loginPage.status, url: loginPage.url }, 502);
  }

  if (!jar.has('CEOpenAuth')) {
    throw userError('login.noLoginCookie', {}, 502);
  }

  // 2) Submit the form. Field names match oauth/login.aspx; rememberme is not sent (no persistent cookie wanted).
  const body = new URLSearchParams({
    session: '',
    username,
    password: encodeURIComponent(password),
  });

  const posted = await fetchImpl(loginPage.url, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: jar.header(),
    },
    body: body.toString(),
  });

  jar.absorb(posted);

  if (posted.status === 200) {
    const html = await posted.text();
    const message = /ui-message error[\s\S]*?ui-message-text">([\s\S]*?)<\/div>/.exec(html)?.[1]?.trim();

    throw message ? userError('login.failedWithMessage', { message }, 401) : userError('login.badCredentials', {}, 401);
  }

  if (!isRedirect(posted.status)) {
    throw userError('login.unexpectedResponse', { status: posted.status }, 502);
  }

  // 3) callback → app/login.aspx?code → session cookie (.CodEase.Auth; .ASPXAUTH in the old version) → /app/
  const location = posted.headers.get('location');

  if (!location) {
    throw userError('login.redirectMissing', {}, 502);
  }

  const final = await follow(fetchImpl, jar, new URL(location, loginPage.url).toString(), maxRedirects, true);

  if (!AUTH_COOKIE_NAMES.some((name) => jar.has(name))) {
    throw userError('login.noSessionCookie', { status: final.status, url: final.url }, 502);
  }

  // 4) Get the 30-day Bearer token with the cookie.
  const tokenRes = await fetchImpl(new URL('rpc/Login/getAuthenticationToken', base).toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', cookie: jar.header() },
    body: '{}',
  });

  const tokenJson = (await tokenRes.json().catch(() => null)) as { d?: string | null } | null;

  if (!tokenRes.ok || !tokenJson?.d) {
    throw userError('login.noApiToken', {}, 502);
  }

  return { token: tokenJson.d, jar };
}

interface Landed {
  status: number;
  url: string;
}

/**
 * Follows redirects by hand and collects cookies at every step. With `stopAtApp`, it stops without downloading the page
 * when it sees a redirect to the /app/ root (login complete).
 */
async function follow(fetchImpl: typeof fetch, jar: CookieJar, start: string, maxRedirects: number, stopAtApp = false): Promise<Landed> {
  let url = start;

  for (let i = 0; i <= maxRedirects; i++) {
    const res = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { cookie: jar.header() } });

    jar.absorb(res);

    if (!isRedirect(res.status)) {
      return { status: res.status, url };
    }

    const location = res.headers.get('location');

    if (!location) {
      return { status: res.status, url };
    }

    const next = new URL(location, url).toString();

    if (stopAtApp && /\/app\/?$/.test(new URL(next).pathname)) {
      return { status: res.status, url: next };
    }

    url = next;
  }

  throw userError('login.redirectLoop', {}, 502);
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** Authentication port; the password chain in production, a fake in tests. */
export interface Authenticator {
  login(username: string, password: string): Promise<LoginResult>;
}

export class PasswordAuthenticator implements Authenticator {
  constructor(private readonly options: AuthOptions) {}

  login(username: string, password: string): Promise<LoginResult> {
    return loginWithPassword(username, password, this.options);
  }
}

/**
 * CodEase session cookie names. The .NET 10 version uses `.CodEase.Auth`; the old .NET Framework (4.8) version uses the
 * ASP.NET default `.ASPXAUTH`. The new name is tried first.
 */
export const AUTH_COOKIE_NAMES = ['.CodEase.Auth', '.ASPXAUTH'] as const;

/**
 * Turns the browser's CodEase session cookie into a Bearer token: `POST rpc/Login/getAuthenticationToken` is called with the
 * cookie (the `Login` service has Authenticate=false; the cookie is proof enough) → token valid for 30 days. The cookie is
 * used only for this single request and is not stored. `cookie` may be the raw value ("ABC…") or "name=value".
 */
export async function tokenFromCookie(cookie: string, options: AuthOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const raw = cookie.trim();

  if (!raw) throw new AppError('The session cookie is empty.', 400);

  // A raw value has no cookie name: the version is unknown, so try both names in turn. "name=value" is sent as is.
  const headers = raw.includes('=') ? [raw] : AUTH_COOKIE_NAMES.map((name) => `${name}=${raw}`);
  let failure: AppError | null = null;

  for (const header of headers) {
    const res = await fetchImpl(`${options.baseUrl}rpc/Login/getAuthenticationToken`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8', accept: 'application/json', cookie: header },
      body: '{}',
      redirect: 'manual',
    });
    const text = await res.text();

    if (!res.ok) {
      failure = new AppError(`The session could not be verified with the cookie (${res.status}).`, 401);
      continue;
    }

    let token: unknown;

    try {
      token = (JSON.parse(text) as { d?: unknown }).d;
    } catch {
      token = undefined;
    }

    if (typeof token === 'string' && token) return token;

    failure = new AppError('The cookie does not belong to a valid CodEase session.', 401);
  }

  throw failure!;
}

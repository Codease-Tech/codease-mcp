import { AppError } from '../hatalar.ts';
import { CookieJar } from './cookies.ts';

/**
 * Kullanıcı adı / şifre ile giriş. Sunucudaki zincir (Src/CodEase.Workflow.Web/Pages/Login.cs,
 * OrganizationLogin.cs, OpenAuthHandler.cs, Framework/Security/OpenAuth/Server/Provider.cs):
 *
 *   GET  /app/login.aspx?service=Organization
 *     → 302 /oauth/auth?response_type=code&client_id=Default&redirect_uri=…/oauth/callback&state=<token>
 *     → (CEOpenAuth "session" çerezi) 302 /oauth/login   (200, form: session, username, password, rememberme)
 *   POST /oauth/login  (application/x-www-form-urlencoded; password istemci tarafında encodeURIComponent'lanır,
 *                      sunucu Uri.UnescapeDataString ile açar)
 *     → başarılı: 302 /oauth/callback?code=…&state=… → 302 /app/login.aspx?code=…&state=…
 *       → Login.cs kodu /oauth/token + /oauth/userinfo ile değiştirir, SessionHandler.CreateSession,
 *         oturum çerezi (.CodEase.Auth / .ASPXAUTH) → 302 /app/
 *     → başarısız: 200, sayfada <div class="ui-message error">
 *   POST /rpc/Login/getAuthenticationToken (çerezle) → 30 günlük Bearer token (RPC/Login.cs:23)
 *
 * Canlı doğrulama: demo.codease.io üzerinde GET adımları ve form alanları 3 Kasım 2026'da doğrulandı.
 */

export interface LoginResult {
  token: string;
  /** Çerez tabanlı oturum (gerekirse). */
  jar: CookieJar;
}

export interface AuthOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Yönlendirme zincirinde izlenecek en fazla adım. */
  maxRedirects?: number;
}

const MAX_REDIRECTS = 10;

export async function loginWithPassword(username: string, password: string, options: AuthOptions): Promise<LoginResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const jar = new CookieJar();
  const base = options.baseUrl;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;

  // 1) Giriş sayfasına kadar yönlendirmeleri izle (CEOpenAuth oturum çerezi burada alınır).
  const loginPage = await follow(fetchImpl, jar, new URL('app/login.aspx?service=Organization', base).toString(), maxRedirects);

  if (loginPage.status !== 200 || !/\/oauth\/login/i.test(loginPage.url)) {
    throw new AppError(`Giriş sayfasına ulaşılamadı (${loginPage.status} ${loginPage.url}).`, 502);
  }

  if (!jar.has('CEOpenAuth')) {
    throw new AppError('Giriş oturumu çerezi (CEOpenAuth) alınamadı.', 502);
  }

  // 2) Formu gönder. Alan adları oauth/login.aspx ile aynı; rememberme gönderilmez (kalıcı çerez istemiyoruz).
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

    throw new AppError(message ? `Giriş başarısız: ${message}` : 'Giriş başarısız: kullanıcı adı veya şifre hatalı.', 401);
  }

  if (!isRedirect(posted.status)) {
    throw new AppError(`Giriş sırasında beklenmeyen yanıt (${posted.status}).`, 502);
  }

  // 3) callback → app/login.aspx?code → oturum çerezi (.CodEase.Auth; eski sürümde .ASPXAUTH) → /app/
  const location = posted.headers.get('location');

  if (!location) {
    throw new AppError('Giriş yönlendirmesi eksik.', 502);
  }

  const final = await follow(fetchImpl, jar, new URL(location, loginPage.url).toString(), maxRedirects, true);

  if (!AUTH_COOKIE_NAMES.some((name) => jar.has(name))) {
    throw new AppError(`Oturum çerezi alınamadı (son adım ${final.status} ${final.url}).`, 502);
  }

  // 4) Çerezle 30 günlük Bearer token al.
  const tokenRes = await fetchImpl(new URL('rpc/Login/getAuthenticationToken', base).toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', cookie: jar.header() },
    body: '{}',
  });

  const tokenJson = (await tokenRes.json().catch(() => null)) as { d?: string | null } | null;

  if (!tokenRes.ok || !tokenJson?.d) {
    throw new AppError('Oturum açıldı ancak API tokenı alınamadı.', 502);
  }

  return { token: tokenJson.d, jar };
}

interface Landed {
  status: number;
  url: string;
}

/**
 * Yönlendirmeleri elle izler ve her adımda çerezleri toplar. `stopAtApp` ise /app/ köküne
 * yönlendirme görüldüğünde (giriş tamamlandı) sayfayı indirmeden durur.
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

  throw new AppError('Giriş yönlendirme zinciri çok uzun.', 502);
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** Kimlik doğrulama kapısı; üretimde şifre zinciri, testlerde sahte uygulama. */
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
 * CodEase oturum çerezi adları. .NET 10 sürümü `.CodEase.Auth` kullanır; eski .NET Framework (4.8) sürümü ASP.NET varsayılanı
 * `.ASPXAUTH`'tur. Yeni ad önce denenir.
 */
export const AUTH_COOKIE_NAMES = ['.CodEase.Auth', '.ASPXAUTH'] as const;

/**
 * Tarayıcıdaki CodEase oturum çerezinden Bearer token üretir: `POST rpc/Login/getAuthenticationToken` çerezle çağrılır
 * (`Login` servisi Authenticate=false; cookie kanıtı yeter) → 30 gün geçerli token. Çerez yalnızca bu tek istekte
 * kullanılır, saklanmaz. `cookie` ham değer ("ABC…") ya da "ad=değer" biçiminde olabilir.
 */
export async function tokenFromCookie(cookie: string, options: AuthOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const raw = cookie.trim();

  if (!raw) throw new AppError('Oturum çerezi boş.', 400);

  // Ham değerde çerez adı yoktur: sürüm bilinmediği için iki adı sırayla dene. "ad=değer" verilmişse olduğu gibi gider.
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
      failure = new AppError(`Çerezle oturum doğrulanamadı (${res.status}).`, 401);
      continue;
    }

    let token: unknown;

    try {
      token = (JSON.parse(text) as { d?: unknown }).d;
    } catch {
      token = undefined;
    }

    if (typeof token === 'string' && token) return token;

    failure = new AppError('Çerez geçerli bir CodEase oturumuna ait değil.', 401);
  }

  throw failure!;
}

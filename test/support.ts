import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RpcTransport } from '../src/codease/rpc.ts';

/** Fake fetch: URL pattern → response factory. Calls are recorded. No test touches the network. */
export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

export type Responder = (call: Call) => Response | Promise<Response>;

export function fakeFetch(routes: Array<[RegExp, Responder]>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
    const call: Call = { url, method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : null };
    calls.push(call);

    for (const [pattern, responder] of routes) {
      if (pattern.test(url)) return responder(call);
    }

    return new Response(JSON.stringify({ message: `no route for ${url}` }), { status: 404 });
  }) as typeof fetch;

  return { fetchImpl, calls };
}

export function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
}

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response('', { status: 302, headers });
}

export function html(body: string, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(body, { status, headers });
}

export type Entry = [string, string, Record<string, unknown>];

/** Fake transport: "Service/method" → response (a value, a function or an Error to throw). Records the calls. */
export function fakeRpc(responses: Record<string, unknown> = {}): { rpc: RpcTransport; record: Entry[] } {
  const record: Entry[] = [];

  const rpc: RpcTransport = {
    async call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
      record.push([service, method, params]);
      const response = responses[`${service}/${method}`];
      const value = typeof response === 'function' ? await (response as (p: Record<string, unknown>) => unknown)(params) : response;

      if (value instanceof Error) throw value;

      return value as T;
    },
  };

  return { rpc, record };
}


/** Points CODEASE_MCP_HOME to a fresh temp directory; optionally writes environments.json. Returns the directory. */
export function tempRoot(environments?: unknown): string {
  const root = mkdtempSync(join(tmpdir(), 'codease-mcp-'));
  process.env.CODEASE_MCP_HOME = root;

  if (environments !== undefined) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'environments.json'), typeof environments === 'string' ? environments : JSON.stringify(environments));
  }

  return root;
}

export const EXAMPLE_ENVIRONMENTS = { environments: { metropol: { address: 'https://ornek.codease.io', user: 'ad.soyad' } } };

/** Fake of the password login chain (user user@example.com, password 'p@ss wörd&1'). */
export function loginChain(BASE: string, opts: { fail?: boolean } = {}) {
  return fakeFetch([
    [/app\/login\.aspx\?service=Organization$/, () => redirect(`${BASE}app/login.aspx?service=Organization&AspxAutoDetectCookieSupport=1`, ['AspxAutoDetectCookieSupport=1; path=/'])],
    [/AspxAutoDetectCookieSupport=1$/, () => redirect(`${BASE}oauth/auth?response_type=code&client_id=Default&redirect_uri=${encodeURIComponent(BASE + 'oauth/callback')}&state=ST`)],
    [/oauth\/auth\?/, () => redirect(`${BASE}oauth/login`, ['CEOpenAuth=SESSIONTOKEN; path=/; HttpOnly'])],
    [
      /oauth\/login$/,
      (call) => {
        if (call.method === 'GET') return html('<form method="post"><input name="session" value=""/></form>');
        assert.equal(call.headers['content-type'], 'application/x-www-form-urlencoded');
        assert.match(call.headers.cookie, /CEOpenAuth=SESSIONTOKEN/);
        const params = new URLSearchParams(call.body ?? '');
        assert.equal(params.get('username'), 'user@example.com');
        // the password must be encoded with encodeURIComponent (the server applies Uri.UnescapeDataString)
        assert.equal(params.get('password'), encodeURIComponent('p@ss wörd&1'));
        assert.equal(params.get('rememberme'), null);
        if (opts.fail) return html('<div class="ui-message error"><div class="ui-message-text">Invalid user name or password</div></div>');
        return redirect(`${BASE}oauth/callback?code=CODE&state=ST`);
      },
    ],
    [/oauth\/callback\?/, () => redirect(`${BASE}app/login.aspx?code=CODE&state=ST`)],
    [/app\/login\.aspx\?code=/, () => redirect(`${BASE}app/`, [`${process.env.TEST_AUTH_COOKIE ?? '.CodEase.Auth'}=FORMSTICKET; path=/; HttpOnly`])],
    [
      /rpc\/Login\/getAuthenticationToken$/,
      (call) => {
        assert.match(call.headers.cookie, /\.(CodEase\.Auth|ASPXAUTH)=FORMSTICKET/);
        return json({ d: 'ABCDEF0123' });
      },
    ],
  ]);
}


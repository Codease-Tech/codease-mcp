import { CodeaseError } from '../errors.ts';
import { CULTURE_COOKIE, cultureOf } from './culture.ts';

/**
 * JSON-RPC transport (Src/CodEase.Framework/Web/Rpc/JsonRpcHandler.cs):
 *  - URL: <root>rpc/<Service>/<method>; the service name is case-insensitive, the METHOD NAME IS CASE-SENSITIVE (camelCase).
 *  - Body: a single JSON object whose keys are the C# parameter names (camelCase).
 *  - Identity: the `Authentication: Bearer <token>` header (SessionHandler.TryAuthenticateRequest; NOT "Authorization").
 *  - Culture: the `cultPref` cookie (see culture.ts); without it the server answers in its default culture (English).
 *  - Response: {"d": …}; error: 500 + {"message","error"}; unauthenticated: 401.
 */
export interface RpcTransport {
  call<T>(service: string, method: string, params?: Record<string, unknown>): Promise<T>;
  /** The culture responses are localised in (the user's CodEase preference); null when unknown. */
  readonly culture?: string | null;
}

export interface RpcClientOptions {
  baseUrl: string;
  token: string;
  /** The user's CodEase culture (cultPref); sent as a cookie on every request. */
  culture?: string | null;
  fetchImpl?: typeof fetch;
  /** Maximum duration of one request (ms). Default 60 s; when exceeded the request is aborted and not retried. */
  timeoutMs?: number;
  /** Produces a new token after a 401 (e.g. by logging in again). */
  onUnauthorized?: () => Promise<string | { token: string; culture?: string | null } | null>;
}

export class RpcClient implements RpcTransport {
  private token: string;
  private cult: string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: RpcClientOptions) {
    this.token = options.token;
    this.cult = cultureOf(options.culture);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get currentToken(): string {
    return this.token;
  }

  get culture(): string | null {
    return this.cult;
  }

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.send<T>(service, method, params, true);
  }

  private async send<T>(service: string, method: string, params: Record<string, unknown>, retry: boolean): Promise<T> {
    const url = `${this.options.baseUrl}rpc/${service}/${method}`;
    const timeout = this.options.timeoutMs ?? 60_000;
    let res: Response;
    let text: string;

    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          accept: 'application/json',
          Authentication: `Bearer ${this.token}`,
          ...(this.cult ? { cookie: `${CULTURE_COOKIE}=${this.cult}` } : {}),
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch (e) {
      const name = (e as Error)?.name;

      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new CodeaseError(`${service}.${method}: the server did not answer within ${Math.round(timeout / 1000)} s; the request was aborted.`, 504);
      }

      throw new CodeaseError(`${service}.${method}: could not reach the server (${(e as Error)?.message ?? e}).`, 502);
    }

    if (res.status === 401 && retry && this.options.onUnauthorized) {
      const fresh = await this.options.onUnauthorized();

      if (fresh) {
        if (typeof fresh === 'string') this.token = fresh;
        else {
          this.token = fresh.token;
          this.cult = cultureOf(fresh.culture) ?? this.cult;
        }
        return this.send<T>(service, method, params, false);
      }
    }

    if (!res.ok) {
      const parsed = parseError(text);
      throw new CodeaseError(`${service}.${method}: ${parsed.message}`, res.status, parsed.code);
    }

    if (text.trim() === '') return undefined as T;

    try {
      return (JSON.parse(text) as { d: T }).d;
    } catch {
      throw new CodeaseError(`${service}.${method}: the server response is not in the expected format (something other than JSON was returned; the address or session may be wrong).`, 502);
    }
  }
}

function parseError(body: string): { message: string; code: string | null } {
  try {
    const json = JSON.parse(body) as { message?: string; Message?: string; error?: string };
    const message = json.message ?? json.Message ?? body.slice(0, 200);

    return { message, code: json.error ?? null };
  } catch {
    return { message: body.slice(0, 200) || 'bilinmeyen hata', code: null };
  }
}

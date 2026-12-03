import { CodeaseError } from '../hatalar.ts';
import { CULTURE_COOKIE, cultureOf } from './culture.ts';

/**
 * JSON-RPC taşıyıcısı (Src/CodEase.Framework/Web/Rpc/JsonRpcHandler.cs):
 *  - URL: <kök>rpc/<Servis>/<metot>; servis adı büyük/küçük harfe duyarsız, METOT ADI DUYARLI (camelCase).
 *  - Gövde: tek JSON nesnesi, anahtarlar C# parametre adları (camelCase).
 *  - Kimlik: `Authentication: Bearer <token>` başlığı (SessionHandler.TryAuthenticateRequest; "Authorization" DEĞİL).
 *  - Kültür: `cultPref` çerezi (bkz. culture.ts); gönderilmezse sunucu varsayılan kültürle (İngilizce) yanıt verir.
 *  - Yanıt: {"d": …}; hata: 500 + {"message","error"}; kimliksiz: 401.
 */
export interface RpcTransport {
  call<T>(service: string, method: string, params?: Record<string, unknown>): Promise<T>;
  /** Yanıtların yerelleştirildiği kültür (kullanıcının CodEase tercihi); bilinmiyorsa null. */
  readonly culture?: string | null;
}

export interface RpcClientOptions {
  baseUrl: string;
  token: string;
  /** Kullanıcının CodEase kültürü (cultPref); her istekte çerez olarak gönderilir. */
  culture?: string | null;
  fetchImpl?: typeof fetch;
  /** Tek isteğin en uzun süresi (ms). Varsayılan 60 sn; aşılırsa istek kesilir, yeniden denenmez. */
  timeoutMs?: number;
  /** 401 alınınca yeni token üretir (ör. yeniden giriş). */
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
    const sure = this.options.timeoutMs ?? 60_000;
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
        signal: AbortSignal.timeout(sure),
      });
      text = await res.text();
    } catch (e) {
      const ad = (e as Error)?.name;

      if (ad === 'TimeoutError' || ad === 'AbortError') {
        throw new CodeaseError(`${service}.${method}: sunucu ${Math.round(sure / 1000)} sn içinde yanıt vermedi; istek kesildi.`, 504);
      }

      throw new CodeaseError(`${service}.${method}: sunucuya ulaşılamadı (${(e as Error)?.message ?? e}).`, 502);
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
      throw new CodeaseError(`${service}.${method}: sunucu yanıtı beklenen biçimde değil (JSON yerine başka içerik döndü; adres ya da oturum hatalı olabilir).`, 502);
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

import { YasakCagri } from '../hatalar.ts';
import type { RpcTransport } from './rpc.ts';

/**
 * Aşama 2'de sunucuya gidebilecek çağrıların tamamı ("servis/metot", küçük harf).
 * Aktif yapma (changeState), sürüm/süreç/klasör silme, kopyalama ve yetki değiştirme BİLEREK yoktur:
 * bu çağrılar araçlarda bulunmadığı gibi, yanlışlıkla yazılsa bile burada ağa çıkmadan reddedilir.
 * Hangi sürüme, hangi klasörde yazılabileceği denetimleri Yazici'dadır.
 */
const IZINLI: ReadonlySet<string> = new Set([
  // okuma
  'folders/getfoldertree',
  'folders/listprocesses',
  'processes/get',
  'processversions/get',
  // yazma
  'processes/create',
  'processversions/createversion',
  'processversions/editgraph',
  'processversions/savegraph',
  'processversions/validateforpublish',
  'processversions/commitgraph',
  'processversions/discardgraph',
  'locks/release',
]);

export class YazmaRpc implements RpcTransport {
  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!IZINLI.has(`${service}/${method}`.toLowerCase())) {
      return Promise.reject(new YasakCagri(service, method, 'bu işlem MCP üzerinden yapılmaz'));
    }

    return this.inner.call<T>(service, method, { ...params });
  }
}

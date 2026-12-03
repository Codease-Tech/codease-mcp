import { YasakCagri } from '../hatalar.ts';
import type { RpcTransport } from './rpc.ts';

/**
 * Aşama 2'de sunucuya gidebilecek çağrıların tamamı ("servis/metot", küçük harf).
 * Sürüm/süreç/klasör silme, kopyalama ve yetki değiştirme BİLEREK yoktur:
 * bu çağrılar araçlarda bulunmadığı gibi, yanlışlıkla yazılsa bile burada ağa çıkmadan reddedilir.
 * changeState yalnızca state: "Active" (surum_aktif_yap) ya da "Archived" (surum_arsivle) ile geçer; başka her durum reddedilir.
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
  'processversions/changestate',
]);

export class YazmaRpc implements RpcTransport {
  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const ad = `${service}/${method}`.toLowerCase();

    if (!IZINLI.has(ad)) {
      return Promise.reject(new YasakCagri(service, method, 'bu işlem MCP üzerinden yapılmaz'));
    }

    if (ad === 'processversions/changestate' && params.state !== 'Active' && params.state !== 'Archived') {
      return Promise.reject(new YasakCagri(service, method, 'yalnızca aktif yapma ("Active") ve arşivleme ("Archived") MCP üzerinden yapılır'));
    }

    return this.inner.call<T>(service, method, { ...params });
  }
}

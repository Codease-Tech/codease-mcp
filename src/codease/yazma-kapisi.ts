import { YasakCagri } from '../hatalar.ts';
import type { RpcTransport } from './rpc.ts';

/**
 * Aşama 2'de sunucuya gidebilecek çağrıların tamamı ("servis/metot", küçük harf).
 * Sürüm/süreç/klasör silme, kopyalama ve yetki değiştirme BİLEREK yoktur:
 * bu çağrılar araçlarda bulunmadığı gibi, yanlışlıkla yazılsa bile burada ağa çıkmadan reddedilir.
 * changeState yalnızca state: "Active" (surum_aktif_yap), "Archived" (surum_arsivle) ya da "TestMode" (surum_deneme_yap) ile geçer.
 * İş başlatma (initiateByProcess) ve iş aksiyonu (getRenderInfo, commit) yalnızca yazmaya açık klasördeki süreçler için çağrılır.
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
  'domain/getprocessstartinfo',
  'domain/initiatebyprocess',
  'workitems/getrenderinfo',
  'workitems/commit',
]);

const DURUMLAR: ReadonlySet<unknown> = new Set(['Active', 'Archived', 'TestMode']);

export class YazmaRpc implements RpcTransport {
  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const ad = `${service}/${method}`.toLowerCase();

    if (!IZINLI.has(ad)) {
      return Promise.reject(new YasakCagri(service, method, 'bu işlem MCP üzerinden yapılmaz'));
    }

    if (ad === 'processversions/changestate' && !DURUMLAR.has(params.state)) {
      return Promise.reject(new YasakCagri(service, method, 'yalnızca "Active", "Archived" ve "TestMode" durumlarına geçilir'));
    }

    return this.inner.call<T>(service, method, { ...params });
  }
}

import { YasakCagri } from '../hatalar.ts';
import type { RpcTransport } from './rpc.ts';

/**
 * Aşama 1'de sunucuya gidebilecek çağrıların tamamı. Anahtar "servis/metot" (küçük harf).
 * Listede olmayan her çağrı ağa çıkmadan reddedilir.
 */
const IZINLI: ReadonlySet<string> = new Set([
  'folders/getfoldertree',
  'folders/listprocesses',
  'processes/get',
  'processversions/getdiagram',
  'processversions/get',
  'processversions/editgraph',
]);

/**
 * Salt okunur kapı + sıralı kuyruk.
 *
 * - `editGraph` yalnızca `readOnly === true` ile geçer: `readOnly` olmadan sunucu sürümü kilitler ve durumunu
 *   Editing yapar; aktif sürüm aktiflikten düşer (ProcessVersionManager.EditGraph).
 * - Aynı anda tek istek gider; bir isteğin hatası sonrakileri etkilemez.
 */
export class SaltOkunurRpc implements RpcTransport {
  private kuyruk: Promise<unknown> = Promise.resolve();

  constructor(private readonly inner: RpcTransport) {}

  call<T>(service: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const anahtar = `${service}/${method}`.toLowerCase();

    if (!IZINLI.has(anahtar)) return Promise.reject(new YasakCagri(service, method));

    // Denetlenen ile gönderilen aynı nesne olsun: çağıran sonradan değiştiremesin.
    const gidecek = { ...params };

    if (anahtar === 'processversions/editgraph' && gidecek.readOnly !== true) {
      return Promise.reject(new YasakCagri(service, method, 'yalnızca readOnly: true ile çağrılabilir'));
    }

    const sonuc = this.kuyruk.then(() => this.inner.call<T>(service, method, gidecek));

    this.kuyruk = sonuc.catch(() => undefined);

    return sonuc;
  }
}

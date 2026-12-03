import { ortamBul, tokenOku } from './ayar.ts';
import { Platform } from './codease/platform.ts';
import { RpcClient } from './codease/rpc.ts';
import { SaltOkunurRpc } from './codease/salt-okunur.ts';
import { SiraliRpc } from './codease/sirali.ts';
import { Yazici } from './codease/yazici.ts';
import { YazmaRpc } from './codease/yazma-kapisi.ts';
import { AppError } from './hatalar.ts';

/**
 * Bir ortam için okuma (Platform) ve yazma (Yazici) uçlarını açar. İkisi aynı sıralı kuyruğu paylaşır: sunucuya
 * hiçbir zaman paralel istek gitmez. Okuma salt okunur kapıdan, yazma yazma kapısından geçer. Kendiliğinden giriş denemez.
 */
export function baglantiAc(ortamAdi: string, fetchImpl?: typeof fetch): { platform: Platform; yazici: Yazici } {
  const ortam = ortamBul(ortamAdi);
  const token = tokenOku(ortam.ad);

  if (!token) throw new AppError(`"${ortam.ad}" için giriş yapılmamış. Terminalde şunu çalıştırın: npm run giris -- ${ortam.ad}`, 401);

  const sirali = new SiraliRpc(new RpcClient({ baseUrl: ortam.adres, token, ...(fetchImpl ? { fetchImpl } : {}) }));
  const platform = new Platform(new SaltOkunurRpc(sirali), ortam.ad);

  return { platform, yazici: new Yazici(ortam, platform, new YazmaRpc(sirali)) };
}

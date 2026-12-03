import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kokDizin } from './ayar.ts';
import { guvenliAd } from './calisma.ts';

/** Yazma işlemlerinin yerel günlüğü: <kök>/gunluk.jsonl, işlem başına bir satır. XML içeriği yazılmaz. */
export function gunlugeYaz(kayit: Record<string, unknown>): void {
  mkdirSync(kokDizin(), { recursive: true, mode: 0o700 });
  appendFileSync(join(kokDizin(), 'gunluk.jsonl'), JSON.stringify(kayit) + '\n', { encoding: 'utf8', mode: 0o600 });
}

/** Bu aracın bir sürüme yaptığı, henüz kaydedilmemiş gönderim. Sürümü Editing yapanın biz olduğumuzun kanıtıdır. */
export interface Gonderim {
  ortam: string;
  surecId: string;
  surumId: string;
  dosya: string;
  /** Gönderilen dosyanın özeti. */
  sha256: string;
  /** Sunucunun düzenleme kopyasında durduğunu bildiğimiz içeriğin özeti; bilinmiyorsa null. */
  saklananSha: string | null;
  zaman: string;
}

const gonderimYolu = (ortam: string, surumId: string): string =>
  join(kokDizin(), 'gonderimler', guvenliAd(ortam), `${surumId.toLowerCase().replace(/[^a-z0-9-]/g, '') || '0'}.json`);

export function gonderimOku(ortam: string, surumId: string): Gonderim | null {
  const yol = gonderimYolu(ortam, surumId);

  if (!existsSync(yol)) return null;

  try {
    const veri = JSON.parse(readFileSync(yol, 'utf8')) as Gonderim;

    return veri && typeof veri.sha256 === 'string' && typeof veri.dosya === 'string'
      ? { ...veri, saklananSha: typeof veri.saklananSha === 'string' ? veri.saklananSha : null }
      : null;
  } catch {
    return null;
  }
}

export function gonderimYaz(g: Gonderim): void {
  const yol = gonderimYolu(g.ortam, g.surumId);

  mkdirSync(join(yol, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(yol, JSON.stringify(g, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function gonderimSil(ortam: string, surumId: string): void {
  rmSync(gonderimYolu(ortam, surumId), { force: true });
}

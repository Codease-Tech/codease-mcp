import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { ortamBul, tokenSil, tokenYaz } from './ayar.ts';
import { loginWithPassword } from './codease/auth.ts';
import { AppError } from './hatalar.ts';

/**
 * Parola ile tek seferlik giriş: 30 günlük token alınır ve yerelde saklanır. Parola hiçbir yere yazılmaz.
 * Başarısız olursa YENİDEN DENENMEZ (hesap kilitlenmesin); hata olduğu gibi yukarı çıkar.
 */
export async function girisYap(ortamAdi: string, kullanici: string, parola: string, fetchImpl?: typeof fetch): Promise<void> {
  const ortam = ortamBul(ortamAdi);

  if (!kullanici.trim() || !parola) throw new AppError('Kullanıcı adı ya da parola boş.');

  const sonuc = await loginWithPassword(kullanici.trim(), parola, { baseUrl: ortam.adres, ...(fetchImpl ? { fetchImpl } : {}) });

  tokenYaz(ortam.ad, sonuc.token);
}

/** Terminalden yankısız parola okur. */
function parolaSor(soru: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const giris = process.stdin;
    let parola = '';

    process.stderr.write(soru);
    giris.setRawMode(true);
    giris.resume();
    giris.setEncoding('utf8');

    const bitir = (hata?: Error): void => {
      giris.setRawMode(false);
      giris.pause();
      giris.removeListener('data', oku);
      process.stderr.write('\n');

      if (hata) reject(hata);
      else resolve(parola);
    };

    const oku = (parca: string): void => {
      for (const harf of parca) {
        if (harf === '\r' || harf === '\n') return bitir();
        if (harf === '\u0003') return bitir(new AppError('Vazgeçildi.'));
        if (harf === '\u007f' || harf === '\b') parola = parola.slice(0, -1);
        else parola += harf;
      }
    };

    giris.on('data', oku);
  });
}

async function komut(argv: string[]): Promise<void> {
  const ortamAdi = argv.find((a) => !a.startsWith('--'));

  if (!ortamAdi) throw new AppError('Kullanım: npm run giris -- <ortam>   |   npm run giris -- <ortam> --cikis');

  const ortam = ortamBul(ortamAdi);

  if (argv.includes('--cikis')) {
    tokenSil(ortam.ad);
    process.stderr.write(`"${ortam.ad}" için saklanan oturum silindi.\n`);
    return;
  }

  if (!process.stdin.isTTY) throw new AppError('Bu komut terminalde çalıştırılmalı (parola ekrandan sorulur).');

  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const oneri = ortam.kullanici ? ` [${ortam.kullanici}]` : '';
  const yazilan = (await rl.question(`${ortam.ad} (${ortam.adres}) kullanıcı adı${oneri}: `)).trim();

  rl.close();

  const kullanici = yazilan || ortam.kullanici || '';
  const parola = await parolaSor('Parola: ');

  await girisYap(ortam.ad, kullanici, parola);
  process.stderr.write(`Giriş başarılı. "${ortam.ad}" için oturum 30 gün geçerli.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  komut(process.argv.slice(2)).catch((e: unknown) => {
    process.stderr.write(`Hata: ${e instanceof AppError ? e.message : 'Giriş yapılamadı.'}\n`);
    process.exitCode = 1;
  });
}

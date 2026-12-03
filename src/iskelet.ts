import { DOMParser, type Element as XElement, type Node as XNode } from '@xmldom/xmldom';
import { AppError } from './hatalar.ts';

/**
 * Süreç XML'inin iskeleti: büyük dosyayı baştan sona okumadan yer bulmak için.
 * Eleman adları ve yerleri codease-platform/surecler altındaki gerçek export'lardan doğrulandı
 * (Pools/Pool/{Roles,Tasks,Forms}, Task/{PreWork,PostWork,Evaluation,Configurations,Actions}, Screens, Schemas,
 * WebServices/WebService/Contracts/Contract/Operations/Operation). Betikler her yerde <Content> elemanında durur.
 */
export interface Betik {
  /** Betiğin yeri, ör. `PreWork` ya da `Aksiyon "Onayla" / AutoSelectRuleScript`. */
  tur: string;
  satir: number;
  satirSayisi: number;
}

export interface Aksiyon {
  id: string;
  baslik: string;
  sira: number | null;
  hedefler: string[];
  satir: number;
}

export interface Adim {
  id: string;
  ad: string;
  baslik: string;
  tip: string;
  baslatici: boolean;
  rol: string | null;
  satir: number;
  aksiyonlar: Aksiyon[];
  betikler: Betik[];
}

export interface Havuz {
  id: string;
  ad: string;
  kokEleman: string;
  satir: number;
  roller: { id: string; ad: string; satir: number }[];
  adimlar: Adim[];
  formlar: { id: string; ad: string; satir: number }[];
  /** Havuz düzeyi betikler: Opening/Closing/Execution/TerminationWork, rol ve form betikleri. */
  betikler: Betik[];
}

export interface Iskelet {
  surumNiteligi: string | null;
  satirSayisi: number;
  havuzlar: Havuz[];
  ekranlar: { id: string; ad: string; satir: number; betikSatiri: number | null }[];
  semalar: { ad: string; tabloSayisi: number; satir: number }[];
  kutuphaneler: { ad: string; satir: number; satirSayisi: number }[];
  /** Zamanlanmış görevi açık adımlar (kaydedilince sunucuda zamanlanmış iş açılır). */
  zamanlanmis: string[];
  /** Olay dinleyen adımlar. */
  olaylar: string[];
  uyarilar: string[];
}

const SINIR = 20_000;
const HAVUZ_ISLERI = ['OpeningWork', 'ExecutionWork', 'ClosingWork', 'TerminationWork'] as const;
/** Betik yolunda adı yazılmayan kapsayıcılar. */
const KAPSAYICI = new Set(['Content', 'Actions', 'Routes', 'Configurations']);

const elemanMi = (n: XNode | null): n is XElement => n !== null && n.nodeType === 1;

function cocuklar(el: XElement, ad?: string): XElement[] {
  const sonuc: XElement[] = [];

  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (elemanMi(n) && (!ad || n.nodeName === ad)) sonuc.push(n);
  }

  return sonuc;
}

function in_(el: XElement | null, ...yol: string[]): XElement | null {
  let simdiki = el;

  for (const ad of yol) {
    if (!simdiki) return null;
    simdiki = cocuklar(simdiki, ad)[0] ?? null;
  }

  return simdiki;
}

const nitelik = (el: XElement, ad: string): string => el.getAttribute(ad) ?? '';
const satirOf = (el: XElement): number => (el as unknown as { lineNumber?: number }).lineNumber ?? 0;
const satirSay = (metin: string): number => metin.split('\n').length;

/** `sahip` altındaki dolu <Content> elemanlarını belge sırasıyla betik olarak listeler. */
function betikleriTopla(sahip: XElement, etiket: (el: XElement) => string | null, on = ''): Betik[] {
  const sonuc: Betik[] = [];

  const gez = (el: XElement, yol: string[]): void => {
    for (const c of cocuklar(el)) {
      if (c.nodeName === 'Content') {
        const metin = (c.textContent ?? '').trim();

        if (metin && cocuklar(c).length === 0) sonuc.push({ tur: [on, ...yol].filter(Boolean).join(' / '), satir: satirOf(c), satirSayisi: satirSay(metin) });

        continue;
      }

      const ad = etiket(c);

      gez(c, ad === null ? yol : [...yol, ad]);
    }
  };

  gez(sahip, []);

  return sonuc;
}

function ayristir(xml: string): XElement {
  // xmldom: ölümcül hatada ParseError fırlatır (locator.lineNumber ile); diğer hatalar onError'a düşer.
  let hata: { ileti: string; satir: number } | null = null;
  let kok: XElement | null = null;

  try {
    const belge = new DOMParser({
      onError: (duzey, ileti, baglam) => {
        if (duzey !== 'warning' && !hata) hata = { ileti: String(ileti), satir: baglam?.locator?.lineNumber ?? 0 };
      },
    }).parseFromString(xml.replace(/^\uFEFF/, ''), 'text/xml');

    kok = belge.documentElement as XElement | null;
  } catch (e) {
    const h = e as Error & { locator?: { lineNumber?: number } };

    hata = { ileti: h.message, satir: h.locator?.lineNumber ?? 0 };
  }

  const bulunan = hata as { ileti: string; satir: number } | null;

  if (bulunan || !kok) {
    const ileti = (bulunan?.ileti ?? 'kök eleman yok').split('\n')[0];

    throw new AppError(`Geçerli XML değil${bulunan && bulunan.satir > 0 ? ` (satır ${bulunan.satir})` : ''}: ${ileti}`);
  }

  return kok;
}

export function iskeletCikar(xml: string): Iskelet {
  const kok = ayristir(xml);

  if (kok.nodeName !== 'ProcessDefinition') {
    throw new AppError(`Bu bir süreç tanımı değil: kök eleman <${kok.nodeName}>, <ProcessDefinition> bekleniyordu.`);
  }

  const uyarilar: string[] = [];
  const zamanlanmis: string[] = [];
  const olaylar: string[] = [];
  const havuzElemanlari = cocuklar(in_(kok, 'Pools') ?? kok, 'Pool');
  const adimAdlari = new Map<string, string>();

  for (const h of havuzElemanlari) {
    for (const t of cocuklar(in_(h, 'Tasks') ?? h, 'Task')) adimAdlari.set(nitelik(t, 'Id').toLowerCase(), nitelik(t, 'Name'));
  }

  const hedefAdi = (hedef: string): string => adimAdlari.get(hedef.toLowerCase()) ?? hedef;

  const havuzlar: Havuz[] = havuzElemanlari.map((h) => {
    const havuzAdi = nitelik(h, 'Name');
    const rolElemanlari = cocuklar(in_(h, 'Roles') ?? h, 'Role');
    const rolAdlari = new Map(rolElemanlari.map((r) => [nitelik(r, 'Id').toLowerCase(), nitelik(r, 'Name')] as const));
    const formElemanlari = cocuklar(in_(h, 'Forms') ?? h, 'Form');

    const adimlar: Adim[] = cocuklar(in_(h, 'Tasks') ?? h, 'Task').map((t) => {
      const adimAdi = nitelik(t, 'Name');
      const rolId = nitelik(in_(t, 'Configurations', 'User') ?? t, 'Role');

      const aksiyonlar: Aksiyon[] = cocuklar(in_(t, 'Actions') ?? t, 'Action').map((a) => {
        const hedefler: string[] = [];

        for (const r of cocuklar(in_(a, 'Routes') ?? a, 'Route')) {
          const hedef = nitelik(r, 'Target');

          if (!hedef) continue;

          if (!adimAdlari.has(hedef.toLowerCase())) {
            uyarilar.push(`Havuz "${havuzAdi}", adım "${adimAdi}", aksiyon "${nitelik(a, 'Name')}": rota hedefi bulunamadı (${hedef}).`);
          }

          hedefler.push(hedefAdi(hedef));
        }

        const sira = nitelik(a, 'Order');

        return {
          id: nitelik(a, 'Id'),
          baslik: nitelik(a, 'Caption') || nitelik(a, 'Name'),
          sira: sira !== '' && Number.isFinite(Number(sira)) ? Number(sira) : null,
          hedefler,
          satir: satirOf(a),
        };
      });

      // Sunucu, Task/Evaluation'ın yanında eski yeri (Configurations/User/Evaluation) de okur.
      const degerlendirme = [...cocuklar(t, 'Evaluation'), ...cocuklar(in_(t, 'Configurations') ?? t, 'User').flatMap((u) => cocuklar(u, 'Evaluation'))].find(zamanlamaEtkin);

      if (degerlendirme) {
        const zamanlama = nitelik(in_(degerlendirme, 'Schedule') ?? degerlendirme, 'Name');

        const yer = `havuz "${havuzAdi}", adım "${adimAdi}"${zamanlama ? `, zamanlama "${zamanlama}"` : ''}`;

        zamanlanmis.push(yer);
        uyarilar.push(`Zamanlanmış görev: ${yer}.`);
      }

      const olay = (in_(t, 'Configurations', 'Event', 'EventName')?.textContent ?? '').trim();

      if (olay) {
        const yer = `havuz "${havuzAdi}", adım "${adimAdi}", olay "${olay}"`;

        olaylar.push(yer);
        uyarilar.push(`Olay dinleyicisi: ${yer}.`);
      }

      return {
        id: nitelik(t, 'Id'),
        ad: adimAdi,
        baslik: nitelik(t, 'Caption') || adimAdi,
        tip: nitelik(t, 'Module') && nitelik(t, 'Module') !== 'None' ? nitelik(t, 'Module') : nitelik(t, 'Type'),
        baslatici: nitelik(t, 'IsInitiator').toLowerCase() === 'true',
        rol: rolId ? (rolAdlari.get(rolId.toLowerCase()) ?? rolId) : null,
        satir: satirOf(t),
        aksiyonlar,
        betikler: betikleriTopla(t, (el) => {
          if (KAPSAYICI.has(el.nodeName)) return null;
          if (el.nodeName === 'Action') return `Aksiyon "${nitelik(el, 'Name')}"`;
          if (el.nodeName === 'Route') return `Rota → ${hedefAdi(nitelik(el, 'Target')) || '?'}`;

          return el.nodeName;
        }),
      };
    });

    const betikler: Betik[] = [
      ...HAVUZ_ISLERI.flatMap((ad) => {
        const el = in_(h, ad);

        return el ? betikleriTopla(el, (c) => c.nodeName, ad) : [];
      }),
      ...rolElemanlari.flatMap((r) => betikleriTopla(r, (c) => c.nodeName, `Rol "${nitelik(r, 'Name')}"`)),
      ...formElemanlari.flatMap((f) => {
        const betik = in_(f, 'Script');

        return betik ? betikleriTopla(betik, (c) => c.nodeName, `Form "${nitelik(f, 'Name')}" / Script`) : [];
      }),
    ];

    return {
      id: nitelik(h, 'Id'),
      ad: havuzAdi,
      kokEleman: nitelik(h, 'RootElement'),
      satir: satirOf(h),
      roller: rolElemanlari.map((r) => ({ id: nitelik(r, 'Id'), ad: nitelik(r, 'Name'), satir: satirOf(r) })),
      adimlar,
      formlar: formElemanlari.map((f) => ({ id: nitelik(f, 'Id'), ad: nitelik(f, 'Name'), satir: satirOf(f) })),
      betikler,
    };
  });

  const kutuphaneler: Iskelet['kutuphaneler'] = [];

  for (const servis of cocuklar(in_(kok, 'WebServices') ?? kok, 'WebService')) {
    for (const sozlesme of cocuklar(in_(servis, 'Contracts') ?? servis, 'Contract')) {
      for (const islem of cocuklar(in_(sozlesme, 'Operations') ?? sozlesme, 'Operation')) {
        const kod = in_(islem, 'Code', 'Content');
        const metin = (kod?.textContent ?? '').trim();

        kutuphaneler.push({
          ad: `${nitelik(sozlesme, 'Name')}.${nitelik(islem, 'Name')}`,
          satir: satirOf(kod && metin ? kod : islem),
          satirSayisi: metin ? satirSay(metin) : 0,
        });
      }
    }
  }

  return {
    surumNiteligi: kok.getAttribute('Version'),
    satirSayisi: xml.split('\n').length,
    havuzlar,
    ekranlar: cocuklar(in_(kok, 'Screens') ?? kok, 'Screen').map((e) => {
      const betik = in_(e, 'Script', 'Content');

      return { id: nitelik(e, 'Id'), ad: nitelik(e, 'Name'), satir: satirOf(e), betikSatiri: betik && (betik.textContent ?? '').trim() ? satirOf(betik) : null };
    }),
    semalar: cocuklar(in_(kok, 'Schemas') ?? kok, 'Schema').map((s) => ({
      ad: nitelik(s, 'Name'),
      tabloSayisi: cocuklar(in_(s, 'Tables') ?? s, 'Table').length,
      satir: satirOf(s),
    })),
    kutuphaneler,
    zamanlanmis,
    olaylar,
    uyarilar,
  };
}

/**
 * Sunucunun bu <Evaluation>'ı etkin sayıp saymayacağı (TaskEvaluator.DeserializeCore ile aynı kural, şüphede "etkin"):
 * Enabled2 varsa onun değeri; yoksa Enabled="False" değilse ve betik doluysa etkindir.
 */
function zamanlamaEtkin(ev: XElement): boolean {
  const yeni = nitelik(ev, 'Enabled2').trim().toLowerCase();

  if (yeni !== '') return yeni !== 'false';

  return nitelik(ev, 'Enabled') !== 'False' && (ev.textContent ?? '').trim() !== '';
}

/** Belgedeki eleman adlarının sayıları; sunucunun düşürdüğü eleman türlerini bulmak için. */
export function etiketSayilari(xml: string): Map<string, number> {
  const sayilar = new Map<string, number>();

  const gez = (el: XElement): void => {
    sayilar.set(el.nodeName, (sayilar.get(el.nodeName) ?? 0) + 1);
    for (const c of cocuklar(el)) gez(c);
  };

  gez(ayristir(xml));

  return sayilar;
}

/**
 * Belgedeki bütün dolu betik/içerik metinleri (alt elemanı olmayan <Content>), satır sonu \n'e çevrilmiş ve kırpılmış.
 * Gönderilen XML ile sunucunun sakladığını karşılaştırmak için: sunucu XML'i yeniden yazar, betik metni aynı kalmalıdır.
 */
export function betikMetinleri(xml: string): string[] {
  const sonuc: string[] = [];

  const gez = (el: XElement): void => {
    for (const c of cocuklar(el)) {
      if (c.nodeName === 'Content' && cocuklar(c).length === 0) {
        const metin = (c.textContent ?? '').replace(/\r\n?/g, '\n').trim();

        if (metin) sonuc.push(metin);
      } else {
        gez(c);
      }
    }
  };

  gez(ayristir(xml));

  return sonuc;
}

const betikSatiri = (b: Betik, girinti: string): string => `${girinti}betik ${b.tur} @${b.satir} (${b.satirSayisi} satır)`;

function havuzMetni(h: Havuz): string[] {
  const satirlar = [`Havuz "${h.ad}" (kök: ${h.kokEleman || '—'}) @${h.satir}`];

  if (h.roller.length) satirlar.push(`  Roller: ${h.roller.map((r) => `${r.ad} @${r.satir}`).join(', ')}`);
  if (h.formlar.length) satirlar.push(`  Formlar: ${h.formlar.map((f) => `${f.ad} @${f.satir}`).join(', ')}`);

  for (const b of h.betikler) satirlar.push(betikSatiri(b, '  '));

  for (const a of h.adimlar) {
    const ozellik = [a.tip, a.baslatici ? 'başlatıcı' : '', a.rol ? `rol: ${a.rol}` : ''].filter(Boolean).join(', ');
    const baslik = a.baslik && a.baslik !== a.ad ? ` "${a.baslik}"` : '';

    satirlar.push(`  Adım ${a.ad}${baslik} [${ozellik}] @${a.satir}`);

    for (const x of a.aksiyonlar) {
      satirlar.push(`    aksiyon "${x.baslik}"${x.sira === null ? '' : ` (sıra ${x.sira})`} → ${x.hedefler.join(', ') || '(rota yok)'} @${x.satir}`);
    }

    for (const b of a.betikler) satirlar.push(betikSatiri(b, '    '));
  }

  return satirlar;
}

function kirp(satirlar: string[], not: string): string {
  const sonuc: string[] = [];
  let uzunluk = not.length + 1;

  for (const s of satirlar) {
    if (uzunluk + s.length + 1 > SINIR) return [...sonuc, not].join('\n');

    sonuc.push(s);
    uzunluk += s.length + 1;
  }

  return sonuc.join('\n');
}

/** İskeletin okunur metni. Betik gövdesi içermez; 20 000 karakteri geçmez. `@N` dosyadaki satır numarasıdır. */
export function iskeletMetni(i: Iskelet, secenek: { havuz?: string } = {}): string {
  const baslik = [`ProcessDefinition Version=${i.surumNiteligi ?? '?'} · ${i.satirSayisi} satır · @N = satır numarası`];

  if (i.uyarilar.length) baslik.push('Uyarılar:', ...i.uyarilar.map((u) => `  ! ${u}`));

  const digerleri: string[] = [];

  if (i.ekranlar.length) digerleri.push(`Ekranlar: ${i.ekranlar.map((e) => `${e.ad} @${e.satir}`).join(', ')}`);
  if (i.semalar.length) digerleri.push(`Şemalar: ${i.semalar.map((s) => `${s.ad} (${s.tabloSayisi} tablo) @${s.satir}`).join(', ')}`);

  if (i.kutuphaneler.length) {
    digerleri.push('Kütüphaneler:', ...i.kutuphaneler.map((k) => `  ${k.ad} @${k.satir} (${k.satirSayisi} satır)`));
  }

  if (secenek.havuz) {
    const aranan = secenek.havuz.trim().toLowerCase();
    const havuz = i.havuzlar.find((h) => h.ad.toLowerCase() === aranan) ?? i.havuzlar.find((h) => h.ad.toLowerCase().includes(aranan));

    if (!havuz) return `"${secenek.havuz}" adında havuz bulunamadı. Havuzlar: ${i.havuzlar.map((h) => h.ad).join(', ') || '(yok)'}`;

    return kirp([...baslik, ...havuzMetni(havuz)], '… (çıktı kısaltıldı; ayrıntı için dosyada ilgili satıra bakın)');
  }

  const tam = [...baslik, ...i.havuzlar.flatMap(havuzMetni), ...digerleri].join('\n');

  if (tam.length <= SINIR) return tam;

  const ozet = i.havuzlar.map(
    (h) =>
      `Havuz "${h.ad}" @${h.satir}: ${h.adimlar.length} adım, ${h.adimlar.reduce((n, a) => n + a.aksiyonlar.length, 0)} aksiyon, ` +
      `${h.betikler.length + h.adimlar.reduce((n, a) => n + a.betikler.length, 0)} betik`,
  );

  return kirp(
    [...baslik, 'Süreç büyük; yalnız özet gösteriliyor. Ayrıntı için havuz adını vererek yeniden çağırın.', ...ozet, ...digerleri],
    '… (çıktı kısaltıldı)',
  );
}

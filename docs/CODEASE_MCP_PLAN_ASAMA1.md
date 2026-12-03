# CodEase MCP — Aşama 1 (Okuma) Uygulama Planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude'un bir CodEase ortamındaki süreçleri listeleyip seçilen sürümün XML'ini yerel çalışma klasörüne çekebildiği ve iskeletini çıkarabildiği, yalnızca okuyan bir MCP sunucusu.

**Architecture:** stdio üzerinden çalışan tek bir Node süreci. Sunucuya giden her çağrı, yazma çağrılarını ağa çıkmadan reddeden bir "salt okunur" katmandan geçer. Giriş MCP'nin dışında, ayrı bir terminal komutuyla yapılır; MCP yalnızca saklanan token'ı kullanır.

**Tech Stack:** Node ≥ 22, TypeScript (`tsx` ile doğrudan çalışır, derleme yok), `@modelcontextprotocol/sdk`, `zod`, `@xmldom/xmldom`, test için `node --test`.

**Spec:** `CODEASE_MCP_TASARIM.md` (aynı dizin). Bu plan yalnızca §8'deki **Aşama 1**'i kapsar. Aşama 2 (yazma) ayrı plan ve ayrı onay ister.

## Global Constraints

- Kod `codEase-master/codease-mcp/` altında durur. `codEase-master` deposuna **eklenmez, commit edilmez** (kullanıcı kararı; sonra ayrı depoya taşınacak). Planda commit adımı yoktur.
- **Hiçbir test ağa çıkmaz.** Tüm testler sahte `fetch` ile çalışır. Gerçek sunucuya karşı deneme yalnızca kullanıcı tarafından, kendi hesabıyla yapılır; uygulayıcı canlı ortama giriş yapmaz.
- Bu aşamada sunucuya gidebilecek çağrılar yalnızca şunlardır: `Folders/getFolderTree`, `Folders/listProcesses`, `Processes/get`, `ProcessVersions/getDiagram`, `ProcessVersions/editGraph` (**yalnızca `readOnly: true` ile**). Başka her çağrı ağa çıkmadan reddedilir.
- RPC kuralları: adres `<kök>rpc/<Servis>/<metot>`, metot adı camelCase ve büyük/küçük harfe duyarlı, başlık `Authentication: Bearer <token>` (`Authorization` değil), yanıt `{"d": …}`.
- Sunucuya nazik davranılır: istekler **sırayla** gider (aynı anda tek istek), sunucu hata dönerse **yeniden denenmez**, başarısız giriş **yeniden denenmez**.
- Çalışma klasörü `~/.codease-mcp/calisma/`, ayar `~/.codease-mcp/ortamlar.json`, token `~/.codease-mcp/tokenlar.json` (dosya izni `0600`). Kök, testlerde `CODEASE_MCP_HOME` ortam değişkeniyle değiştirilir.
- Parola hiçbir dosyaya yazılmaz, günlüğe düşmez. Token ve süreç XML'i hiçbir araç yanıtına konmaz.
- Ortam adresi `https://` olmalıdır (`http://localhost` hariç).
- Kullanıcıya dönen tüm metinler Türkçedir. Araç adları: `ortam_listele`, `surec_listele`, `surum_listele`, `surec_cek`, `surec_iskelet`.
- Sürüm durumları: `0 Active`, `1 TestMode`, `2 Editing`, `9 Archived`. Sunucu sayı ya da ad döndürebilir; ikisi de kabul edilir.

## Review Focus

1. **Token yok ya da süresi dolmuş (401).** Araç, kendiliğinden giriş denemeden, hangi komutun çalıştırılacağını söyleyen tek satırlık Türkçe hata döner. → Görev 4
2. **Yerelde düzenlenmiş dosyanın üzerine yeniden çekme.** Çekilen dosya künyedeki özetle uyuşmuyorsa üzerine yazılmaz; yeni çekim ayrı adla kaydedilir ve bu söylenir. → Görev 5
3. **Türkçe karakterli, `/` içeren ya da aynı adlı süreçler.** Klasör adı güvenli ve benzersiz üretilir; iki farklı süreç aynı klasöre düşmez. → Görev 5
4. **Çok büyük süreç (15 bin satır, birkaç MB).** XML yanıta girmez; iskelet çıktısı sınırlı kalır, betik gövdeleri değil yalnızca yerleri ve satır sayıları listelenir. → Görev 6, 7
5. **Bozuk ya da `ProcessDefinition` olmayan XML.** İskelet aracı çökmek yerine satır numarasıyla anlaşılır hata döner. → Görev 6

## Dosya yapısı

```
codease-mcp/
├── package.json, tsconfig.json, README.md
├── src/
│   ├── hatalar.ts            hata sınıfları
│   ├── codease/
│   │   ├── rpc.ts            JSON-RPC taşıyıcı        (codease-asistan'dan kopya)
│   │   ├── cookies.ts        çerez kavanozu           (kopya)
│   │   ├── culture.ts        kültür çerezi            (kopya)
│   │   ├── auth.ts           parola ile giriş zinciri (kopya)
│   │   ├── salt-okunur.ts    yazma çağrılarını reddeden katman + sıralı kuyruk
│   │   └── platform.ts       klasör/süreç/sürüm/XML okuma
│   ├── ayar.ts               ortamlar.json ve tokenlar.json
│   ├── calisma.ts            çalışma klasörü, künye, dosya adları
│   ├── iskelet.ts            XML → iskelet
│   ├── araclar.ts            beş MCP aracının tanımı
│   ├── sunucu.ts             stdio giriş noktası
│   └── giris.ts              terminal komutu: giris / cikis
└── test/
    ├── *.test.ts
    └── ornek/kucuk-surec.xml
```

Kopyalanacak kaynaklar: `/Users/mobligo/Desktop/codease/codease-asistan/src/codease/{rpc,cookies,culture,auth}.ts`, `src/errors.ts` ve testleri `test/{client,auth}.test.ts`.

---

### Task 1: İskelet proje ve salt okunur taşıyıcı

**Files:**
- Create: `codease-mcp/package.json`, `codease-mcp/tsconfig.json`
- Create: `codease-mcp/src/hatalar.ts`, `src/codease/{rpc,cookies,culture,auth}.ts` (kopya), `src/codease/salt-okunur.ts`
- Test: `test/rpc.test.ts`, `test/auth.test.ts` (kopya, yollar uyarlanır), `test/salt-okunur.test.ts`

**Interfaces:**
- Consumes: —
- Produces:
  - `hatalar.ts`: `class AppError extends Error { status: number }`, `class CodeaseError extends AppError { code: string | null }`, `class YasakCagri extends AppError`
  - `rpc.ts`: `interface RpcTransport { call<T>(service: string, method: string, params?: Record<string, unknown>): Promise<T> }`, `class RpcClient` (`{ baseUrl, token, fetchImpl? }`)
  - `auth.ts`: `loginWithPassword(username, password, { baseUrl, fetchImpl? }): Promise<{ token: string; jar: CookieJar }>`
  - `salt-okunur.ts`: `class SaltOkunurRpc implements RpcTransport` — `constructor(inner: RpcTransport)`

- [ ] **Step 1: Projeyi kur.** `package.json`: `"type": "module"`, `"engines": { "node": ">=22" }`, betikler `"test": "node --import tsx --test test/*.test.ts"`, `"typecheck": "tsc --noEmit"`, `"sunucu": "tsx src/sunucu.ts"`, `"giris": "tsx src/giris.ts"`. Bağımlılıklar: `@modelcontextprotocol/sdk`, `zod`, `@xmldom/xmldom`, `tsx`; geliştirme: `typescript`, `@types/node`. `tsconfig.json` `codease-asistan`'dakiyle aynı ayarlarda. `npm install` çalıştır.

- [ ] **Step 2: Taşıyıcıyı ve testlerini kopyala.** Dört kaynak dosyayı ve `errors.ts`'i (adı `hatalar.ts` olur, `SettingsError` alınmaz) kopyala; içe aktarma yollarını düzelt. `rpc.ts`'ten `AllowListedRpc` çıkarılır (yerine Step 4'teki sınıf gelir). `client.test.ts` → `rpc.test.ts`.

  Run: `npm test` — Expected: kopyalanan testler PASS.

- [ ] **Step 3: Salt okunur katmanın testini yaz** (`test/salt-okunur.test.ts`). `inner` çağrıları bir diziye kaydeden sahte taşıyıcıdır.

```ts
test('izinli okuma çağrıları içeri geçer', async () => {
  for (const [s, m, p] of [
    ['Folders', 'getFolderTree', {}],
    ['Folders', 'listProcesses', { folderId: 'f' }],
    ['Processes', 'get', { id: 'p' }],
    ['ProcessVersions', 'getDiagram', { versionId: 'v', culture: 'tr' }],
    ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }],
  ] as const) await rpc.call(s, m, p);
  assert.equal(kayit.length, 5);
});

test('yazma çağrıları ağa çıkmadan reddedilir', async () => {
  for (const [s, m] of [
    ['ProcessVersions', 'saveGraph'], ['ProcessVersions', 'commitGraph'], ['ProcessVersions', 'discardGraph'],
    ['ProcessVersions', 'changeState'], ['ProcessVersions', 'deleteVersion'], ['ProcessVersions', 'createVersion'],
    ['ProcessVersions', 'copyTo'], ['Processes', 'deleteProcess'], ['Processes', 'create'], ['WorkItems', 'initiate'],
  ] as const) await assert.rejects(rpc.call(s, m, {}), YasakCagri);
  assert.equal(kayit.length, 0);
});

test('editGraph readOnly true değilse reddedilir', async () => {
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true }), YasakCagri);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: false }), YasakCagri);
  await assert.rejects(rpc.call('ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: 'true' }), YasakCagri);
  assert.equal(kayit.length, 0);
});

test('istekler sırayla gider', async () => {
  // inner her çağrıda 10 ms bekler ve "aynı anda süren çağrı" sayacını tutar; 5 çağrı Promise.all ile atılır
  assert.equal(enYuksekEszamanli, 1);
});

test('bir çağrı hata verirse kuyruk tıkanmaz', async () => {
  // ilk çağrı reddeder, ikinci çağrı yine de sonuçlanır
});
```

- [ ] **Step 4: `SaltOkunurRpc`'yi yaz.** İzin listesi sabit bir `Set` (`"servis/metot"`, küçük harf; Global Constraints'teki beş çağrı). `editGraph` için `params.readOnly === true` (katı eşitlik) şartı. İzin denetimi kuyruğa girmeden önce yapılır. Sıralama tek bir zincirlenen `Promise` ile.

  Run: `npm test && npm run typecheck` — Expected: PASS, tip hatası yok.

---

### Task 2: Ayar ve token deposu

**Files:**
- Create: `src/ayar.ts`
- Test: `test/ayar.test.ts`

**Interfaces:**
- Consumes: `AppError`
- Produces:
  - `kokDizin(): string` — `process.env.CODEASE_MCP_HOME ?? ~/.codease-mcp`
  - `interface Ortam { ad: string; adres: string; kullanici?: string }`
  - `ortamlariOku(): Ortam[]`, `ortamBul(ad: string): Ortam` (yoksa mevcut adları sayan `AppError`)
  - `tokenOku(ortam: string): string | null`, `tokenYaz(ortam: string, token: string): void`, `tokenSil(ortam: string): void`

`ortamlar.json` biçimi:

```json
{ "ortamlar": { "metropol": { "adres": "https://ornek.codease.io/", "kullanici": "ad.soyad" } } }
```

- [ ] **Step 1: Testleri yaz.** Her test `CODEASE_MCP_HOME`'u geçici bir dizine alır.

```ts
test('ortamlar.json yoksa boş liste ve örnek içeren hata', () => {
  assert.deepEqual(ortamlariOku(), []);
  assert.throws(() => ortamBul('x'), /ortamlar\.json/);
});
test('adres sonuna / eklenir', () => { /* "https://a.b" → "https://a.b/" */ });
test('http adresi reddedilir, http://localhost kabul edilir', () => {});
test('bilinmeyen ortam, tanımlı adları sayar', () => { assert.throws(() => ortamBul('yok'), /metropol/); });
test('ortam adı büyük/küçük harfe duyarsız bulunur', () => {});
test('token yazılır, okunur, silinir; dosya izni 0600', () => {
  tokenYaz('metropol', 'T'); assert.equal(tokenOku('metropol'), 'T');
  assert.equal(statSync(join(kokDizin(), 'tokenlar.json')).mode & 0o777, 0o600); // Windows'ta bu satır atlanır
  tokenSil('metropol'); assert.equal(tokenOku('metropol'), null);
});
test('bozuk ortamlar.json, dosya yolunu söyleyen hata verir', () => {});
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL (modül yok).
- [ ] **Step 3: `ayar.ts`'yi yaz.** Eşzamanlı `fs` çağrıları; kök dizin yoksa `0700` ile oluşturulur.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

---

### Task 3: Giriş komutu

**Files:**
- Create: `src/giris.ts`
- Test: `test/giris.test.ts`

**Interfaces:**
- Consumes: `ortamBul`, `tokenYaz`, `tokenSil`, `loginWithPassword`
- Produces: `girisYap(ortamAdi: string, kullanici: string, parola: string, fetchImpl?: typeof fetch): Promise<void>`; komut satırı: `npm run giris -- <ortam>` ve `npm run giris -- <ortam> --cikis`

- [ ] **Step 1: Testleri yaz.**

```ts
test('başarılı giriş token\'ı kaydeder', async () => { /* sahte fetch zinciri → tokenOku(...) === 'TOK' */ });
test('başarısız giriş token yazmaz ve yeniden denemez', async () => {
  await assert.rejects(girisYap('metropol', 'u', 'yanlis', sahte));
  assert.equal(tokenOku('metropol'), null);
  assert.equal(loginPostSayisi, 1);
});
test('hata metninde parola geçmez', async () => { /* reddedilen hatanın message ve stack alanlarında 'yanlis' yok */ });
```

  Sahte `fetch` zinciri `test/auth.test.ts`'teki yardımcıdan alınır.

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: `giris.ts`'yi yaz.** Kullanıcı adı `ortamlar.json`'daki `kullanici` ile önerilir; parola terminalde **yankısız** okunur (`process.stdin` ham kip). Terminal değilse (`!process.stdin.isTTY`) "bu komut terminalde çalıştırılmalı" diyerek çıkar. `--cikis` token'ı siler. Dosya doğrudan çalıştırıldığında komut satırını işler; içe aktarıldığında yalnızca `girisYap`'ı verir.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

---

### Task 4: Platform okuma katmanı

**Files:**
- Create: `src/codease/platform.ts`
- Test: `test/platform.test.ts`

**Interfaces:**
- Consumes: `RpcTransport`, `SaltOkunurRpc`, `RpcClient`, `ortamBul`, `tokenOku`, `CodeaseError`, `AppError`
- Produces:
  - `type Durum = 'Active' | 'TestMode' | 'Editing' | 'Archived' | 'Bilinmiyor'`
  - `interface Klasor { id: string; ad: string; yol: string }` (`yol`: `"Üst / Alt"`)
  - `interface Surec { id: string; ad: string; klasorId: string; klasorYolu: string }`
  - `interface Surum { id: string; surecId: string; no: string; durum: Durum; aciklama: string; duzenlenebilir: boolean; sonDegisiklik: string | null; sonDegistiren: string | null }`
  - `class Platform { constructor(rpc: RpcTransport, saat?: () => number); klasorler(): Promise<Klasor[]>; surecler(klasorId?: string): Promise<Surec[]>; surumler(surecId: string): Promise<{ surec: Surec; surumler: Surum[] }>; xmlOku(surumId: string): Promise<string> }`
  - `platformAc(ortamAdi: string, fetchImpl?: typeof fetch): Platform` — token yoksa `AppError`

- [ ] **Step 1: Testleri yaz.** Sahte taşıyıcı, verilen `servis/metot` için hazır yanıt döner ve çağrıları kaydeder.

```ts
test('klasör ağacı düzleşir ve yol üretir', async () => {
  // getFolderTree → { folders: [{ id:'1', name:'İK', folders:[{ id:'2', name:'İzin', folders:[] }] }] }
  assert.deepEqual((await p.klasorler()).map(k => k.yol), ['İK', 'İK / İzin']);
});
test('klasör verilmezse tüm klasörlerin süreçleri gelir', async () => {});
test('sürüm durumu sayı ya da ad olarak gelse de adlandırılır', async () => {
  // state: 0, 1, 2, 9, "TestMode", 7  →  Active, TestMode, Editing, Archived, TestMode, Bilinmiyor
});
test('sürüm numarası nesne gelirse "1.2.3" olur', async () => { /* { major:1, minor:2, revision:3 } */ });
test('xmlOku editGraph\'ı readOnly:true ve format:true ile çağırır', async () => {
  assert.deepEqual(kayit[0], ['ProcessVersions', 'editGraph', { versionId: 'v', format: true, readOnly: true }]);
});
test('xmlOku yanıtta graph ya da Graph anahtarını kabul eder', async () => {});
test('xmlOku boş graph gelirse hata verir', async () => { await assert.rejects(p.xmlOku('v'), /boş/); });
test('liste sonuçları 30 sn önbelleklenir, xmlOku önbelleklenmez', async () => { /* saat() ile zaman ilerletilir */ });
test('401, giriş komutunu söyleyen hataya çevrilir', async () => {
  await assert.rejects(p.klasorler(), /npm run giris -- metropol/);
});
test('token yoksa platformAc giriş komutunu söyler', () => { assert.throws(() => platformAc('metropol'), /npm run giris -- metropol/); });
test('sunucu hatası yeniden denenmez', async () => { /* 500 → tek çağrı */ });
test('yetki hatası, okumanın da yazma yetkisi istediğini açıklar', async () => {
  // editGraph 500 döner → hata metni "bu süreçte yazma yetkiniz olmalı" ifadesini içerir
});
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: `platform.ts`'yi yaz.** `platformAc` zinciri: `RpcClient` (`onUnauthorized` verilmez) → `SaltOkunurRpc` → `Platform`. Yanıt alanları sunucuda küçük harfle tanımlı (`id`, `name`, `folders`, `versions`, `state`, `number`, `description`, `editAllowed`, `lastUpdateDate`, `lastUpdatedBy`); `lastUpdatedBy` bir kimlik nesnesi ya da Guid olabilir, varsa `caption`/`name` alanı kullanılır, yoksa değer metne çevrilir.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: PASS.

---

### Task 5: Çalışma klasörü ve künye

**Files:**
- Create: `src/calisma.ts`
- Test: `test/calisma.test.ts`

**Interfaces:**
- Consumes: `kokDizin`, `Surec`, `Surum`, `Ortam`, `AppError`
- Produces:
  - `interface Kunye { ortam: string; adres: string; surecId: string; surecAdi: string; surumId: string; surumNo: string; durum: Durum; sonDegisiklik: string | null; cekilmeZamani: string; sha256: string }`
  - `dosyaKaydet(ortam: Ortam, surec: Surec, surum: Surum, xml: string, simdi?: Date): { dosya: string; kunyeDosyasi: string; not: string | null }`
  - `kunyeOku(dosya: string): Kunye | null`
  - `guvenliAd(ad: string): string`

Yerleşim: `<kök>/calisma/<ortam>/<guvenliAd(süreç adı)>-<süreç Id'nin ilk 8 hanesi>/v<sürüm no>-<sürüm Id'nin ilk 8 hanesi>.xml`, yanında aynı adla `.kunye.json`.

- [ ] **Step 1: Testleri yaz.**

```ts
test('güvenli ad Türkçe harfleri sadeleştirir, ayraçları atar', () => {
  assert.equal(guvenliAd('Çözüm Merkezi / Şikâyet: v2'), 'cozum-merkezi-sikayet-v2');
  assert.equal(guvenliAd('../../etc'), 'etc');
  assert.equal(guvenliAd('   '), 'surec');
});
test('aynı adlı iki süreç ayrı klasöre düşer', () => { /* Id'leri farklı → yollar farklı */ });
test('dosya ve künye yazılır; künyedeki özet dosyayla uyuşur', () => {});
test('değişmemiş dosyanın üzerine yeniden çekilir', () => { /* not === null, tek dosya */ });
test('yerelde düzenlenmiş dosyanın üzerine yazılmaz', () => {
  // ilk çekim, dosya elle değiştirilir, ikinci çekim
  // → eski dosya olduğu gibi durur; yeni içerik "…-<yyyyMMdd-HHmmss>.xml" adına yazılır; not bunu söyler
});
test('hedef bir git deposunun içindeyse reddedilir', () => {
  // CODEASE_MCP_HOME, içinde .git klasörü olan bir dizinin altına ayarlanır
  assert.throws(() => dosyaKaydet(...), /git/);
});
test('künyesi olmayan dosya için kunyeOku null döner', () => {});
test('XML baytları değiştirilmeden yazılır', () => { /* CRLF, BOM ve sondaki boşluk korunur */ });
```

- [ ] **Step 2: Run** `npm test` — Expected: FAIL.
- [ ] **Step 3: `calisma.ts`'yi yaz.** Git denetimi: hedef dizinden köke doğru `.git` aranır. Özet `sha256`, UTF-8 baytları üzerinden.
- [ ] **Step 4: Run** `npm test` — Expected: PASS.

---

### Task 6: İskelet çıkarıcı

**Files:**
- Create: `src/iskelet.ts`, `test/ornek/kucuk-surec.xml`
- Test: `test/iskelet.test.ts`

**Interfaces:**
- Consumes: `AppError`
- Produces:
  - `interface Iskelet { surumNiteligi: string | null; satirSayisi: number; havuzlar: Havuz[]; semalar: { ad: string; tabloSayisi: number; satir: number }[]; kutuphaneler: { ad: string; satir: number }[]; uyarilar: string[] }`
  - `interface Havuz { id: string; ad: string; kokEleman: string; satir: number; roller: { id: string; ad: string; satir: number }[]; adimlar: Adim[]; formlar: { id: string; ad: string; satir: number }[] }`
  - `interface Adim { id: string; ad: string; baslik: string; tip: string; baslatici: boolean; rol: string | null; satir: number; aksiyonlar: { id: string; baslik: string; sira: number | null; hedefler: string[]; satir: number }[]; betikler: { tur: string; satir: number; satirSayisi: number }[] }`
  - `iskeletCikar(xml: string): Iskelet`
  - `iskeletMetni(i: Iskelet, secenek?: { havuz?: string }): string`

- [ ] **Step 1: Eleman adlarını gerçek dosyalardan çıkar.** `../codease-platform/referans/10-xml-eleman-referansi.md` ve `../codease-platform/referans/01-surec-tanimi-xml.md` okunur; `../codease-platform/surecler/LeaveRequest_Armor.xml` üzerinde `Pool`, `Task`, `Action`, `Route`, `Role`, `Form`, `Schema`, betik taşıyan elemanlar (`PreWork`, `PostWork` ve diğerleri) ile zamanlanmış görev ve olay tanımlarının gerçek adları ve yerleri doğrulanır. Bulunan betik eleman adları `iskelet.ts`'te tek bir sabit listede toplanır. **Tahminle ad yazılmaz.**

- [ ] **Step 2: Küçük örnek dosyayı yaz** (`test/ornek/kucuk-surec.xml`): gerçek yapıya birebir uyan, elle yazılmış, müşteri verisi içermeyen küçük bir süreç — 1 havuz, 2 rol, 3 adım (biri başlatıcı), adımlarda toplam 4 aksiyon ve rotaları, 1 form, 1 şema (2 tablo), bir adımda `PreWork` ve `PostWork`.

- [ ] **Step 3: Testleri yaz.**

```ts
test('havuz, rol, adım, aksiyon, form sayıları', () => {
  const i = iskeletCikar(ornek);
  assert.equal(i.havuzlar.length, 1);
  assert.equal(i.havuzlar[0].roller.length, 2);
  assert.equal(i.havuzlar[0].adimlar.length, 3);
  assert.equal(i.havuzlar[0].adimlar.flatMap(a => a.aksiyonlar).length, 4);
  assert.equal(i.havuzlar[0].formlar.length, 1);
  assert.equal(i.semalar[0].tabloSayisi, 2);
});
test('rota hedefi Guid değil adım adı olarak verilir', () => {});
test('hedefi bulunamayan rota uyarılara düşer', () => {});
test('adımın rolü rol adıyla verilir', () => {});
test('satır numaraları dosyadaki gerçek satırı gösterir', () => {
  // örnek dosyada "<Task" ile başlayan satırların numaraları, adimlar[].satir ile birebir eşit
});
test('betiklerin gövdesi değil yeri ve satır sayısı listelenir', () => {
  assert.ok(!iskeletMetni(i).includes('$Xml'));
});
test('zamanlanmış görev ya da olay dinleyicisi varsa uyarılara yazılır', () => {});
test('bozuk XML satır numaralı hata verir', () => { assert.throws(() => iskeletCikar('<a><b></a>'), /satır/); });
test('kök ProcessDefinition değilse hata verir', () => { assert.throws(() => iskeletCikar('<x/>'), /ProcessDefinition/); });
test('metin çıktısı 20 000 karakteri geçmez; geçerse havuz seçilmesini söyler', () => {
  // 40 havuz × 30 adımlık üretilmiş iskelet
});
test('havuz seçeneği yalnız o havuzu yazar', () => {});
test('gerçek süreç dosyalarının hepsi hatasız işlenir', { skip: !existsSync(SURECLER) }, () => {
  // ../codease-platform/surecler/*.xml: her biri için iskeletCikar hata vermez, en az 1 havuz döner
});
```

- [ ] **Step 4: Run** `npm test` — Expected: FAIL.
- [ ] **Step 5: `iskelet.ts`'yi yaz.** `@xmldom/xmldom` `DOMParser`, hata yakalayıcısı ile; düğümlerin `lineNumber` alanı kullanılır. Betik satır sayısı, elemanın metin içeriğindeki satır sonu sayısından hesaplanır.
- [ ] **Step 6: Run** `npm test` — Expected: PASS (gerçek dosya testi dahil).

---

### Task 7: MCP sunucusu ve kurulum belgesi

**Files:**
- Create: `src/araclar.ts`, `src/sunucu.ts`, `README.md`
- Test: `test/araclar.test.ts`

**Interfaces:**
- Consumes: `ortamlariOku`, `tokenOku`, `platformAc`, `Platform`, `dosyaKaydet`, `kunyeOku`, `iskeletCikar`, `iskeletMetni`
- Produces: `sunucuKur(bagimlilik?: { platformAc?: typeof platformAc }): McpServer`

| Araç | Girdi | Çıktı (metin) |
|---|---|---|
| `ortam_listele` | — | Her ortam: ad, adres, "giriş yapılmış / yapılmamış" |
| `surec_listele` | `ortam`, `klasor?` (ad ya da yolun parçası), `ara?` | Klasör yolu, süreç adı, süreç Id |
| `surum_listele` | `ortam`, `surec` (Id ya da ad) | Sürüm no, durum, açıklama, son değiştiren, tarih, sürüm Id |
| `surec_cek` | `ortam`, `surum` (sürüm Id) | Dosya yolu, künye özeti, varsa not, ardından iskelet |
| `surec_iskelet` | `dosya`, `havuz?` | İskelet |

- [ ] **Step 1: Kurulu SDK'nın arayüzünü oku.** `node_modules/@modelcontextprotocol/sdk/README.md` içinden araç kaydetme, stdio taşıyıcı ve bellek içi test taşıyıcısının güncel adları alınır. Ezberden yazılmaz.

- [ ] **Step 2: Testleri yaz.** Sunucu, SDK'nın bellek içi taşıyıcısı ve istemcisiyle çağrılır; `platformAc` yerine sahte verilir.

```ts
test('beş araç listelenir, başka araç yoktur', async () => {
  assert.deepEqual(adlar.sort(), ['ortam_listele', 'surec_cek', 'surec_iskelet', 'surec_listele', 'surum_listele']);
});
test('surec_cek yanıtı dosya yolunu içerir, XML içermez', async () => {
  assert.match(metin, /calisma/); assert.ok(!metin.includes('<ProcessDefinition'));
});
test('surec_cek Active sürümü de çeker ve durumunu yazar', async () => {});
test('surum_listele süreç adıyla çalışır; ad birden fazla sürece uyarsa adayları sayar', async () => {});
test('surec_listele sonucu 200 satırla sınırlar ve daraltmayı söyler', async () => {});
test('hata Türkçe metinle ve isError ile döner, yığın izi içermez', async () => {});
test('hiçbir araç yanıtında token geçmez', async () => {});
test('surec_iskelet çalışma klasörü dışındaki dosyayı da okur ama künye yoksa bunu belirtir', async () => {});
```

- [ ] **Step 3: Run** `npm test` — Expected: FAIL.
- [ ] **Step 4: `araclar.ts` ve `sunucu.ts`'yi yaz.** Araç açıklamaları Türkçe ve kısa; `surec_cek` açıklamasında "dosya gerçek anahtar içerebilir, bir depoya kopyalama" uyarısı bulunur. `sunucu.ts` yalnızca `sunucuKur()` + stdio bağlantısıdır; `stdout`'a protokol dışında hiçbir şey yazılmaz (günlük `stderr`'e).
- [ ] **Step 5: Run** `npm test && npm run typecheck` — Expected: PASS.

- [ ] **Step 6: `README.md`'yi yaz.** İçerik: ne yaptığı ve ne yapmadığı (yalnız okur); kurulum (`npm install`); `~/.codease-mcp/ortamlar.json` örneği; giriş (`npm run giris -- <ortam>`); Claude Code'a ekleme (`claude mcp add codease -- npx tsx <tam yol>/src/sunucu.ts`); beş aracın birer satırlık açıklaması; çalışma klasörünün yeri ve "buradaki dosyalar gerçek anahtar içerir" uyarısı; okumanın da platformda yazma yetkisi istediği notu.

- [ ] **Step 7: Sunucunun açıldığını doğrula.**

  Run: `printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' | npx tsx src/sunucu.ts`
  Expected: `stdout`'ta tek bir JSON satırı, içinde `"serverInfo"`; başka çıktı yok.

---

## Kullanıcının yapacağı ilk gerçek deneme (uygulayıcı yapmaz)

1. `~/.codease-mcp/ortamlar.json`'a bir ortam yaz.
2. `npm run giris -- <ortam>` ile giriş yap.
3. Claude Code'a MCP'yi ekle, sırasıyla dene: `ortam_listele` → `surec_listele` → `surum_listele` → `surec_cek`.
4. Çekilen dosyayı, aynı sürümün platformdan elle kopyalanmış haliyle karşılaştır. Fark varsa (sunucu okurken yeniden yazıyor) not al; bu, Aşama 2'nin girdisidir.

Bu denemede doğrulanacak, koddan okunmuş ama canlıda görülmemiş noktalar: metot adlarının camelCase biçimi, `editGraph` yanıtındaki alan adı (`graph`/`Graph`), sürüm durumunun JSON'daki biçimi, salt okunur çekmenin gerçekten kilit almadığı ve sürüm durumunu değiştirmediği.

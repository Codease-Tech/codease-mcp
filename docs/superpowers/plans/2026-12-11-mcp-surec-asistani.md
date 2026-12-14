# MCP Süreç Asistanı Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `codease-mcp`'e web sohbet arka ucu eklemek: OpenRouter üzerinden model döngüsü, çalışma klasörüne kilitli dosya araçları, `/api/chat` (SSE), `/admin` ayar paneli ve kabuğa kaydolan `widget.js`. Mevcut stdio MCP sunucusu aynen çalışmaya devam eder.

**Architecture:** Mevcut araçlar (`src/araclar.ts`) transport'tan ayrılır: aynı tanımlar hem `McpServer`'a hem yeni `AracToplayici`'ya kaydolabilir. Oturum bazlı yalıtım (çalışma dizini, belirteç, ortam listesi) `AsyncLocalStorage` ile verilen bir `Baglam` üzerinden yapılır; `kokDizin()/ortamlariOku()/tokenOku()` bağlam varsa ondan okur, yoksa bugünkü dosya davranışını korur. HTTP katmanı `node:http` (yeni bağımlılık yok).

**Tech Stack:** Node ≥22, TypeScript (strict, `.ts` uzantılı importlar), `zod` 4 (`z.toJSONSchema`), `node:test`, `@modelcontextprotocol/sdk` (mevcut), OpenRouter OpenAI-uyumlu `/chat/completions`.

**Spec:** `docs/superpowers/specs/2026-12-11-sohbet-kabugu-ve-mcp-asistani-design.md` (§5.3, §9). Bu plan yalnızca **MCP asistanı** parçasıdır. **Sıra: önce kabuk planı (`plans/2026-12-11-kabuk.md`), sonra bu plan.** Görev 1–9 kabuktan bağımsızdır; Görev 10'un widget'ı kabuğun `register/baslat/mount` sözleşmesine dayanır.

## Global Constraints

- Node ≥22; testler `node --import tsx --test test/<dosya>.test.ts`; tüm paket: `npm test`. Tip denetimi: `npm run typecheck`.
- Yeni bağımlılık eklenmez. `codease-asistan` kodu import edilmez.
- Kod ve iletiler Türkçe, mevcut stile uyulur (Türkçe tanımlayıcılar, `AppError` ile kullanıcı iletisi).
- Stdio MCP davranışı ve mevcut 15 araç değişmez; mevcut testlerin hepsi her görev sonunda geçmeli.
- Belirteç, OpenRouter anahtarı ve parola hiçbir günlüğe, hata iletisine, yanıta ya da diske (ayar dosyasındaki OpenRouter anahtarı hariç) yazılmaz. Ayar dosyası `0600`.
- Yazma güvenceleri (`yazmaKlasorleri`, `YazmaRpc` izin listesi, `Yazici` denetimleri) delinmez; yeni kod bunları atlamaz.
- Proje git deposu değil: "commit" adımı yoktur; her görevin sonu "paket testi yeşil" kontrol noktasıdır.
- Sabitler: adım sınırı varsayılan 25, geçmiş sınırı 40 mesaj, oturum zaman aşımı 120 dk, HTTP portu varsayılan 8787, ayar dosyası `<veri dizini>/ayarlar.json`, model adı varsayılan boş (admin girer).

## Review Focus

1. Model araca geçersiz/eksik argüman ya da bozuk JSON gönderir → hata, modele `tool_result(is_error)` olarak döner; süreç çökmez, tur devam eder.
2. İki oturum (farklı kiracı/kullanıcı) aynı anda araç çağırır → çalışma dizini, belirteç ve ortam listesi birbirine karışmaz.
3. `dosya_*` araçlarına `../`, mutlak dış yol, çalışma dizini içinden dışarı sembolik bağ verilir → reddedilir.
4. İstemci akış ortasında bağlantıyı keser → model çağrısı iptal edilir, işlenmeyen reddedilmiş söz (unhandled rejection) olmaz, oturum bir sonraki istekte kullanılabilir kalır.
5. OpenRouter 401/402/429/5xx ya da boş yanıt döner → kullanıcıya anlaşılır Türkçe ileti; anahtar iletiye girmez.
6. Geçersiz/süresi dolmuş CodEase belirteci → 401, hiçbir araç çalışmaz; izinli olmayan kiracı kökü → 403.

---

## Dosya yapısı

| Dosya | Sorumluluk |
|---|---|
| `src/baglam.ts` (yeni) | `Baglam` tipi, `baglamIcinde`, `baglamAl` (AsyncLocalStorage) |
| `src/ayar.ts` (değişir) | `kokDizin/ortamlariOku/tokenOku` bağlamı dikkate alır; `adresDuzelt` export edilir |
| `src/arac-kayit.ts` (yeni) | `AracToplayici`: araçları toplar, JSON şemasına çevirir, çağırır |
| `src/araclar.ts` (değişir) | `sunucuKur(bagimlilik, hedef?)` |
| `src/ajan/dosya-araclari.ts` (yeni) | `dosya_oku/ara/duzenle/yaz`, çalışma dizinine kilitli |
| `src/ajan/llm/tipler.ts`, `openrouter.ts` (yeni) | Kendi model arayüzü ve OpenRouter adaptörü |
| `src/ajan/dongu.ts` (yeni) | Model–araç döngüsü, geçmiş kırpma |
| `src/ajan/ayarlar.ts` (yeni) | JSON ayar deposu, doğrulama, maskeleme |
| `src/ajan/kimlik.ts` (yeni) | CodEase belirteç doğrulama, imzalı admin çerezi, giriş sınırlayıcı |
| `src/ajan/oturum.ts` (yeni) | Oturum deposu, çalışma dizini yaşam döngüsü |
| `src/ajan/sistem-istemi.ts` + `ajan/giris.md` (yeni) | Sistem istemi yükleme |
| `src/ajan/http.ts` (yeni) | `node:http` sunucusu: sohbet, config, admin API, statik |
| `src/ajan/baslat.ts` (yeni) | Açılış (`npm run ajan`) |
| `public/widget.js`, `public/admin/index.html`, `public/admin/admin.js` (yeni) | Arayüzler |

Test dosyaları düz `test/` altında, `test/ajan-*.test.ts` ve `test/baglam.test.ts`, `test/arac-kayit.test.ts`.

---

### Task 1: Oturum bağlamı (AsyncLocalStorage)

**Files:**
- Create: `src/baglam.ts`
- Modify: `src/ayar.ts` (`kokDizin`, `ortamlariOku`, `tokenOku`; `adresDuzelt` export)
- Test: `test/baglam.test.ts`

**Interfaces:**
- Produces:
  - `interface Baglam { kok: string; ortamlar: Ortam[]; token(ortamAdi: string): string | null; kullanici?: string }`
  - `baglamIcinde<T>(baglam: Baglam, govde: () => T): T`
  - `baglamAl(): Baglam | undefined`
  - `ayar.ts`: `export function adresDuzelt(ad: string, ham: unknown): string` (mevcut, yalnızca export).

- [ ] **Step 1: Failing testler** (`test/baglam.test.ts`):
  - `baglamsiz kokDizin CODEASE_MCP_HOME'u verir` (mevcut davranış).
  - `bağlam içinde kokDizin bağlamın kökünü, ortamlariOku bağlamın ortamlarını, tokenOku bağlamın belirtecini verir`.
  - `bağlam dışına çıkınca eski davranış döner`.
  - `iki eşzamanlı bağlam birbirine karışmaz`: iki `baglamIcinde` içinde `await new Promise(r => setTimeout(r, 5))` sonrası `kokDizin()` her biri kendi kökünü döner (`Promise.all`).
- [ ] **Step 2:** `node --import tsx --test test/baglam.test.ts` → FAIL (modül yok).
- [ ] **Step 3:** `src/baglam.ts` yaz (`AsyncLocalStorage<Baglam>`); `ayar.ts`'de üç fonksiyonun başına `baglamAl()` kontrolü ekle (`tokenOku` bağlamda `baglam.token(ortam)`; `ortamlariOku` bağlamda `baglam.ortamlar`). `tokenYaz/tokenSil` değişmez. Döngüsel import olmasın diye `Ortam` tipi `ayar.ts`'de kalır, `baglam.ts` yalnızca `import type`.
- [ ] **Step 4:** test geçer; `npm test` yeşil (mevcut testler dokunulmadan).

---

### Task 2: Araç toplayıcı (MCP'siz çağrılabilir araçlar)

**Files:**
- Create: `src/arac-kayit.ts`
- Modify: `src/araclar.ts` — `sunucuKur(bagimlilik: Bagimlilik = {}, hedef: McpServer | AracToplayici = new McpServer({ name: 'codease', version: '0.2.0' })): McpServer | AracToplayici`; gövdedeki `sunucu.registerTool(...)` çağrıları `hedef` üzerinden yapılır, davranış aynı.
- Test: `test/arac-kayit.test.ts`

**Interfaces:**
- Produces:
  - `interface AracTanimi { ad: string; aciklama: string; sema: Record<string, unknown>; salt_okunur: boolean }` (`sema` = JSON Schema nesnesi, `type:'object'`)
  - `class AracToplayici { registerTool(ad: string, tanim: { description: string; inputSchema?: Record<string, ZodType>; annotations?: { readOnlyHint?: boolean } }, govde: (girdi: any) => Promise<{ content: Array<{type:'text'; text:string}>; isError?: boolean }>): void; tanimlar(): AracTanimi[]; cagir(ad: string, girdi: unknown): Promise<{ metin: string; hata: boolean }> }`
  - `cagir`: bilinmeyen ad → `{hata:true, metin:'Bilinmeyen araç: <ad>'}`; `z.object(inputSchema).safeParse` başarısızsa → `{hata:true, metin:'Geçersiz girdi: <alan>: <ileti>…'}`; gövde hatası zaten `arac()` sarmalayıcısıyla `isError` döner.
  - `sunucuKur` AracToplayici verilince onu döner (test için).

- [ ] **Step 1: Failing testler:** `sunucuKur({platformAc: sahte, yaziciAc: sahte}, new AracToplayici())` ile (mevcut `test/araclar.test.ts`'teki sahte platform kurulumunu `test/destek.ts`'ten/aynı dosyadan yeniden kullan):
  - `tanimlar() 15 aracın tamamını döner` (adlar README araç tablosuyla birebir).
  - `surec_listele şeması ortam'ı zorunlu, klasor ve ara'yı isteğe bağlı gösterir` (`sema.required` = `['ortam']`).
  - `cagir('surec_listele', {ortam:'x'}) sahte platformdan gelen metni döner`.
  - `eksik girdi hata:true ve alan adını içerir`; `bilinmeyen araç hata:true`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** `AracToplayici` yaz (şema için `z.toJSONSchema(z.object(inputSchema))`, `$schema` anahtarı çıkarılır); `sunucuKur`'u `hedef` parametresiyle değiştir (dönüş tipi birleşim; `src/sunucu.ts` `McpServer` olarak cast eder).
- [ ] **Step 4:** yeni testler + `npm test` + `npm run typecheck` yeşil.

---

### Task 3: Dosya araçları (çalışma dizinine kilitli)

**Files:**
- Create: `src/ajan/dosya-araclari.ts`
- Test: `test/ajan-dosya-araclari.test.ts`

**Interfaces:**
- Consumes: `AracToplayici` (Task 2), `kokDizin()` (Task 1; araçlar çağrı anında `join(kokDizin(), 'calisma')`'yı kök alır).
- Produces:
  - `dosyaAraclariKaydet(hedef: AracToplayici): void` — şu araçları ekler:
    - `dosya_oku { yol: string, baslangic?: number (1'den, varsayılan 1), bitis?: number }` → satır numaralı metin (`"  12│ …"`); tek çağrıda en çok 400 satır, kesilirse "devamı için baslangic=N" notu.
    - `dosya_ara { yol: string, desen: string, regex?: boolean }` → `satır: metin` eşleşmeleri, en çok 100; boşsa "Eşleşme yok."
    - `dosya_duzenle { yol: string, eski: string, yeni: string }` → `eski` dosyada **tam bir kez** geçmiyorsa reddeder (0: "bulunamadı", >1: "N kez geçiyor; daha çok bağlam ekleyin"); başarıda "Değiştirildi (satır N)".
    - `dosya_yaz { yol: string, icerik: string }` → yeni dosya ya da tam üzerine yazma; üst dizinler gerekirse oluşturulur.
  - `yolCoz(kok: string, yol: string): string` — tam yolu döner ya da `AppError` fırlatır: göreli yol `kok`'a göre çözülür; sonuç (var olan en yakın ata `realpath`'i dahil) `kok` içinde değilse "Yol çalışma klasörü dışında" hatası. Boyut sınırı 20 MB (okuma ve yazma).
  - İsteğe `.kunye.json` dosyalarına `dosya_duzenle/dosya_yaz` ile yazmak reddedilir (künye araç tarafından yönetilir).

- [ ] **Step 1: Failing testler** (geçici dizinde `baglamIcinde({kok: tmp, …})`): `dosya_oku satır aralığı ve numaraları`, `400 satır sınırı ve devam notu`, `dosya_ara düz metin ve regex`, `dosya_duzenle tek eşleşmede değiştirir / 0 ve 2 eşleşmede reddeder ve dosyayı değiştirmez`, `dosya_yaz yeni alt dizinde dosya açar`, **Review Focus 3:** `../kaçış`, `/etc/passwd`, `calisma içinden dışarı işaret eden symlink` → hata ve dışarıda hiçbir şey okunmaz/yazılmaz, `.kunye.json'a yazma reddedilir`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Uygula. `dosya_duzenle` yalnızca UTF-8 metin, satır sonlarını (CRLF/LF) olduğu gibi korur.
- [ ] **Step 4:** testler + `npm test` yeşil.

---

### Task 4: OpenRouter adaptörü

**Files:**
- Create: `src/ajan/llm/tipler.ts`, `src/ajan/llm/openrouter.ts`
- Test: `test/ajan-openrouter.test.ts`

**Interfaces:**
- Consumes: `AracTanimi` (Task 2).
- Produces (`tipler.ts`):
  - `type Mesaj = { rol: 'kullanici'; metin: string } | { rol: 'asistan'; metin: string; aracCagrilari: AracCagrisi[] } | { rol: 'arac'; cagriId: string; metin: string; hata: boolean }`
  - `interface AracCagrisi { id: string; ad: string; girdi: Record<string, unknown>; girdiHatasi?: string }`
  - `interface LlmIstegi { sistem: string; mesajlar: Mesaj[]; araclar: AracTanimi[]; maxToken?: number }`
  - `interface LlmYaniti { metin: string; aracCagrilari: AracCagrisi[]; bitis: 'bitti' | 'arac' | 'uzun' | 'diger'; kullanim?: { girdi: number; cikti: number } }`
  - `interface LlmIstemci { sohbet(istek: LlmIstegi, secenek?: { imza?: AbortSignal; parca?: (metin: string) => void }): Promise<LlmYaniti> }`
- Produces (`openrouter.ts`): `class OpenRouterIstemci implements LlmIstemci { constructor(o: { anahtar: string; model: string; taban?: string /* varsayılan https://openrouter.ai/api/v1 */; fetchImpl?: typeof fetch }) }`

- [ ] **Step 1: Failing testler** (sahte `fetch`, `ReadableStream` ile SSE `data: {...}\n\n` parçaları; parçalar bilerek satır ortasından bölünür):
  - `metin akışı parça parça iletilir ve birleşik metin döner` (`parca` çağrıları sırayla).
  - `araç çağrısı argümanları parçalara bölünmüş gelse de birleştirilip JSON'a çevrilir` (`bitis:'arac'`).
  - `istek gövdesi: model, stream:true, messages (system + kullanıcı/asistan tool_calls/tool rolleri), tools (type:'function')` ve `Authorization: Bearer <anahtar>` başlığı.
  - **Review Focus 1:** `bozuk argüman JSON'u → girdi {} ve girdiHatasi dolu` (fırlatmaz).
  - **Review Focus 5:** `401 → "OpenRouter anahtarı geçersiz…"`, `402 → "kredi yetersiz"`, `429 → "istek sınırı"`, `5xx → "geçici hata"`, yanıt gövdesindeki `error.message` eklenir ama **anahtar hiçbir iletide yok**; `boş yanıt (metin ve araç yok) → AppError("Model boş yanıt döndü")`.
  - `imza iptal edilince fetch iptal edilir ve AbortError'ı çağırana yükseltir`.
  - OpenRouter'ın akış içindeki `: OPENROUTER PROCESSING` yorum satırları ve `[DONE]` yok sayılır/işlenir.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Uygula (`finish_reason`: `tool_calls`→`arac`, `stop`→`bitti`, `length`→`uzun`, diğer→`diger`; kullanım `usage` ile istenir: `stream_options:{include_usage:true}`). Araç `sema`'sı `function.parameters` olur.
- [ ] **Step 4:** testler + `npm test` yeşil.

---

### Task 5: Ajan döngüsü

**Files:**
- Create: `src/ajan/dongu.ts`
- Test: `test/ajan-dongu.test.ts`

**Interfaces:**
- Consumes: `LlmIstemci`, `Mesaj` (Task 4); `AracToplayici` (Task 2); `Baglam`, `baglamIcinde` (Task 1).
- Produces:
  - `type AjanOlayi = { tur: 'durum'; metin: string } | { tur: 'parca'; metin: string } | { tur: 'bitti'; metin: string }`
  - `interface TurGirdisi { llm: LlmIstemci; sistem: string; gecmis: Mesaj[]; metin: string; araclar: AracToplayici; baglam: Baglam; adimSiniri: number; gecmisSiniri: number; imza?: AbortSignal; olay: (o: AjanOlayi) => void }`
  - `ajanTuru(g: TurGirdisi): Promise<Mesaj[]>` — yeni tam geçmişi döner (çağıran saklar).
  - `gecmisiKirp(mesajlar: Mesaj[], sinir: number): Mesaj[]` — son `sinir` mesajı tutar; baştaki `arac` mesajı ya da yanıtı kırpılmış `aracCagrilari` olan `asistan` mesajı kalmayacak şekilde ileri kaydırır (çağrı/sonuç çifti bölünmez); ilk mesaj her zaman `kullanici`.

- [ ] **Step 1: Failing testler** (betikli sahte `LlmIstemci`):
  - `araçsız yanıt tek turda biter, 'parca' ve 'bitti' olayları gelir`.
  - `araç çağrısı → araç çalışır → sonuç modele döner → son metin` (araç `baglamIcinde` ile çalışır: araç gövdesi `kokDizin()`'in bağlam kökünü döndüğünü gösterir).
  - **Review Focus 1:** `girdiHatasi olan çağrı araç çalıştırılmadan hata sonucu olarak döner`; `bilinmeyen araç adı hata sonucu olarak döner`; tur sürer.
  - **Review Focus 2:** iki `ajanTuru` eşzamanlı, farklı bağlam kökleri; her araç kendi kökünü görür.
  - `adım sınırı: model hep araç isterse N adımdan sonra durur ve 'Adım sınırına ulaşıldı' içeren 'bitti' olayı gelir`.
  - **Review Focus 4:** `imza iptal → çalışan araç biter, sonrası çalışmaz, AbortError fırlatılır ve geçmiş bozulmaz` (fırlatan yerine çağıran eski geçmişi korur).
  - `gecmisiKirp çift bölmez` (araç sonucu ile başlamaz, kullanıcıyla başlar).
  - `'durum' olayı her araç çağrısından önce araç adını taşır`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Uygula. Araç sonucu metni modele 20 000 karakterle sınırlanır (fazlası "… kesildi" notuyla).
- [ ] **Step 4:** testler + `npm test` yeşil.

---

### Task 6: Ayar deposu

**Files:**
- Create: `src/ajan/ayarlar.ts`
- Test: `test/ajan-ayarlar.test.ts`

**Interfaces:**
- Consumes: `adresDuzelt` (Task 1).
- Produces:
  - `interface Kiraci { adres: string; yazmaKlasorleri: string[] }` (adres `adresDuzelt` ile normalize, sonunda `/`)
  - `interface AjanAyarlari { openrouterAnahtar: string; model: string; kiracilar: Kiraci[]; izinliOriginler: string[]; adimSiniri: number; gecmisSiniri: number; oturumDakika: number; calismaKok: string; platformBilgisiYolu: string }`
  - `class AyarDeposu { constructor(dosya: string, tohum?: { kiracilar?: string[] }); oku(): AjanAyarlari; yaz(kismi: Partial<AjanAyarlari>): AjanAyarlari; maskeli(): Omit<AjanAyarlari,'openrouterAnahtar'> & { openrouterAnahtar: string /* "••••abcd" ya da "" */ } }`
  - `kiracidanOrtam(k: Kiraci): Ortam` → `{ ad: new URL(k.adres).host, adres, yazmaKlasorleri }`
  - Varsayılanlar Global Constraints'teki gibi; `calismaKok` varsayılanı `<veri dizini>/oturumlar`, `platformBilgisiYolu` varsayılanı `../codease-platform/SKILL.md` (proje köküne göre).
  - Doğrulama: adres https (ya da yerel http), `adimSiniri` 1–100, `gecmisSiniri` 4–200, `oturumDakika` 5–1440, origin'ler `new URL().origin` biçimine normalize; geçersizde `AppError` (400).

- [ ] **Step 1: Failing testler:** `dosya yoksa varsayılanlar`, `tohum kiracıları yalnızca dosya yokken/kiracı listesi boşken yazılır`, `yaz atomik (geçici dosya + rename) ve 0600`, `maskeli anahtarı gizler (yalnızca son 4 hane)`, `yaz: anahtar alanı "" ya da maskeli değerse mevcut anahtar korunur`, `geçersiz adres/sınır reddedilir ve dosya değişmez`, `bozuk JSON dosyası → AppError (varsayılanlara sessizce düşmez)`.
- [ ] **Step 2:** FAIL. **Step 3:** Uygula. **Step 4:** testler + `npm test` yeşil.

---

### Task 7: Kimlik doğrulama ve admin çerezi

**Files:**
- Create: `src/ajan/kimlik.ts`
- Test: `test/ajan-kimlik.test.ts`

**Interfaces:**
- Consumes: `RpcClient` (`src/codease/rpc.ts`), `loginWithPassword` (`src/codease/auth.ts`), `Ortam`.
- Produces:
  - `kullaniciDogrula(ortam: Ortam, token: string, fetchImpl?: typeof fetch): Promise<{ ad: string; admin: boolean }>` — `Domain/getInfo` çağırır; `anon === true` ya da 401 → `AppError('CodEase oturumu geçersiz.', 401)`; `ad` = `info.user` içindeki görünen ad/kullanıcı adı (asistanın `Identity` tipi referans: `codease-asistan/src/codease/types.ts`).
  - `adminGiris(ortam: Ortam, eposta: string, parola: string, fetchImpl?): Promise<{ ad: string }>` — `loginWithPassword` + `kullaniciDogrula`; `admin !== true` → 403 `'Bu kullanıcı CodEase yöneticisi değil.'`. Parola/belirteç hiçbir yere kaydedilmez, belirteç atılır.
  - `class AdminOturumlari { constructor(anahtar: Buffer, o?: { sureMs?: number; simdi?: () => number }); ver(k: { kiraci: string; ad: string }): string; dogrula(cerez: string | null): { kiraci: string; ad: string } | null }` — `base64url(json).base64url(HMAC-SHA256)`, süreli (varsayılan 8 saat), `timingSafeEqual`.
  - `class GirisSinirlayici { constructor(o?: { en?: number /*5*/; pencereMs?: number /*15 dk*/; simdi?: () => number }); engelli(anahtar: string): boolean; basarisiz(anahtar: string): void; sifirla(anahtar: string): void; kalanSn(anahtar: string): number }`
  - `adminAnahtariYukle(dosya: string): Buffer` — yoksa 32 rastgele bayt üretip `0600` ile yazar.

- [ ] **Step 1: Failing testler** (sahte fetch/RPC; `test/destek.ts` yardımcıları): `getInfo admin:true → {admin:true}`, `anon:true ve 401 → AppError 401`, `adminGiris admin:false → 403`, `çerez ver/dogrula gidiş-dönüş`, `kurcalanmış ya da süresi dolmuş çerez null`, `sınırlayıcı 5 başarısızdan sonra engeller, süre dolunca açar, sıfırla temizler`, `adminAnahtariYukle ikinci çağrıda aynı anahtarı döner`.
- [ ] **Step 2:** FAIL. **Step 3:** Uygula. **Step 4:** testler + `npm test` yeşil.

---

### Task 8: Oturum deposu ve sistem istemi

**Files:**
- Create: `src/ajan/oturum.ts`, `src/ajan/sistem-istemi.ts`, `ajan/giris.md`
- Test: `test/ajan-oturum.test.ts`

**Interfaces:**
- Consumes: `Mesaj` (Task 4), `AjanAyarlari` (Task 6).
- Produces:
  - `interface Oturum { id: string; kiraci: string; kullanici: string; kok: string; gecmis: Mesaj[]; mesgul: boolean; sonKullanim: number }`
  - `class OturumDeposu { constructor(o: { kok: string; sureDakika: () => number; simdi?: () => number }); olustur(kiraci: string, kullanici: string): Oturum /* kok dizini 0700 açılır: <kok>/<uuid> */; al(id: string, kiraci: string, kullanici: string): Oturum /* yoksa ya da sahibi farklıysa AppError 404 */; temizle(): number /* süresi dolanları ve dizinlerini siler, silinen sayısı */; hepsiniSil(): void }`
  - `sistemIstemiYukle(platformBilgisiYolu: string): string` — `ajan/giris.md` + `\n\n---\n\n` + dosya içeriği; dosya yoksa yalnızca `giris.md` (uyarı iletisiyle `stderr`'e).
  - `ajan/giris.md` (Türkçe, ~40 satır): rolün (CodEase süreç geliştirme asistanı), araç kullanım sırası (`surec_listele → surum_listele → surec_cek → dosya_ara/dosya_oku/dosya_duzenle → surec_gonder → surec_kaydet`), "kopyada çalış" kuralı, yazma kapısı reddederse tekrar denememe ve kullanıcıya bildirme, gerçek anahtar/parola yazdırmama, kısa Türkçe yanıt.

- [ ] **Step 1: Failing testler:** `oluşturulan oturumun dizini var ve 0700`, `al: yanlış kullanıcı/kiracı 404`, `temizle: süresi dolanın dizinini siler, aktif (mesgul) oturuma dokunmaz`, `id tahmin edilemez biçimde (uuid)`, `sistemIstemiYukle iki parçayı birleştirir; dosya yoksa yalnızca giriş`.
- [ ] **Step 2:** FAIL. **Step 3:** Uygula. **Step 4:** testler + `npm test` yeşil.

---

### Task 9: HTTP sunucusu (sohbet, config, admin API, statik)

**Files:**
- Create: `src/ajan/http.ts`
- Test: `test/ajan-http.test.ts`

**Interfaces:**
- Consumes: Task 2–8'in hepsi; `sunucuKur` + `AracToplayici`; `OpenRouterIstemci`.
- Produces:
  - `interface HttpBagimliliklari { ayarlar: AyarDeposu; oturumlar: OturumDeposu; adminOturumlari: AdminOturumlari; sinirlayici: GirisSinirlayici; llmKur?: (a: AjanAyarlari) => LlmIstemci; fetchImpl?: typeof fetch; publicDizin: string; sistemIstemi: () => string; platformAc?: Bagimlilik['platformAc']; yaziciAc?: Bagimlilik['yaziciAc'] }` (son ikisi testler için sahte)
  - `httpSunucuKur(b: HttpBagimliliklari): import('node:http').Server`
  - Uçlar:
    - `GET /api/config` → `{ hazir: boolean, model: string | null }` (anahtar/model eksikse `hazir:false`).
    - `POST /api/chat` — başlıklar `Authorization: Bearer <belirteç>`, `X-Codease-Kok: <CodEase kökü>`; gövde `{ text: string, oturumId?: string }`. Sıra: CORS → kiracı çözümü (kök, `kiracilar` listesinde değilse 403) → `kullaniciDogrula` (401) → model hazır değilse 503 → oturum (`oturumId` yoksa yeni) → `mesgul` ise 409 → SSE (`event: durum|parca|bitti|hata`, `data: {...}`; `bitti` verisi `{ metin, oturumId }`) → tur sonunda `oturum.gecmis` güncellenir. İstemci bağlantıyı keserse `AbortController.abort()`. Gövde sınırı 64 KB.
    - `POST /admin/api/login`, `POST /admin/api/logout`, `GET /admin/api/me`, `GET /admin/api/ayarlar` (maskeli), `PUT /admin/api/ayarlar` — çerez `ca_mcp_admin; HttpOnly; SameSite=Strict; Path=/admin` (`https` ise `Secure`); girişte `GirisSinirlayici` (429 + `Retry-After`); admin olmayan 403; kiracı listede yoksa 403; ayar güncellemesinde oturumdaki kiracı listeden çıkarılmışsa 401.
    - Statik: `GET /widget.js` ve `/admin/` (`public/` altından; yol kaçışı engellenir).
  - CORS: `Origin` başlığı `izinliOriginler`'de ise `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, `Allow-Headers: authorization, content-type, x-codease-kok`, `OPTIONS` → 204; listede değilse CORS başlığı eklenmez (tarayıcı engeller). Admin API'leri CORS almaz.
  - Her araç çağrısı bağlamı: `{ kok: oturum.kok, ortamlar: [kiracidanOrtam(kiraci)], token: () => token, kullanici }`; araçlar `sunucuKur(...)` ile **oturum başına bir kez** yeni `AracToplayici`'ya kaydedilir (`dosyaAraclariKaydet` dahil) ve oturumla birlikte saklanır (bağlantı önbelleği oturum boyunca korunur).
  - `gunlugeYaz` kullanıcı adını da yazsın diye mevcut yazıcı günlük kaydına `kullanici` alanı bağlamdan eklenir (`src/gunluk.ts`'te `baglamAl()?.kullanici` ile).

- [ ] **Step 1: Failing testler** (gerçek `http.Server` ephemeral portta, sahte `llmKur` ve sahte fetch; tüm sohbet testleri `kullaniciDogrula` için sahte `Domain/getInfo` kullanır):
  - `config: anahtar yokken hazir:false`.
  - **Review Focus 6:** `Bearer yok → 401`, `getInfo 401 → 401 ve llm çağrılmaz`, `izinli olmayan X-Codease-Kok → 403`.
  - `sohbet SSE: durum → parca → bitti sırası; bitti oturumId taşır; ikinci istekte aynı oturumId geçmişi sürdürür`.
  - `başka kullanıcının oturumId'si → 404`, `eşzamanlı ikinci istek aynı oturuma → 409`.
  - **Review Focus 2:** `iki farklı kullanıcı aynı anda sohbet eder; araç çağrıları kendi çalışma dizinini ve belirtecini görür` (sahte araç yerine gerçek `dosya_yaz` ile dizin içeriği doğrulanır).
  - **Review Focus 4:** `istemci akışı keserse llm imzası iptal edilir, oturum mesgul=false olur ve sonraki istek 200 döner`.
  - **Review Focus 5:** `llm AppError fırlatırsa SSE 'hata' olayı Türkçe iletiyle gelir, belirteç/anahtar yanıtta yok`.
  - CORS: `izinli origin başlık alır, izinsiz almaz, OPTIONS 204`.
  - Admin: `login başarılı (sahte admin) çerez verir`, `admin değil 403`, `6. hatalı denemede 429`, `ayarlar GET maskeli`, `ayarlar PUT geçerli → kaydeder, geçersiz → 400`, `çerezsiz /admin/api/ayarlar 401`.
  - Statik: `/widget.js 200`, `/../ayar yolu 404`.
- [ ] **Step 2:** FAIL. **Step 3:** Uygula (ham `node:http`, küçük yönlendirici; hata → `{message}` JSON ya da SSE `hata`; işlenmeyen hata 500 `Beklenmeyen hata`). **Step 4:** testler + `npm test` + `npm run typecheck` yeşil.

---

### Task 10: Açılış, arayüzler, belgeler

**Files:**
- Create: `src/ajan/baslat.ts`, `public/widget.js`, `public/admin/index.html`, `public/admin/admin.js`
- Modify: `package.json` (`"ajan": "tsx src/ajan/baslat.ts"`), `README.md` ("Web asistanı" bölümü), `docs/CODEASE_MCP_TASARIM.md` (durum satırı)
- Test: `test/ajan-baslat.test.ts` (açılış birimi)

**Interfaces:**
- Produces:
  - `baslat.ts`: ortam değişkenleri yalnızca `PORT` (8787), `CODEASE_MCP_VERI` (veri dizini; varsayılan `kokDizin()`), `CODEASE_MCP_KIRACILAR` (virgüllü adresler; **yalnızca ayar dosyasında kiracı yokken tohum**). Ayar deposu, oturum deposu, admin anahtarı, 60 sn aralıklı `oturumlar.temizle()`, `SIGINT/SIGTERM`'de `server.close()` + `oturumlar.hepsiniSil()`.
  - `export function acilis(env: NodeJS.ProcessEnv): { port: number; veriDizini: string; tohumKiracilar: string[] }` (test edilebilir ayrıştırma).
  - `public/widget.js`: tek dosya, bağımlılıksız. `CodeaseShell.register({ id: 'mcp-surec', baslat(ctx), mount(kap, ctx), unmount() })` (sözleşme: `plans/2026-12-11-kabuk.md`; `kap` bir ShadowRoot'tur, modül adı kabuğun listesinden gelir); `baslat` içinde `ctx.goster(true)` çağırır (RPC kuralı gelene kadar herkese görünür); sunucu adresi betiğin kendi `src` origin'idir; `POST /api/chat` `Authorization: Bearer ${await ctx.getToken()}` + `X-Codease-Kok: ctx.codeaseKok`; yanıtı `fetch` akışıyla SSE olarak ayrıştırır; **tüm metin `textContent` ile basılır (`innerHTML` yok)**; `oturumId`'yi bellekte tutar; `window.CodeaseShell` yoksa konsola uyarı yazıp çıkar.
  - `public/admin/*`: giriş (e-posta, şifre, kiracı seçimi için adres) ve ayar formu (anahtar maskeli, boş bırakılırsa değişmez; model; kiracılar + yazma klasörleri; origin'ler; sınırlar).

- [ ] **Step 1: Failing test:** `acilis`: varsayılanlar, `PORT` geçersizse AppError, `CODEASE_MCP_KIRACILAR` ayrıştırma (boşluk/boş öğe temizliği).
- [ ] **Step 2:** FAIL. **Step 3:** `baslat.ts`, arayüz dosyaları, `package.json`, README (kurulum, `/admin`, kabuğa ekleme, "yazma klasörü"nün admin'den girildiği, stdio modunun değişmediği) ve tasarım belgesi durum satırı. **Step 4:** `npm test` + `npm run typecheck` yeşil.
- [ ] **Step 5: Elle doğrulama** (Playwright MCP varsa o, yoksa `agent-browser`): `npm run ajan` aç; `/admin/` giriş ekranı açılıyor mu, geçersiz girişte hata görünüyor mu; **gerçek kabuğu** (`codease-shell`, önce yapılır) deneme sayfasına MCP modülünü ekle (`widgetUrl` = MCP sunucusunun `/widget.js`'i) ve mesaj gönder → "model ayarlı değil" iletisi görünür. Gerçek CodEase/OpenRouter ile uçtan uca deneme **kullanıcıyla birlikte** yapılır (bu planın kapsamı dışı: canlı anahtar gerekir).

---

## Kendi kontrolüm

- **Spec kapsamı:** §5.3 çekirdek ayrımı → T1–T2; dosya araçları → T3; kendi adaptör (OpenRouter) → T4; döngü/sınırlar → T5; `/admin` ayarları → T6–T7, T9; oturum/çalışma dizini/temizlik → T8; HTTP yüzeyi, CORS, kimlik, 409/iptal → T9; widget + `ctx.goster(true)` → T10; yazma günlüğüne kullanıcı adı → T9; stdio korunur → Global Constraints + T2. Kapsam dışı (ayrı planlar): kabuk, asistan uyarlaması, asistanın OpenRouter'a geçişi.
- **Tip tutarlılığı:** `AracToplayici.cagir` → `{metin, hata}` (T2) T5'te aynı; `Baglam` (T1) T5/T9'da aynı; `Kiraci/kiracidanOrtam` (T6) T9'da kullanılır; `LlmIstemci.sohbet` (T4) T5'te aynı.
- **Bilinçli kararlar (kurucuya bırakılanlar spec'te):** `node:http` ve JSON ayar dosyası bu planın seçimi; varsayılan model adı boş bırakıldı çünkü OpenRouter'daki güncel model adı doğrulanmadı.

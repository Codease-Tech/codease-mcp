# Sohbet kabuğu + MCP süreç asistanı — Tasarım

> 2026-12-11 · Durum: **onay bekliyor, açık soru yok** (kurucu kontrolü yapıldı, §9) · Kapsam: 3 parça (kabuk, MCP asistanı, asistana küçük uyarlama)

## 1. Amaç ve neden

CodEase sayfasında tek bir sohbet penceresi olacak. İçine birden çok bağımsız sohbet modülü takılabilecek (bugün: **CodEase Asistan** ve **MCP süreç asistanı**; yarın başka MCP'ler, başka chatbotlar) ve kullanıcı aralarında geçiş yapabilecek.

MCP tarafı: `codease-mcp` bugün Claude Code'un çağırdığı bir araç sunucusu; sohbet arayüzü ve modeli yok. Hedef, ekibin CodEase içinden doğal dille **süreç geliştirme ve düzenleme** yapabildiği bir asistan olması. Araçlar (çekme, iskelet, sürüm açma, gönderme, denetleme, kaydetme, aktif yapma…) ve yazma kapısı hazır; eksik olan model döngüsü, dosya düzenleme araçları, web oturumu ve arayüz.

## 2. Hedefler, hedef olmayanlar, kaçınılacaklar

**Hedef**
- Kabuk küçük bir **ön yüz değiştirici**: modül listesini gösterir, seçileni açar, oturum bilgisini iletir. Başka bir şey yapmaz.
- Her modül ayrı proje, kendi arka ucu, kendi arayüzü. Kabuğa eklemek = yapılandırmaya bir adres yazmak.
- MCP asistanı kendi model adaptörlerine sahip; `codease-asistan` koduna bağımlı değil.
- MCP araçları Claude Code'dan (stdio) bugünkü gibi çalışmaya devam eder.

**Hedef değil**
- Kabukta `veri`'yi yorumlayan herhangi bir kural (kabuk opak taşır), iş mantığı, model çağrısı, ortak sohbet geçmişi, modüller arası mesajlaşma, ayar/yönetim ekranı, arka uç.
- Modül listesini yöneten RPC servisi (CodEase .NET tarafı; **sonra yazılacak**, ayrı iş).
- Modüller arası kod paylaşımı (asistan ile MCP birbirini import etmez).
- Müşteri paketleme/kurulum (installer'a eklemek sonraki iş).
- Yeni süreç aracı türleri (yapısal "adım ekle" araçları vb.).

**Kaçınılacak — bunlar olursa iş başarısızdır**
- Kabuğun arka uç, yönetim ekranı ya da depolama kazanıp şişmesi; üçüncü bir uygulamaya dönüşmesi.
- MCP asistanının mevcut yazma güvencelerini (§ README "Neyi yapmaz") delmesi: aktif sürüme yazma, şema değişikliği, maskeli anahtar, yazma klasörü dışı.
- Kullanıcının CodEase belirtecinin diske yazılması ya da başka modüle/origin'e sızması.
- Modelin dosya araçlarıyla çalışma klasörü dışına çıkması.

## 3. Mevcut durumdan bilinenler

- `codease-asistan` zaten CodEase sayfasına `embed.js` ile gömülüyor: kiracı = sayfa host'u, oturum = CodEase'in `rpc/Login/getAuthenticationToken` Bearer belirteci. Sohbet `POST /api/chat` (SSE: `status` / `delta` / `done` / `error`).
- `codease-mcp` bugün: Node 22 + TypeScript, `@modelcontextprotocol/sdk`, giriş `npm run giris` ile terminalden, belirteç `~/.codease-mcp/tokenlar.json`, ortamlar `~/.codease-mcp/ortamlar.json`, çekilen dosyalar yerel çalışma klasöründe. Düzenlemeyi Claude Code kendi dosya araçlarıyla yapıyor.
- `codease-asistan/src/llm/` içinde Anthropic ve Gemini adaptörleri var; MCP bunları **kullanmayacak** (karar: kendi adaptörleri).

## 4. Yaklaşımlar

| | Ne | Karar |
|---|---|---|
| **A — Her modül kendi sohbet arka ucunu getirir** | MCP projesine model döngüsü + dosya araçları + `/api/chat` eklenir; kabuk yalnızca arayüz değiştirici. | **Seçildi (kullanıcı, 2026-12-11).** Modüller aynı biçimde takılır (widget betiği); Claude Code kullanımı bozulmaz. |
| B — Döngü kabukta, MCP salt araç sunucusu | Kabuk MCP istemcisi olur. | Kabuğu şişirir, "küçük kabuk" hedefine ters. Seçilmedi. |
| C — MCP'yi asistana katlamak | Tek proje. | Ayrı proje isteğine ters. Seçilmedi. |

## 5. Tasarım

### 5.1 Modül sözleşmesi (widget betiği)
Bir modül, kabuğa **bir widget JS adresi** verir. Betik yüklenince kendini kaydeder:

```js
CodeaseShell.register({
  id: 'mcp-surec',
  baslat(ctx) { /* isteğe bağlı: açılışta görünürlüğe karar ver → ctx.goster(bool) */ },
  mount(kap, ctx) { /* ilk gösterimde bir kez; kap: modüle ait ShadowRoot */ },
  unmount() {}
});
// ctx = { kiraci, codeaseKok, kultur, getToken(), veri, goster(bool), ac(url, workItemId?), kapat() }
```

- `ctx.veri`: kabuğun RPC'den aldığı **opak** veri (ör. `{ isAdmin: true, … }`). Kabuk içeriğini yorumlamaz, olduğu gibi her modüle verir.
- `ctx.goster(true|false)`: **modül kendi görünürlüğüne kendi karar verir** ve kabuğa bildirir ("beni göster / gösterme"). Karar `ctx.veri`'ye bakılarak ya da modülün kendi arka ucuna sorularak verilebilir; geç (asenkron) çağrılabilir, tekrar çağrılabilir. `baslat` tanımlayan modül, `goster(true)` diyene kadar **gizli** kalır; `baslat` tanımlamayan modül görünür sayılır. Widget betikleri açılışta yüklenir ve `baslat` hemen çağrılır; `mount` yalnızca ilk gösterimde çalışır.
- Görünürlük yalnızca arayüz kolaylığıdır, **güvenlik değildir**: modülün arka ucu yetkiyi kendisi doğrular (§5.3).

Modül kendi arka ucuyla kendi konuşur; kabuk onu bilmez. Modül, widget'ı kabuksuz de çalıştırmak isterse kendi sorumluluğundadır (zorunlu değil).

### 5.2 Kabuk (`codease-shell`, yeni proje)
- **Tek, bağımlılıksız, statik betik** (`shell.js`). Arka ucu, yönetim ekranı, kendi depolaması yoktur. CodEase sayfasına eklenen **tek yapı** budur.
- **Köşe düğmesi → tam ekran panel** (Shadow DOM) ve üstte modül sekmeleri; asistanın `embed.js` davranışı aynen taşınır: Esc/kapat, açık/kapalı durumunu hatırlama, `CodeaseShell.open/close/toggle`. Her modül kendi Shadow DOM kabında; geçişte gizlenir, kapatılmaz (sohbet durumu korunur). Modülün betiği ilk açılışta tembel yüklenir.
- **Belirteç:** kabuk CodEase oturumundan bir kez alır (`rpc/Login/getAuthenticationToken`), modüllere `ctx.getToken()` ile verir; saklamaz.
- **Veri aktarımı:** RPC yanıtı `{ moduller: [{ id, ad, widgetUrl }], veri: { … } }` biçimindedir (tek çağrı; biçim RPC yazılırken kesinleşir). Kabuk `veri`'yi her modülün `ctx.veri`'sine verir. Görünür modül yoksa köşe düğmesi de gösterilmez; yalnızca bir modül görünürse sekme çubuğu çıkmaz.
- **Modül listesi (kabuğun tek ayarı):** `[{ id, ad, widgetUrl }]`. Kaynağı, CodEase'in **RPC servisidir** (aynı origin, oturum çerezi); ekleme/kaydetme/yetki o servisin işidir, kabukta yoktur. **Servis sonra yazılacak**; o zamana kadar kaynak, betik etiketindeki `data-moduller` ve `data-veri` (JSON). Kaynak tek bir fonksiyonda değişir, geri kalan aynı kalır.
- Yüklenemeyen modül sekmede "ulaşılamıyor" görünür, diğerlerini etkilemez.
- Güven: widget betikleri sayfanın içinde çalışır; listeye yalnızca güvenilir adresler eklenmeli (RPC servisinin yönetim tarafı admin yetkisi ister).

### 5.3 MCP asistanı (`codease-mcp` içinde)
- **Paylaşılan çekirdek:** mevcut araç mantığı (`araclar.ts`, `codease/*`) transport'tan bağımsız kalır; stdio MCP sunucusu ve yeni HTTP ajanı aynı çekirdeği çağırır.
- **`src/ajan/`:** model döngüsü (araç çağırma, adım sınırı, iptal), akış, oturum/konuşma deposu (bellekte; kalıcılık sonraki iş).
- **`src/ajan/llm/`:** MCP'nin **kendi** model adaptörleri, kendi küçük arayüzü (`Mesaj`, `AracCagrisi`, akış olayları). Asistanın `llm/` koduna dokunmaz/import etmez. **Sağlayıcı OpenRouter** (karar: 2026-12-11): tek adaptör, OpenRouter'ın OpenAI uyumlu sohbet uç noktası (akış + araç çağırma). Claude ve Gemini aynı adaptörle, yalnızca model adı farkıyla kullanılır (`anthropic/…`, `google/…`); model adı ve OpenRouter anahtarı `/admin` ayarıdır. Arayüz küçük tutulur ki ileride doğrudan sağlayıcı adaptörü eklemek mümkün olsun, ama v1'de yazılmaz.
- **Dosya araçları (yeni):** `dosya_oku` (satır aralığı), `dosya_ara` (metin/regex, satır no), `dosya_duzenle` (tam eşleşen tek metni değiştir; birden çok eşleşmede reddet), `dosya_yaz` (yalnız oturum çalışma klasöründe). Hepsi oturumun çalışma klasörüne kilitli; `..`, mutlak yol, sembolik bağ reddedilir. Claude Code stdio modunda bu araçlar sunulmaz (istemci kendi araçlarını kullanır).
- **HTTP yüzeyi:** `GET /widget.js` (kabuğa kaydolan sohbet arayüzü), `GET /api/config`, `POST /api/chat` (asistanla aynı SSE olay adları: `status` / `delta` / `done` / `error`). CORS yalnızca izinli CodEase origin'lerine açık.
- **Ayarlar `/admin` ile (asistandaki gibi):** ortam değişkenleri yerine ayarlar kendi veritabanında tutulur ve MCP'nin kendi `/admin` sayfasından yönetilir: CodEase hesabıyla giriş (e-posta, şifre, kiracı), CodEase'in `admin:true` doğrulaması, izinli kiracı listesi dışına kapalı. Kapsam: OpenRouter anahtarı (maskeli gösterilir) ve model adı, izinli kiracılar, kiracı başına `yazmaKlasorleri`, ajan sınırları, izinli CORS origin'leri, çalışma klasörü kökü, oturum süresi. `.env`'de yalnızca açılış için gerekenler (port, veri dizini) kalır. Asistanın `src/admin`/`src/settings` koduna **bağımlılık yok**: aynı fikrin MCP'nin kendi yazılmış hali (referans: asistanın `docs/superpowers/specs/2026-12-04-admin-paneli-design.md`). Depolama biçimi (SQLite/JSON) kurucuya.
- **Görünürlük ve yetki:** `ctx.veri`'ye bakıp `ctx.goster()` çağıran kural modülün widget'ındadır; ama gerçek yetki kontrolü sunucudadır: `/api/chat` her istekte kullanıcının yetkisini CodEase'ten doğrular, widget'ı gizlemek yeterli sayılmaz. Hangi veri alanının neyi belirlediği §7'de.
- **Kimlik:** `Authorization: Bearer <CodEase belirteci>`; ortam = kiracı host'u, yalnızca sunucu yapılandırmasındaki izinli kiracılar. Belirteç yalnız istek ömründe bellekte; diske yazılmaz. Terminal girişi (`npm run giris`) stdio modu için kalır.
- **Yazma kapısı:** kiracı başına `yazmaKlasorleri` sunucu yapılandırmasında; boş/yoksa yazma araçları reddeder (bugünkü davranış). Günlük (`gunluk.jsonl`) web oturumlarında kullanıcı adıyla da yazılır.
- **Sistem istemi:** `codease-platform/SKILL.md` bilgisinden beslenir (platform kuralları, XML lehçesi, "kopyada çalış" kuralı). Nasıl yükleneceği (dosyadan mı, derlenmiş mi) kurucuya bırakıldı.

### 5.4 Asistan uyarlaması (`codease-asistan`)
- `public/embed.js`'in kabuk işi olan kısımları **kabuğa taşınır ve asistandan kaldırılır**: köşe düğmesi, tam ekran panel, belirteç alma, açık/kapalı durumunu hatırlama, `window.CodeaseAsistan` ve `codease-asistan:open` olayı. Geriye `CodeaseShell.register(...)` ile kaydolan, `ctx.veri`'ye bakıp `ctx.goster(...)` ile görünürlüğüne karar veren ve `mount(kap, ctx)` içinde sohbeti kabın içine çizen ince bir widget betiği kalır (`index.html` çekme ve `app.js` mantığı asistanda kalır).
- `/admin` paneli ve ayarlar (`src/settings`, `src/admin`, `EMBED_ORIGINS` → CORS izinli origin'leri) **asistanda kalır**; ayarlar modüllerdedir.
- Taşıma sonrası kabuksuz `embed.js` kullanımı biter; mevcut sayfalardaki `<script src=".../embed.js">` etiketi kabuk etiketiyle değiştirilir (geçiş notu plana girer).

## 6. Parçalar ve sıra
> **Güncel sıra (2026-12-11, kullanıcı):** önce kabuk (+ asistanın widget'a indirgenmesi), sonra MCP asistanı. Planlar: `plans/2026-12-11-kabuk.md`, `plans/2026-12-11-mcp-surec-asistani.md`. Kabuk planı ayrıca: üst çubuk (tek **Kapat** düğmesi kabukta), `codease-shell:open` olayı.

1. **MCP asistanı** (en büyük parça): çekirdek ayrımı → model adaptörleri → dosya araçları → ajan döngüsü → HTTP + arayüz.
2. **Kabuk:** widget sözleşmesi + sekmeler + `embed.js`'ten taşınan düğme/panel/belirteç kodu.
3. **Asistan uyarlaması:** `embed.js` inceltme + widget kaydı.
Her parça kendi planı ve testiyle ilerler; 1 ve 2 bağımsız yürüyebilir, birlikte denemek için 3 gerekir (MCP modülü tek başına da kabukta denenebilir).

## 7. Açık sorular
Kullanıcıya açık soru kalmadı. Ertelenen: RPC yanıtının ayrıntıları (`veri` alanları, görünürlük kuralları); modül tarafı `ctx.veri`'yi opak okuyacak şekilde yazılır, kural RPC tasarlanınca eklenir. Başlangıç kuralı: widget'lar `ctx.goster(true)` der (herkese görünür) — yetki sunucuda zaten doğrulanır.

## 8. Kurucuya bırakılanlar
HTTP çatısı (`node:http` / Express), SSE biçiminin ayrıntısı, çalışma klasörünün oturum başına yaşam döngüsü ve temizliği, arayüzün görsel ayrıntıları (asistanın stiline yakın), test düzeni (mevcut `node --test`).

## 9. Kurucu kontrolünden çıkan kararlar (benim kararlarım — itiraz edilebilir)
- **Belirteç doğrulama:** `ctx.codeaseKok` ile gelen kök sunucu yapılandırmasındaki izinli kiracı listesinde olmalı; değilse reddedilir. Oturumun ilk isteğinde belirteç CodEase'e kimlik sorgusuyla (kullanıcı bilgisi çağrısı) doğrulanır; geçersizse 401. Kiracı, istemcinin söylediği değerden değil, bu listeden çözülür. Belirteç her istekte başlıkla gelir, CodEase çağrılarına istek başına iletilir, önbelleğe/diske alınmaz.
- **CORS:** yalnızca yapılandırmadaki izinli origin'lere (kabuğun gömüldüğü CodEase origin'leri) açılır (asistanın `EMBED_ORIGINS` modeliyle aynı). iframe kullanılmadığı için çerçeveleme başlığı gerekmez.
- **Çalışma klasörü:** oturum başına, tenant yazma klasöründen **ayrı** yerel bir dizin. Dosya araçları bu dizinin içinde serbesttir; platforma yazma kapısı bugünkü gibi yalnızca `surec_gonder`/`surec_kaydet`'te `yazmaKlasorleri` ile denetlenir. "Kopyada çalış" kuralı mevcut araçlarda (`surum_ac`) zaten zorunlu. Oturum bitince/zaman aşımında dizin silinir; silinmeden önce gönderilmemiş iş uyarısı verilir.
- **Dağıtım:** tek süreç, çok kiracı (izinli liste), bellekte oturum; yeniden başlatmada konuşmalar ve çalışma dizinleri kaybolur — v1 için kabul. Asistanın yanında, aynı proxy arkasında koşacağı varsayılır (ayrı alt alan adı).
- **Ajan sınırları (başlangıç değeri, ayardan değişir):** tur başına en çok 25 araç adımı; istemci bağlantıyı keserse model çağrısı iptal edilir ve çalışan araç tamamlanıp sonrası durdurulur; model geçmişi son N mesaja kırpılır (N kurucuya).

# CodEase MCP — Tasarım

> 2026-11-28 · Durum: **Aşama 1 (okuma) ve Aşama 2 (yazma) yazıldı, yerelde; gerçek sunucuda henüz denenmedi.**
> İlgili: `AI_SUREC_URETICI_TASARIM.md` (eski yaklaşım), `../codease-platform/SKILL.md` (platform bilgisi)

## 1. Amaç

Ekipten süreç geliştiren kişi, Claude'a doğal dille "şu süreci kur" ya da "şu sürece şunu ekle / şunu çıkar" diyebilsin; Claude süreci platformdan kendisi alsın, düzenlesin ve deneme sürümü olarak platforma geri koysun.

Bugün bu iş `codease-platform` bilgisiyle zaten yapılıyor; eksik olan bağlantı. XML platformdan elle kopyalanıyor, değişiklik elle yapıştırılıyor. MCP bu elle taşımayı kaldırır.

**İlk kullanıcı ekip.** Müşteriye açılacak panel sonraki iş; MCP'nin araçları panelin de alt katmanı olacak.

## 2. Hedefler, hedef olmayanlar, kaçınılacaklar

**Hedef**
- Süreci platformdan yerel dosyaya çekmek, düzenlenmiş dosyayı yeni bir deneme sürümü olarak geri göndermek.
- Sıfırdan süreç ve mevcut sürece ekleme/çıkarma aynı yoldan yapılır: ikisi de XML dosyası düzenlemektir.
- Göndermeden önce platformun kendi denetiminden geçirmek ve veritabanına ne yapacağını göstermek.

**Hedef değil (ilk sürüm)**
- Anlamlı işlem araçları ("adım ekle", "alan ekle"). Düzenlemeyi Claude dosyada yapar. Sık bozulan işlemler görüldükçe eklenir.
- Deneme akışı başlatma, arka plan iş hatalarını okuma, organizasyon ve veri sorgulama. Sonraki ekler (§8).
- Panel.

**Kaçınılacak — bunlar olursa iş başarısızdır**
- Aktif sürümün aktiflikten düşmesi.
- Canlıdaki gerçek API anahtarlarının üzerine maskeli değer yazılması.
- Veritabanı şemasının kimse görmeden değişmesi.
- Parola, token ya da gerçek anahtar içeren dosyanın bir git deposuna girmesi.

## 3. Koddan doğrulananlar

Kaynak: `Src/CodEase.Workflow.Web/RPC/ProcessVersions.cs`, `Logic/ProcessVersionManager.cs`, `Logic/ProcessVersionPublisher.cs`. Hepsi koddan okundu, **hiçbiri gerçek sunucuda denenmedi.**

| Çağrı | Ne yapar | Tasarıma etkisi |
|---|---|---|
| `EditGraph(versionId, format, readOnly=true)` | Kilit almaz, durumu değiştirmez, kayıtlı XML'i döner. Yine de **yazma yetkisi** ve `EditAllowed` ister. | Güvenli okuma yolu budur. |
| `EditGraph(..., readOnly=false)` | Kilit alır, düzenleme kopyası açar, sürümün durumunu **Editing** yapar. | Aktif sürümde çağrılırsa sürüm aktiflikten çıkar. MCP bunu yalnızca Active olmayan sürümde çağırır. |
| `SaveGraph(versionId, graph, keepLocked)` | XML'i nesne modeline çevirip **yeniden yazar** ve düzenleme kopyasına koyar. | Modelin tanımadığı her şey sessizce düşer. Gönderdikten sonra geri okuyup karşılaştırmak gerekir. |
| `ValidateForPublish(processId, versionId)` | Deneme çalıştırmasıdır; veritabanına dokunmaz, yapılacak şema değişikliklerini ve hataları listeler. | Kaydetmeden önceki zorunlu durak. |
| `CommitGraph(versionId)` | Denetler; hata yoksa **şema değişikliklerini veritabanına uygular**, sürümü **TestMode** yapar, yedek alır. Hata varsa sessizce `false` döner. | Kaydetmek = "Değişiklikleri Uygula". Deneme sürümü bile olsa ortak veritabanını değiştirir. Sürüm hiçbir zaman kendiliğinden Active olmaz. |
| `CreateVersion(processId, version, description)` | Boş, TestMode bir sürüm açar; numara verilmezse ana numarayı bir artırır. | "Kopyada çalış" kuralının temeli. |
| `ChangeState`, `DeleteVersion` | Aktif yapar / arşivler / siler. | MCP'ye **konmaz**. |
| `GetDiagram(versionId, culture)` | Havuz, adım, aksiyon, rota, rol iskeletini döner. | Hızlı bakış için hazır. |

İki ek not:
- Sürecin hiç Active sürümü yoksa platform en son TestMode/Editing sürümü "geçerli" sayar (`GetActiveVersion`). Böyle bir süreçte yeni deneme sürümü açmak geçerli sürümü değiştirir; araç bunu gönderimden önce söylemelidir.
- Şemada gömülü veri satırları (`Table/Data/Rows`) kaydetme sırasında uygulanıp XML'den silinir.

Aşama 2 için ayrıca doğrulananlar:
- `EditGraph(readOnly=true)` düzenleme kopyasını değil **asıl** kopyayı döner. Gönderileni geri okumak için kilitli `EditGraph` bir kez daha çağrılır, kilit `Locks/release` ile bırakılır.
- `ValidateForPublish` bir işlem listesi döner: `{ Type: Information | Warning | Error, Description, ObjectName }`. Şema satırları: `TableCreate`, `TableDelete`, `TableRename`, `FieldCreate`, `FieldDelete`, `FieldChange`, `RelationChange`, `TableAuthorizationChange`, `N RowUpdate`, `N RowDelete`.
- `CommitGraph`, deneme sürümü için de zamanlanmış görev kaydı açar (`ScheduledTaskManager.ProcessDefinitionProvision`; `RunImmediately` ise hemen başlatır).
- `Processes.Create(folderId, name)` süreçle birlikte ilk deneme sürümünü de açar.

## 4. Yaklaşımlar

| | Ne | Neden seçildi / seçilmedi |
|---|---|---|
| **A — İnce taşıyıcı MCP** ✅ | MCP çeker, gönderir, denetler. Düzenleme yerel dosyada, `SKILL.md`'deki yöntemle. | Seçildi (2026-11-28). En az kod, bugünkü çalışma biçimini bozmaz, her Claude istemcisinde çalışır, panelin alt katmanı olur. |
| B — Yapısal MCP | "Adım ekle", "alan ekle" gibi işlemler MCP'de kodlanır. | XML lehçesinin tamamını kodlamak aylar sürer; kapsamadığı her durumda yine dosyaya dönülür. A'nın üstüne parça parça eklenebilir. |
| C — Komut satırı betiği | `codease-platform/araclar/` altında `cek`/`gonder`. | En hızlısı ama yalnızca Claude Code'da çalışır, panele taşınmaz. |

Eski `AI_SUREC_URETICI_TASARIM.md` ("MCP yok, model yalnızca kalıp seçer, Blueprint'ten derlenir") sıfırdan basit onay süreçleri içindi. Gerçek süreçler betik ağırlıklı (30 süreçte ~1300 betik) ve Blueprint bunları taşıyamadığı için mevcut süreci düzenlemeyi karşılamıyor. O doküman bu işin temeli değildir; kalıp fikri ileride panelde "hızlı başlangıç" olarak değerlendirilebilir.

## 5. Araçlar (ilk sürüm)

Her araç `ortam` parametresini **açıkça** alır; "seçili ortam" diye gizli bir durum tutulmaz.

**Okuma — risksiz, canlıda da kullanılabilir**

| Araç | İş |
|---|---|
| `ortam_listele` | Yerel ayardaki ortamlar ve oturum durumu. |
| `surec_listele(ortam, klasor?)` | Klasör ağacı ve süreçler. |
| `surum_listele(ortam, surec)` | Sürümler: numara, durum, son değiştiren, tarih. |
| `surec_cek(ortam, surum)` | XML'i çalışma klasörüne yazar; dosya yolunu ve iskeleti döner. XML içeriği yanıta konmaz. |
| `surec_iskelet(dosya)` | Yerel dosyadan havuz / adım / aksiyon / rota / rol / form / betik listesi, satır numaralarıyla. |

**Yazma — yalnızca Active olmayan sürüme**

| Araç | İş |
|---|---|
| `surec_olustur(ortam, klasor, ad)` | Yazmaya açık klasörde yeni süreç açar; ilk sürümün dosyasını indirir. |
| `surum_ac(ortam, surec, aciklama, kaynakSurum?)` | Yeni TestMode sürüm açar; kaynak sürümün XML'ini yeni sürümün dosyası olarak yazar. |
| `surec_gonder(ortam, surum, dosya)` | Kilitler, kaydeder, kilidi bırakır, geri okuyup karşılaştırır, `ValidateForPublish` çalıştırır. **Kaydetmez.** Döndürdüğü: sunucunun düşürdüğü/değiştirdiği yerler, hatalar, uyarılar, yapılacak şema değişiklikleri. |
| `surec_kaydet(ortam, surum)` | `CommitGraph`. Denetim kaydı boş değilse reddeder (onay parametresi yoktur). Yalnızca bu aracın gönderdiği, gönderimden beri değişmemiş dosya için çalışır. |
| `surec_vazgec(ortam, surum)` | Düzenleme kopyasını atar (`DiscardGraph`). |

**Bilerek yok:** aktif yapma, arşivleme, sürüm silme, süreç silme, veri silme. Bunları insan platformdan yapar.

## 6. Kurallar (araçların içinde zorlanır, Claude'un iyi niyetine bırakılmaz)

1. **Active sürüme yazılmaz.** `surec_gonder` ve `surec_kaydet`, sürümün durumu Active ise reddeder. Olağan akış: `surum_ac` → `surec_gonder` → `surec_kaydet`. Aynı deneme sürümüne tekrar tekrar gönderilebilir.
2. **Gönderilen dosya o ortamdan çekilmiş olmalıdır.** `surec_cek` dosyanın yanına bir künye yazar (ortam, süreç, kaynak sürüm, çekilme zamanı). `surec_gonder` künyesi olmayan ya da başka ortama ait dosyayı reddeder. Böylece `codease-platform/surecler/` altındaki maskeli dosya canlıya gidemez. Sıfırdan yazılan süreç için künye `surum_ac` ile üretilir.
3. **Çakışma denetimi.** Çekildikten sonra kaynak sürüm platformda başkası tarafından değiştiyse `surec_gonder` uyarır ve durur.
4. **Şema değişikliği insan onayı ister.** `ValidateForPublish` kaydında tablo/kolon/ilişki değişikliği varsa `surec_kaydet` bunları listeler ve `semaOnayi` olmadan çalışmaz. Claude bu onayı kullanıcıya sormadan veremez (araç açıklamasında ve `SKILL.md`'de yazılır). Kendi yapmadığımız bir `RelationChange`/`FieldChange` görülürse kaydedilmez — `SKILL.md`'deki mevcut kural.
5. **Çalışma klasörü depoların dışındadır:** `~/.codease-mcp/calisma/<ortam>/<süreç>/`. Çekilen dosyalar gerçek anahtar içerir.
6. **Kimlik bilgisi depoya girmez:** `~/.codease-mcp/ortamlar.json` (adres, kiracı, kullanıcı). Token yerelde önbelleklenir.
7. **Her yazma işlemi yerelde günlüğe yazılır:** kim, ne zaman, hangi ortam, hangi sürüm, gönderilen dosyanın özeti.

## 7. Yapım tercihleri (benim kararlarım, düzeltilebilir)

- **Node/TypeScript, stdio MCP.** `codease-asistan` zaten Node/TS ve çalışan bir CodEase RPC istemcisi ile giriş zinciri içeriyor; oradan alınır. Mac ve Windows'ta aynı çalışır.
- **Giriş kullanıcı adı + parola ile** (6 adımlı zincir, 30 günlük token). Kişi kendi hesabıyla girer; platformda yazma yetkisi olmayan süreci MCP de çekemez. API anahtarı yolu kullanılmaz.
- **Kod şimdilik `codEase-master/codease-mcp/` altında** (§10), sonra ayrı depoya taşınır. `SKILL.md`'deki "kullanıcı XML'i elle kopyalar/yapıştırır" maddesi MCP varken geçerli olan akışla güncellenir.
- **RPC bilinenleri:** başlık `Authentication: Bearer`, taban adres site kökü, metot adları camelCase (`editGraph`, `saveGraph`, `commitGraph`…).

## 8. Aşamalar

| Aşama | Kapsam | Risk |
|---|---|---|
| **1 — Okuma** | Giriş, `ortam_listele`, `surec_listele`, `surum_listele`, `surec_cek`, `surec_iskelet` | Yok. Elle kopyalamanın yarısı kalkar; canlıda hemen kullanılabilir. |
| **2 — Yazma** | `surum_ac`, `surec_gonder`, `surec_kaydet`, `surec_vazgec` + §6 kuralları | Güvenli bir ortamda denenmeden canlıda açılmaz. |
| **3 — Ekler** | Deneme akışı başlatma, arka plan iş hatalarını okuma, organizasyon sorgulama, veri sorgulama | Tek tek, ihtiyaç sırasıyla. |

## 9. Sunucuda doğrulanması gerekenler (Aşama 2'den önce)

- Metot adlarının ve parametrelerin gerçek biçimi; `ProcessVersionState` değerlerinin JSON'da nasıl gittiği.
- `readOnly` okumanın döndürdüğü XML'in kayıtlı XML'le aynı olup olmadığı (sunucu yeniden yazıyor).
- `SaveGraph`'ın neleri düşürdüğü: yorumlar, bilinmeyen nitelikler, CDATA içindeki boşluklar.
- Kilidin süresi ve yarıda kalan gönderimde kilidin nasıl bırakıldığı.
- `PublishLog`'un şema değişikliklerini hangi alanlarla verdiği.
- Sıfırdan süreç: `Processes.create` sonrası ilk sürümün durumu.

## 10. Verilen kararlar (2026-11-28)

1. **Ayrı bir deneme kiracısı olmayacak.** Yazma da gerçek sistemde denenecek; bu yüzden "sistemi düşürmemek" birinci şarttır (§11).
2. **Kod şimdilik bu dizinde:** `codEase-master/codease-mcp/` (depoya eklenmez). Sonra ayrı depoya taşınır.
3. **Aşama 1 (okuma) canlıda hemen kullanılır.**

## 11. Yazma aşaması için ek güvenlik (ayrı kiracı olmadığı için)

Aşama 2 bu kurallarla açılır; her biri aracın içinde zorlanır:

1. **Kum havuzu.** Yazma araçları yalnızca yerel ayarda adı yazılı klasördeki süreçlere çalışır (ör. her ortamda bir "MCP Deneme" klasörü). Başka klasördeki sürece yazma isteği reddedilir. Liste, güven oluştukça insan tarafından genişletilir.
2. **Şema değişikliği başta tümüyle kapalı.** `ValidateForPublish` kaydında tablo/kolon/ilişki değişikliği varsa `surec_kaydet` onay sormaz, reddeder. Şema işi insanın platformdan yapacağı iş olarak kalır; bu kısıt ayrı bir kararla kaldırılır.
3. **Zamanlanmış görev ve olay dinleyicisi içeren sürüm kaydedilmez.** `CommitGraph` deneme sürümü için de `ScheduledTasks` ve `ProcessEvents` kaydı yapıyor (`VersionProvision`). Kopya bir sürümün zamanlanmış işleri aktif sürümünkilerle birlikte çalışırsa iş iki kez yürür (mail dinleyici, günlük hakediş gibi). Bu kayıtların deneme sürümünde gerçekten çalışıp çalışmadığı koddan doğrulanana kadar araç böyle sürümleri reddeder.
4. **Gönderim boyutu ve hızı sınırlı.** Tek seferde tek sürüm; art arda gönderimler arasında bekleme; sunucu hata dönerse yeniden deneme yok, durur ve hatayı gösterir.
5. **Geri dönüş her zaman var.** Kaydedilen her sürüm ayrı bir deneme sürümüdür; aktif sürüm olduğu gibi kalır. Yanlış giden deneme sürümünü insan platformdan siler.

Uygulamadaki karşılıkları (`codease-mcp/src/codease/yazici.ts`): kum havuzu `ortamlar.json` → `yazmaKlasorleri`; 2. kural "denetim kaydı boş olmalı" olarak sıkılaştırıldı (uyarı ve bilgi satırları da durdurur); 3. kural gönderimde uygulanır (böyle bir XML sunucuya hiç gitmez); bekleme 5 saniye. Ek olarak: künyesi olmayan ya da başka ortam/süreçten gelen dosya, maskeli anahtar içeren dosya ve başkasının düzenlemekte olduğu sürüm reddedilir.

Okuma aşaması da nazik davranır: istekler sırayla gider, liste sonuçları kısa süre önbelleklenir, giriş başarısız olursa tekrar denenmez (hesap kilitlenmesin).

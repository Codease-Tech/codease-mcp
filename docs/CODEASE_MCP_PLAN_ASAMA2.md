# CodEase MCP — Aşama 2 (Yazma) Uygulama Planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude'un, izin verilen klasörlerdeki süreçlerde yeni deneme sürümü açıp düzenlenmiş XML'i gönderebildiği, platformun denetiminden geçirip kaydedebildiği yazma araçları.

**Architecture:** Aşama 1'in üstüne ayrı bir "yazma kapısı" ve tüm ön denetimleri tek yerde toplayan bir `Yazici` sınıfı eklenir. Okuma araçları salt okunur kapıdan geçmeye devam eder. Yazma, ortam ayarında klasör adı yazılmadıkça tümüyle kapalıdır.

**Tech Stack:** Aşama 1 ile aynı (Node ≥ 22, TypeScript, `@modelcontextprotocol/sdk`, `zod`, `@xmldom/xmldom`).

**Spec:** `CODEASE_MCP_TASARIM.md` §5, §6, §11. Onay: 2026-11-28 ("onaylıyorum ama lokal tut şuanlık her şeyi").

## Global Constraints

- **Her şey yerelde kalır:** commit yok, push yok, gerçek sunucuya uygulayıcı dokunmaz. Testlerin hiçbiri ağa çıkmaz.
- **Yazma varsayılan olarak kapalıdır.** `ortamlar.json`'da ortamın `yazmaKlasorleri` listesi yoksa ya da boşsa beş yazma aracının hepsi reddeder.
- **Kum havuzu:** yazma yalnızca `yazmaKlasorleri`'nde adı geçen klasörün (ve alt klasörlerinin) süreçlerine yapılır.
- **Active ya da Archived sürüme yazılmaz.** Yalnızca TestMode sürüme, ya da bu aracın kendisinin Editing yaptığı sürüme.
- **Kaydetme, denetim kaydı boş değilse reddedilir.** `ValidateForPublish` kaydındaki her satır (TableCreate, FieldCreate, FieldChange, RelationChange, TableDelete, RowUpdate… ya da hata/uyarı) kaydetmeyi durdurur; onay sorulmaz.
- **Zamanlanmış görev ya da olay dinleyicisi içeren XML gönderilmez.** `CommitGraph` deneme sürümü için de zamanlanmış görev kaydı açıyor (`ScheduledTaskManager.ProcessDefinitionProvision`); kopya sürümün işi aktif sürümünkiyle birlikte çalışır.
- **Künye zorunlu:** gönderilen dosya aynı ortamdan ve aynı süreçten çekilmiş olmalı. Maske değeri (`'***'`) içeren dosya gönderilmez.
- **MCP'de olmayanlar:** aktif yapma, arşivleme, sürüm silme, süreç silme. Yazma kapısı bu çağrıları ağa çıkmadan reddeder.
- Yazma kapısından geçebilen çağrılar: okuma listesi + `Processes/create`, `ProcessVersions/createVersion`, `ProcessVersions/editGraph`, `ProcessVersions/saveGraph`, `ProcessVersions/validateForPublish`, `ProcessVersions/commitGraph`, `ProcessVersions/discardGraph`, `Locks/release`.
- İki yazma işlemi arasında en az 5 saniye; sunucu hata dönerse yeniden deneme yok; alınan kilit her durumda bırakılmaya çalışılır.
- Her yazma işlemi `~/.codease-mcp/gunluk.jsonl`'e bir satır yazar. XML içeriği günlüğe girmez.

## Koddan doğrulananlar (bu plan için)

- `Processes.Create(folderId, name)` süreçle birlikte ilk sürümü de açar (TestMode); kiracı düzeyi Developer olmalı.
- `EditGraph(readOnly:true)` düzenleme kopyasını değil **asıl** kopyayı döner. Kaydedilen içeriği geri okumak için kilitli `EditGraph` gerekir; kilit `Locks/release {id}` ile bırakılır.
- `PublishLog` bir işlem listesidir: `{ Type: Information|Warning|Error, Description, ObjectName, ObjectId }`.
- `CommitGraph` hata varsa sessizce `false` döner.

## Review Focus

1. **Başkasının düzenlediği sürüm.** Sürüm Editing durumunda ama bu aracın gönderim kaydı yoksa gönderim reddedilir; başkasının bekleyen değişikliği ezilmez. → Görev 2
2. **Yarıda kalan gönderim.** `saveGraph` hata verirse kilit bırakılır ve sürüm TestMode'a geri alınır; kullanıcıya ne olduğu söylenir. → Görev 2
3. **Gönderimden sonra değişen dosya.** `surec_kaydet`, dosya gönderilenle aynı değilse reddeder. → Görev 2
4. **Sunucunun düşürdükleri.** Gönderilen ile sunucunun sakladığı arasında adım/aksiyon/rol/form/betik farkı varsa gönderim sonucu bunu tek tek sayar. → Görev 2
5. **Aktif sürümü olmayan süreç.** En son deneme sürümü geçerli sürüm sayıldığı için gönderim sonucunda bu not edilir. → Görev 2

## Dosya yapısı

```
src/ayar.ts                    + Ortam.yazmaKlasorleri
src/iskelet.ts                 + Iskelet.zamanlanmis / olaylar, betikMetinleri()
src/codease/sirali.ts          yeni: sıralı kuyruk (okuma ve yazma aynı kuyruğu paylaşır)
src/codease/yazma-kapisi.ts    yeni: yazma izin listesi
src/codease/platform.ts        + onbellegiTemizle(), baglantiAc()
src/gunluk.ts                  yeni: gunluk.jsonl ve gönderim kayıtları
src/codease/yazici.ts          yeni: tüm ön denetimler ve yazma akışı
src/araclar.ts                 + surec_olustur, surum_ac, surec_gonder, surec_kaydet, surec_vazgec
```

---

### Task 1: Ayar, yazma kapısı, iskelet ekleri

**Interfaces — Produces:**
- `Ortam.yazmaKlasorleri: string[]` (yoksa `[]`)
- `class SiraliRpc implements RpcTransport` — `constructor(inner)`; aynı anda tek istek
- `class YazmaRpc implements RpcTransport` — `constructor(inner)`; yukarıdaki izin listesi
- `Iskelet.zamanlanmis: string[]`, `Iskelet.olaylar: string[]`; `betikMetinleri(xml: string): string[]` (dolu `<Content>` metinleri, satır sonu `\n`, kırpılmış)
- `Platform.onbellegiTemizle(): void`

- [ ] Testler: `yazmaKlasorleri` okunur, dizi değilse hata; yazma kapısı izinli sekiz çağrıyı geçirir, `changeState` / `deleteVersion` / `deleteProcess` / `copyTo` / `Folders.deleteFolder` / `WorkItems.initiate` çağrılarını ağa çıkmadan reddeder; `zamanlanmis` ve `olaylar` örnek dosyada boş, değiştirilmiş örnekte dolu; `betikMetinleri` örnekte 8 metin döner ve CRLF'yi LF yapar.
- [ ] Önce başarısız olduğunu gör, sonra yaz, `npm test && npm run typecheck`.

### Task 2: Yazıcı

**Interfaces — Consumes:** `PlatformKapisi` + `onbellegiTemizle`, `RpcTransport` (yazma kapısı), `Ortam`, `dosyaKaydet`, `kunyeOku`, `iskeletCikar`, `betikMetinleri`.

**Produces** (`src/codease/yazici.ts`):
- `class Yazici { constructor(ortam: Ortam, oku: OkumaKapisi, rpc: RpcTransport, saat?: () => number) }`
- `surecOlustur(klasor: string, ad: string): Promise<{ surec: Surec; surum: Surum; dosya: string }>`
- `surumAc(surecId: string, aciklama: string, kaynakSurumId?: string): Promise<{ surec: Surec; surum: Surum; dosya: string; kaynak: string }>`
- `gonder(surumId: string, dosya: string): Promise<{ farklar: string[]; denetim: Denetim[]; notlar: string[] }>`
- `kaydet(surumId: string): Promise<{ surum: Surum }>`
- `vazgec(surumId: string): Promise<void>`
- `interface Denetim { tur: 'Bilgi' | 'Uyarı' | 'Hata'; aciklama: string; nesne: string }`

`gonder` akışı (sırası sabittir):
1. Önbelleği temizle, sürümü taze oku. Denetle: yazma açık mı, klasör kum havuzunda mı, durum TestMode mu (ya da Editing + bizim gönderim kaydımız var mı), `duzenlenebilir` mi, 5 saniye geçti mi.
2. Dosyayı oku. Denetle: künye var, künye ortamı ve süreci eşleşiyor, künyedeki kaynak sürüm çekildiğinden beri platformda değişmemiş, XML geçerli ve kökü `ProcessDefinition`, zamanlanmış görev ve olay dinleyicisi yok, `'***'` yok, boyut 20 MB altında.
3. `editGraph {versionId, format:false, readOnly:false}` → `lockId` yoksa başkası kilitlemiştir, dur.
4. `saveGraph {versionId, graph, keepLocked:true}` → hata olursa `discardGraph` ile geri al, hatayı ilet.
5. `editGraph` (aynı parametreler) → sunucunun sakladığı XML ve yeni `lockId`.
6. `Locks/release {id}` (5. adım hata verse de ilk kilit için denenir).
7. Sakladığı ile gönderileni karşılaştır → `farklar`.
8. `validateForPublish {processId, versionId}` → `denetim`.
9. Gönderim kaydını ve günlüğü yaz.

`kaydet` akışı: taze oku → kum havuzu, durum Editing, gönderim kaydı var, dosya özeti gönderimdeki ile aynı → `validateForPublish` boş olmalı → `commitGraph` `true` olmalı → önbelleği temizle, künyeyi yeni tarihle güncelle, gönderim kaydını sil, günlüğe yaz.

- [ ] Testler (sahte okuma kapısı + sahte taşıyıcı + sahte saat), her biri hem reddi hem **sunucuya yazma çağrısı gitmediğini** doğrular:
  - yazma kapalıyken beş işlemin hepsi reddedilir
  - kum havuzu dışındaki klasör reddedilir; alt klasör kabul edilir; adı önek olarak benzeyen başka klasör ("MCP Deneme 2") reddedilir
  - Active ve Archived sürüme gönderim reddedilir
  - Editing sürüm, gönderim kaydı yoksa reddedilir
  - künyesiz dosya, başka ortamın dosyası, başka sürecin dosyası reddedilir
  - kaynak sürüm çekildikten sonra değişmişse reddedilir
  - zamanlanmış görevli, olay dinleyicili, `'***'` içeren, bozuk XML reddedilir
  - başarılı gönderimde çağrı sırası tam olarak: `editGraph`, `saveGraph`, `editGraph`, `Locks/release`, `validateForPublish`
  - başkası kilitlemişse (`lockId` yok) `saveGraph` çağrılmaz, hata kilitleyeni söyler
  - `saveGraph` hata verirse `discardGraph` çağrılır ve hata iletilir
  - sunucu bir adımı ya da betiği düşürdüyse `farklar` bunu sayar; aynıysa boştur
  - aktif sürümü olmayan süreçte `notlar` bunu söyler
  - 5 saniye dolmadan ikinci yazma reddedilir
  - `kaydet`: gönderim kaydı yoksa, dosya değişmişse, denetim kaydı boş değilse reddedilir ve `commitGraph` çağrılmaz; `commitGraph` `false` dönerse hata; başarıda künye güncellenir ve gönderim kaydı silinir
  - `vazgec`: yalnız bizim Editing yaptığımız sürümde `discardGraph` çağırır
  - `surumAc`: `createVersion` çağrılır, dosya kaynak sürümün XML'iyle ve **yeni** sürümün künyesiyle yazılır; kaynak verilmezse Active sürüm, o da yoksa en yüksek numaralı sürüm
  - `surecOlustur`: klasör kum havuzunda olmalı, aynı adlı süreç varsa reddedilir, ad boş ya da `<`/`>` içeriyorsa reddedilir
  - her başarılı işlem `gunluk.jsonl`'e bir satır yazar; satırda XML yoktur
- [ ] Önce başarısız olduğunu gör, sonra yaz, `npm test && npm run typecheck`.

### Task 3: Araçlar ve belgeler

**Produces:** `surec_olustur(ortam, klasor, ad)`, `surum_ac(ortam, surec, aciklama, kaynakSurum?)`, `surec_gonder(ortam, surum, dosya)`, `surec_kaydet(ortam, surum)`, `surec_vazgec(ortam, surum)`. `Bagimlilik.yaziciAc?: (ortamAdi) => YaziciKapisi`.

- [ ] Testler (bellek içi istemci): on araç listelenir; beş okuma aracı salt okunur işaretli, beş yazma aracı değil; `surec_kaydet` yıkıcı işaretli; `surec_gonder` yanıtı farkları, denetim kaydını ve "kaydedilmedi" ifadesini içerir; denetim kaydı doluysa yanıt kaydetmenin reddedileceğini söyler; yazma kapalıyken yanıt nasıl açılacağını söyler; hiçbir yanıtta XML ya da token yok.
- [ ] `README.md`: yazmayı açma (`yazmaKlasorleri`), akış, neyin reddedildiği, ilk gerçek deneme adımları. `CODEASE_MCP_TASARIM.md` §3 ve §11 koddan doğrulananlarla güncellenir.
- [ ] `npm test && npm run typecheck`; stdio üzerinden `initialize` yanıtı.

## Kullanıcının yapacağı ilk gerçek yazma denemesi (uygulayıcı yapmaz)

1. Platformda boş bir klasör aç (ör. "MCP Deneme"), `ortamlar.json`'a `"yazmaKlasorleri": ["MCP Deneme"]` ekle.
2. `surec_olustur` ile o klasörde bir süreç aç; dönen dosyaya küçük bir süreç yazdır.
3. `surec_gonder` → farklar ve denetim kaydına bak. `surec_kaydet`.
4. Platformda süreci aç: sürüm TestMode mu, tasarımcı açıyor mu, deneme akışı başlıyor mu.
5. Aynı sürece `surum_ac` ile ikinci sürüm aç, küçük bir değişiklik gönder, kaydet.

# codease-mcp

Claude'un CodEase süreçlerini platformdan kendisinin okuyabilmesi ve izin verilen klasörlerde deneme sürümüne yazabilmesi için MCP sunucusu.

**Yazma varsayılan olarak kapalıdır.** Ortam ayarına klasör adı yazılmadıkça sunucuda hiçbir şey değişmez. Açıldığında da yalnızca o klasördeki süreçlerin deneme sürümlerine yazılır ve yalnızca o klasördeki sürümlerin durumu değiştirilebilir, o klasördeki süreçlerde iş başlatılabilir. Silme bu araçta yoktur.

Tasarım: `docs/CODEASE_MCP_TASARIM.md` · Planlar: `docs/CODEASE_MCP_PLAN_ASAMA1.md`, `docs/CODEASE_MCP_PLAN_ASAMA2.md`

## Kurulum

Node 22 ya da üstü gerekir.

```bash
cd codease-mcp
npm install
```

### 1. Ortamı tanımla

`~/.codease-mcp/ortamlar.json` dosyasını oluştur:

```json
{
  "ortamlar": {
    "metropol": { "adres": "https://ornek.codease.io/", "kullanici": "ad.soyad" }
  }
}
```

- `adres` site köküdür (`/app/` olmadan) ve `https://` ile başlamalıdır.
- `kullanici` isteğe bağlıdır; girişte öneri olarak gösterilir.
- Parola bu dosyaya yazılmaz.

### 2. Giriş yap

```bash
npm run giris -- metropol
```

Parola terminalde sorulur, ekrana ve hiçbir dosyaya yazılmaz. Sunucudan 30 günlük bir oturum anahtarı alınır ve `~/.codease-mcp/tokenlar.json` içinde saklanır (yalnız sen okuyabilirsin). Giriş başarısız olursa yeniden denenmez.

Oturumu silmek için: `npm run giris -- metropol --cikis`

### 3. Claude Code'a ekle

```bash
claude mcp add codease -- npx tsx /tam/yol/codease-mcp/src/sunucu.ts
```

## Araçlar

| Araç | Ne yapar |
|---|---|
| `ortam_listele` | Tanımlı ortamları ve giriş durumlarını listeler. |
| `surec_listele` | Bir ortamdaki süreçleri klasör, ad ve Id ile listeler. `klasor` ve `ara` ile daraltılır. |
| `surum_listele` | Bir sürecin sürümlerini listeler: numara, durum, son değiştiren, sürüm Id. |
| `surec_cek` | Bir sürümün XML'ini çalışma klasörüne indirir ve iskeletini döner. |
| `surec_iskelet` | Yerel bir süreç dosyasının iskeletini çıkarır: havuz, adım, aksiyon, rota, rol, form ve betiklerin yeri, satır numarasıyla. |
| `surec_olustur` | Yazmaya açık bir klasörde yeni, boş bir süreç açar ve ilk sürümünün dosyasını indirir. |
| `surum_ac` | Bir süreçte yeni deneme sürümü açar; kaynak sürümün XML'ini yeni sürümün dosyası olarak yazar. |
| `surec_gonder` | Düzenlenmiş dosyayı deneme sürümüne gönderir, sunucunun sakladığıyla karşılaştırır, platformun denetimini çalıştırır. Kaydetmez. |
| `surec_kaydet` | Gönderilmiş değişikliği kaydeder. Platform denetimi boş değilse reddeder. Aktif yapmaz. |
| `surum_aktif_yap` | Kaydedilmiş deneme sürümünü aktif yapar; platform önceki aktif sürümü arşive alır. Denetim kaydı boş değilse, sürüm TestMode değilse ya da süreçte zamanlanmış görev veya olay dinleyicisi varsa reddeder. |
| `surum_arsivle` | Aktif ya da deneme sürümünü arşive alır. Denetim kaydı boş değilse ya da sürüm Editing ise reddeder. Silmez. |
| `surum_deneme_yap` | Aktif ya da arşivdeki sürümü deneme (TestMode) durumuna alır. Denetim kaydı boş değilse ya da sürüm Editing ise reddeder. |
| `is_baslat` | Süreçte, geçerli sürümle yeni iş başlatır (platformdaki başlat bağlantısıyla aynı). Birden çok başlatıcı adım varsa `adim` ister. Form verisi göndermez. |
| `is_aksiyon` | Bir işin formuna alan değerlerini yazar (`alanlar`: yol → değer, yalnızca var olan alanlar) ve seçilen aksiyonu çalıştırır; platformdaki aksiyon düğmesiyle aynı. |
| `surec_vazgec` | Gönderilmiş, kaydedilmemiş değişikliği sunucudan atar. |

Örnek kullanım: "metropol ortamında Çözüm Merkezi sürecinin aktif sürümünü çek, Inspection adımının PostWork betiğine bak."

## Yazma

### Açma

Platformda yalnızca denemeler için bir klasör aç (ör. "MCP Deneme") ve ortam ayarına ekle:

```json
{
  "ortamlar": {
    "metropol": { "adres": "https://ornek.codease.io/", "yazmaKlasorleri": ["MCP Deneme"] }
  }
}
```

Alt klasörler de sayılır. Liste yoksa ya da boşsa beş yazma aracının hepsi reddeder.

### Akış

1. `surum_ac` (ya da yeni süreç için `surec_olustur`) → yeni deneme sürümü ve onun dosyası.
2. Claude dosyayı düzenler.
3. `surec_gonder` → sürüm "Editing" olur; yanıtta sunucunun sakladığı ile gönderilen arasındaki farklar ve platformun denetim kaydı gelir. Denetim kaydı boş değilse gönderim kendiliğinden geri alınır.
4. `surec_kaydet` → sürüm "TestMode"a döner. Ya da `surec_vazgec` → gönderim atılır.
5. Deneme platformdan yapılır. Aktif yapmak için `surum_aktif_yap` (ya da platformdan insan).

### Neyi yapmaz

- **Aktif ya da arşiv sürüme yazmaz.** Yalnızca deneme sürümüne, ya da kendisinin "Editing" yaptığı sürüme.
- **Başkasının düzenlediği sürüme yazmaz.** Sürüm "Editing" ise ve bu aracın gönderim kaydı yoksa reddeder; kilitliyse kilitleyeni söyler.
- **Veritabanı şemasını değiştirmez.** Platformun denetim kaydında tek satır bile varsa (tablo/alan ekleme, silme, değiştirme, uyarı, hata) kaydetmez. Şema değişikliğini platformdan insan yapar.
- **Zamanlanmış görev ya da olay dinleyicisi içeren süreci göndermez.** Kaydetmek, deneme sürümü için de sunucuda zamanlanmış iş açar; aktif sürümün işiyle birlikte çalışırdı.
- **Maskeli anahtar (`'***'`) içeren dosyayı göndermez**; gerçek anahtarın üzerine yazardı.
- **Künyesiz ya da başka ortamdan/süreçten gelen dosyayı göndermez.** Dosya çekildikten sonra kaynak sürüm platformda değiştiyse de reddeder.
- İki yazma arasında 5 saniye bekletir; hata olursa yeniden denemez; aldığı kilidi bırakır.

Her yazma işlemi `~/.codease-mcp/gunluk.jsonl` dosyasına bir satır yazar (XML içeriği yazılmaz).

### Bilinmesi gerekenler

- **Gönderilen içerik kaydedilmeden de canlıdır:** sürüm "Editing" iken o sürümün deneme akışları gönderilen içeriği kullanır. Bu yüzden denetimden geçmeyen gönderim sunucuda bırakılmaz.
- **Aktif sürümü olmayan süreçte** platform en son deneme sürümünü geçerli sayar: gönderilen içerik yeni başlatılan akışlarda hemen kullanılır. Böyle süreçte `surum_ac` reddeder (boş sürüm geçerli sürüm olurdu); mevcut deneme sürümüne gönderilir.
- **Araya biri girerse durur.** Kaydetmeden ve vazgeçmeden önce sunucudaki içerik, gönderimde görülenle kilit altında karşılaştırılır; platformdan değiştirilmişse kaydetmez, atmaz, üzerine yazmaz.
- **Karşılaştırma sınırlıdır:** havuz, adım, aksiyon, rol, form, ekran, şema, kütüphane adları, betik metinleri ve eleman türü sayıları karşılaştırılır; öznitelik değerleri tek tek karşılaştırılmaz.
- Kaydetme, platformun her kaydetmede yaptığı işleri de yapar (ör. içerik türü kaydı); "Store" işaretli dış form kaynağı içeren dosya gönderilmez.
- `surum_ac` ile açılan sürüm, ilk kaydetmeye kadar platformda boştur; içerik yalnızca yerel dosyadadır.
- Açılan sürüm ve süreç bu araçla silinemez; gereksizleri platformdan sil.

## Çalışma klasörü

Çekilen dosyalar buraya yazılır:

```
~/.codease-mcp/calisma/<ortam>/<süreç adı>-<süreç Id>/v<sürüm no>-<sürüm Id>.xml
                                                       v<sürüm no>-<sürüm Id>.kunye.json
```

- **Bu dosyalar gerçek API anahtarı ve parola içerebilir.** Bir git deposuna kopyalama. Çalışma klasörü bir deponun içindeyse çekme reddedilir.
- Künye dosyası, XML'in hangi ortamdan, hangi sürümden, ne zaman ve hangi içerikle çekildiğini tutar.
- Çektiğin dosyayı düzenlediysen yeniden çekme onun üzerine yazmaz; sunucudaki güncel hali zaman damgalı ayrı bir dosyaya konur.

## Bilinmesi gerekenler

- **Okumak için de yazma yetkisi gerekir.** Platform, sürecin XML'ini yalnızca o süreçte yazma yetkisi olan kullanıcıya verir ve sürüm düzenlemeye açık olmalıdır.
- **Sunucu XML'i okurken yeniden biçimlendirir.** Çekilen dosya, platformda Ctrl+Düzenle ile görünenle satır satır aynı olmayabilir.
- **Sunucuya nazik davranır.** İstekler tek tek gider, liste sonuçları 30 saniye önbelleklenir, hata olursa yeniden denenmez.
- Okuma araçlarından sunucuya giden çağrılar yalnızca şunlardır: `Folders/getFolderTree`, `Folders/listProcesses`, `Processes/get`, `ProcessVersions/get`, `ProcessVersions/getDiagram`, `ProcessVersions/editGraph` (yalnızca `readOnly: true` ile; bu biçimi kilit almaz ve sürümün durumunu değiştirmez).
- Yazma araçları bunlara ek olarak yalnızca şunları çağırabilir: `Processes/create`, `ProcessVersions/createVersion`, `editGraph`, `saveGraph`, `validateForPublish`, `commitGraph`, `discardGraph`, `Locks/release` yalnızca `state: "Active"`, `"Archived"` ya da `"TestMode"` ile `changeState`, ayrıca `Domain/getProcessStartInfo`, `Domain/initiateByProcess`, `WorkItems/getRenderInfo` ve `WorkItems/commit`. Başka her çağrı (başka durumla `changeState`, `deleteVersion`, `deleteProcess`, `copyTo`…) kodda ağa çıkmadan reddedilir (`src/codease/yazma-kapisi.ts`).

## Henüz gerçek sunucuda doğrulanmadı

Kod, sunucu kaynağı okunarak yazıldı; testlerin hiçbiri ağa çıkmaz. İlk gerçek kullanımda şunlara bakılmalı:

- Metot adlarının biçimi (`getFolderTree`, `editGraph`…).
- `editGraph` yanıtındaki alan adı (`graph` ya da `Graph`; ikisi de kabul ediliyor).
- Sürüm durumunun ve numarasının JSON'daki biçimi.
- Salt okunur çekmeden sonra sürümün durumunun platformda değişmediği.

Yazma için (ilk denemeyi boş bir deneme klasöründe, yeni açılmış bir süreçle yap):

1. `surec_olustur` ile deneme klasöründe süreç aç; dosyaya küçük bir süreç yazdır.
2. `surec_gonder`: yanıttaki farklara ve denetim kaydına bak. Platformda sürüm "Editing" görünüyor mu?
3. `surec_kaydet`: sürüm "TestMode"a döndü mü, tasarımcı açıyor mu, deneme akışı başlıyor mu?
4. Aynı sürece `surum_ac` ile ikinci sürüm aç, küçük bir değişiklik gönder, bir kez de `surec_vazgec` dene.
5. Sunucu aynı içeriği iki okumada birebir aynı döndürmüyorsa `surec_kaydet` her seferinde "platformda değişmiş" der; ilk denemede buna bak.
6. Bakılacaklar: `createVersion` ve `Processes/create` yanıtındaki alan adları, `editGraph` yanıtındaki `lockId`, denetim kaydının JSON biçimi, kilidin gönderimden sonra kalkmış olması.

## Geliştirme

```bash
npm test          # tüm testler (ağa çıkmaz)
npm run typecheck
```

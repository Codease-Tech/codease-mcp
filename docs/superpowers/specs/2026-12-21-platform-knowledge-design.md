# Platform bilgisinin MCP'ye bağlanması — tasarım

Tarih: 2026-12-21 · Durum: onay bekliyor

## Amaç ve neden

`codease-platform` reposu (GitHub, PR ile) platform ekibinin öğrendiği her şeyi tutar: platform kuralları (`SKILL.md`, `referans/`), müşteri ortamlarından çıkarılmış notlar (`ortamlar/`) ve gerçek süreçlerden çıkarılmış ~1300 script (`ornekler/`). MCP (editör ve stdio sunucusu) süreç geliştirirken bu bilgiden **öğrenmeli**: kuralları bilmeli, işe benzer gerçek örnekleri bulup yol göstermeli.

Bugün MCP yalnızca `SKILL.md`'yi (35 KB) okuyor: tamamı her konuşmanın sistem istemine giriyor ve `platform_knowledge` aracı onun başlıklarını gösteriyor. `referans/`, `ornekler/` ve `ortamlar/` MCP'ye hiç ulaşmıyor. Yol ayrıca `../codease-platform/SKILL.md` gibi göreli ve kardeş klasöre bağlı; sunucuda bu garanti değil.

MCP şu an sunucuda çalışmıyor (geliştirme aşaması). Tasarım, MCP sunucuya konduğu durum için yapılır; geliştirirken aynı kod yerel klasörle çalışır.

## Hedefler

- Bilgi klasörü **tek bir ayarla** gösterilir. Sunucuda GitHub'dan klonlanmış kopyadır, geliştirmede yerel checkout'tur. Kod ikisinde de aynıdır.
- MCP `referans/` ve `ortamlar/` içindeki bilgiyi ve `ornekler/` içindeki scriptleri gerektiğinde, parça parça okuyabilir; hepsi sistem istemine girmez.
- İçerik yenilenince (`git pull`) MCP'yi yeniden başlatmak gerekmez.
- Bilginin güven etiketi (`[teyitli: …]` / `[teyit edilmedi]`) modele olduğu gibi gider.
- Hem web asistanı hem stdio sunucusu aynı araçları aynı biçimde sunar (mevcut kural: iki giriş noktası aynı araç kümesine sahip).

## Hedef olmayanlar

- **Tenant ayrımı yok.** Bilgi genel geçer kural olarak ele alınır; her tenant aynı bilgiyi görür. Müşteri adları bunun karşılığı olarak anonimleştirilir (aşağıda). (Karar: kullanıcı.)
- Ortamlardan otomatik bilgi üretimi bu aşamada yok (aşağıda "Sonraki aşama").
- Bilgiyi ayrı bir HTTP servisine çıkarmak yok.
- MCP bilgiyi yazmaz; yalnızca okur. Bilgi PR ile girer.

## Kısıtlar

- Yalnızca okuma: araçlar `READ_ONLY` olarak işaretlenir, mevcut yazma kapısına dokunmaz.
- Dosya yolu güvenliği: araçlar yalnızca bilgi klasörünün **içindeki** dosyalara erişir (`..` ve mutlak yol reddedilir, sembolik bağ klasör dışına çıkıyorsa reddedilir).
- Bir araç çıktısı mevcut sınıra uyar (`SECTION_LIMIT`; araç sonuçları modele en fazla 20.000 karakter gider).
- `ornekler/` zaten gizli değerleri maskeli tutar (repo kuralı); MCP bu maskelemeye güvenir. Müşteri adları için MCP ayrıca anonimleştirme uygular.

## Yaklaşımlar

1. **A. Sunucuda repo kopyası, yalnızca `SKILL.md`.** En az iş; ama örnekler ve ortam notları MCP'ye ulaşmaz.
2. **B. Bilgi klasörü + okuma araçları (seçilen).** Tek ayarlı klasör; `platform_knowledge` büyür, `find_examples` eklenir. Örnekler gerektiğinde çekilir.
3. **C. Ayrı bilgi servisi.** Asistan da kullanabilir ama yeni servis, bakım ve güvenlik işi getirir; şimdilik gereğinden büyük.

Seçilen: **B**. Gerekçe: örneklerin (1,9 MB) tamamı sistem istemine sığmaz; araçla aranıp parça parça gelmeleri hem maliyeti hem isabeti korur. Bilgiyi başka bir servise çıkarmak (C) yalnızca asistan da aynı bilgiyi isterse anlamlı olur.

## Tasarım

**Ayar.** Mevcut `platformKnowledgePath` (tek dosya, `SKILL.md`) yerine bilgi klasörü kökü kullanılır. Geriye uyum: ayar bir dosyaya gösteriyorsa (`…/SKILL.md`) kök, o dosyanın bulunduğu klasördür. Varsayılan `../codease-platform`. Yol yalnızca operatör dosyasından ayarlanır (bugünkü gibi panelden değil).

**Sistem istemi.** Bugünkü gibi `SKILL.md` istemin sonuna eklenir; ek olarak istem, MCP'nin hangi araçlarla daha derin bilgiye ulaşacağını ve güven etiketlerini nasıl okuyacağını söyleyen kısa bir blok alır.

**Araçlar** (iki giriş noktasında da kayıtlı, `READ_ONLY`):

- `platform_knowledge` (mevcut, genişler): `SKILL.md` ile birlikte `referans/*.md` ve `ortamlar/*.md` dosyalarının başlıklarını dosya adıyla listeler; `section` ile bölüm, isteğe bağlı `file` ile dosya seçilir. Mevcut "başlıksız çağrı = başlık listesi" davranışı korunur.
- `find_examples` (yeni): `ornekler/` içinde `query` metnini dosya adı, başlık ve gövdede arar; en iyi eşleşen en fazla N (varsayılan 5) örneğin dosya adı, eşleşen başlık ve kısa bir parçasını döndürür. Tam dosya için `read_knowledge_file` kullanılır.
- `read_knowledge_file` (yeni): bilgi klasörü içinde göreli yolla tek dosya okur (örnek ya da ortam notu); uzun çıktıyı keser ve "daraltın" notu ekler.

**Arama.** İlk sürümde basit: küçük harfe çevrilmiş, Türkçe karakterleri sadeleştirilmiş (mevcut `plain` yardımcısı) metin içinde terim sayımı; en çok eşleşen önce. Gömme (embedding) ya da dış arama yok. Klasör içeriği her çağrıda ya da kısa süreli önbellekten okunur, böylece `git pull` hemen görünür.

**Hata davranışı.** Klasör ya da dosya yoksa araç açık bir hata döndürür (mevcut `platform_knowledge` gibi), sistem istemi uyarıyla temel istemle çalışır.

**Sunucuya alma (ayrı iş, bu tasarımın dışında kalan operasyon):** MCP sunucuya konduğunda bilgi klasörü klonlanır ve ayar o yolu gösterir; güncelleme `git pull` ile (elle ya da zamanlanmış) yapılır.

## Sonraki aşama (kapsam dışı)

Ortamlardan üretim: süreç export'larından `referans/09..11` ve örnek kataloğunu üreten aracı (README `araclar/uret.py` diyor, repoda yok) geri koymak ve MCP'nin `pull_process` çıktısından süreç örnekleri üretmeyi düşünmek.

## Anonimleştirme (müşteri adları)

Müşteri adları (Metropol, Nezir, Pusula, Armor, Tarım Kredi…) repoda `SKILL.md`, `referans/`, `ornekler/` ve `ortamlar/` içinde ve dosya adlarında geçer (~300 yer). MCP bilgiyi modele vermeden önce bu adları takma adlarla ("Firma A", "Firma B"…) değiştirir. Repo gerçek adlarla kalır; platform ekibi değişmeden çalışır. Takma adları sistem seçer (kullanıcı kararı).

**Müşteri listesi otomatiktir.** Müşteri, `ortamlar/` altındaki her `.md` dosyasıdır (`README.md` ve `SABLON.md` hariç; ortam olmayan dosyayı dışarıda bırakmak için dosyanın başına `<!-- anonim: hayir -->` satırı konur, örn. `demo-training.md`). Yeni bir ortam dosyası eklenince bir sonraki okumada yeni müşteri sayılır ve yeni takma ad otomatik üretilip uygulanır; elle bir şey yapılmaz.

**Değiştirilecek adlar** her ortam dosyasından türetilir:
- İlk `#` başlığı: parantezler ve `/` ile bölünür, her parça bir addır (`# Metropol (MetropolCard)` → `Metropol`, `MetropolCard`; `# Nezir Derneği` → `Nezir Derneği` ve ilk sözcüğü `Nezir`).
- Dosyada isteğe bağlı bir `**Anonimleştirme adları:** Tarım Kredi Teknoloji, TK` satırı varsa o adlar da eklenir (başlıkta geçmeyen unvanlar, alan adları için). Bu satır olmayan dosya yine çalışır; ama başlıktan türeyen adlar yetersizse (örn. `tk-teknoloji.md`'de başlık "TK Teknoloji", gövdede "Tarım Kredi Teknoloji A.Ş.") sızıntı olur. Bu yüzden başlangıç işi olarak platform reposunda bu dosyaya satır eklenir (ayrı PR).

**Eşleşme kuralları:** büyük/küçük harf duyarsız (Türkçe `İ/ı` dahil); 5 karakter ve üzeri adlar sözcük içinde de eşleşir (`ExpenseManagement_MetropolCard.xml`, `@metropolcard.com` içindeki `metropolcard`); daha kısa adlar (`TK`) yalnızca tam sözcük olarak eşleşir. Uzun ad önce, kısa ad sonra değiştirilir. Düz metinde takma ad `Firma A`, kimlik/dosya adı/alan adı içinde boşluksuz `FirmaA` yazılır.

**Takma adlar kalıcıdır.** Eşleme `<data dir>/anonim.json` dosyasında (0600) tutulur: `{"metropol":"Firma A", …}`. İlk kurulumda mevcut ortam dosyaları dosya adı sırasıyla A, B, C…; sonradan eklenen sıradaki harfi alar (Z'den sonra AA). Bir takma ad bir kez verildi mi değişmez, dosya silinse de başkasına verilmez. Dosya repoda değil MCP'nin veri klasöründedir; sunucudaki `git pull` ile çakışmaz.

**Nereye uygulanır:** sistem istemine giren `SKILL.md`, `platform_knowledge`, `find_examples`, `read_knowledge_file` çıktıları ve bu araçların gösterdiği dosya adları (`ortamlar/metropol.md` modele `ortamlar/firma-a.md` diye görünür; araçlar takma ad adını da kabul edip gerçek dosyaya çevirir). Kullanıcının kendi tenant'ındaki canlı veriler (`list_processes`, `pull_process` vb.) bu kapsamın dışındadır; onlar gerçek veriyi döndürmeye devam eder.

**Doğrulama:** (1) birim testlerinde sahte bir klasörle: yeni ortam dosyası eklenince yeni takma ad çıkar, mevcut takma adlar değişmez, kısa ad yalnızca tam sözcükte eşleşir, `anonim: hayir` dosyası dışarıda kalır; (2) gerçek `codease-platform` klasörü varsa (yoksa atlanır) bütün ortam adlarının üç aracın çıktısında ve sistem isteminde hiç geçmediğini doğrulayan bir sızıntı testi.

**Sınırlar (bilinçli):** otomatik değiştirme kapsamlıdır ama kusursuz değildir; başlıkta ya da ek ad satırında bulunmayan bir unvan, kişi adı ya da yazım hatası sızabilir. Bunlar sızıntı testiyle ve PR incelemesiyle yakalanır; repo kuralı (gizli değer ve kişi verisi hiçbir dosyaya girmez) aynen geçerlidir.

## Bilginin yapısı (repo incelemesinden)

- `ornekler/` düz bir klasördür: süreç başına bir `.md` dosyası (`ariza.md`, `satin-alma.md` …; 30 dosya ve bir `README.md`, ~1300 script). Her dosya `# Örnek kodlar: <süreç>` başlığıyla başlar, ardından `Havuzlar`, `Ekranlar`, `Şemalar/tablolar` satırları gelir; scriptler `## Pool:<havuz> › Task:<görev> › Action:<aksiyon> — <ScriptTürü>` başlığı altında ```js blokları halindedir. `find_examples` bu başlıkları parçalama ve eşleşme birimi olarak kullanır.
- `ortamlar/*.md` ve `referans/*.md` düz markdown, `#`–`###` başlıklarıyla bölünmüştür (`knowledgeSections` bunları zaten ayırır).
- Repo kuralı: gerçek apiKey, token, şifre, subscription key ve müşteri kişi verisi hiçbir dosyaya girmez; `ornekler/` maskelidir (`***`). `ortamlar/` da aynı kurala tabidir ama müşteri adı, süreç yapısı ve iş kuralı içerir; karar gereği bunlar tüm tenant'lara açıktır.

## Yapıcıya bırakılan / benim kararlarım

- **Arama (benim kararım):** İlk sürüm basit terim sayımı; başlık ve dosya adı eşleşmesi gövdeden daha ağır sayılır. Dizin, klasörün değişiklik zamanı değiştiğinde yeniden kurulan bellek içi bir yapıdır; `git pull` bir sonraki çağrıda görünür, her çağrıda 1,9 MB okunmaz. Başarı ölçütü: "masraf formunda çoklu KDV" gibi bir sorgu ilgili örnek dosyalarını ilk 5 içinde getirmeli (testte sabit örneklerle doğrulanır).
- **`SKILL.md` (benim kararım):** Küçültülmez, bugünkü gibi sistem istemine girer.
- **Ayar anahtarı (benim kararım):** `platformKnowledgePath` adı korunur; dosya ya da klasör gösterebilir (dosyaysa klasörü kök alınır). Web asistanı ayarı `settings.json`'dan, stdio sunucusu `Context.knowledgePath` üzerinden alır (mevcut yol); ikisi de aynı çözümleyiciyi kullanır.
- **`platform_knowledge` sözleşmesi (benim kararım):** Başlıksız çağrı bugünkü gibi başlık listesini döndürür; başlıklar `dosya › başlık` biçimiyle ön eklenir, `SKILL.md` başlıkları eskisi gibi ön eksiz kalır, böylece mevcut `section` çağrıları ve testler bozulmaz.
- **Araç kaydı:** Üç araç da `info-tools.ts` içinde, mevcut `READ_ONLY` ek açıklamasıyla kaydedilir; bu dosya iki giriş noktasının ortak çekirdeğidir, ayrıca bir kayıt gerekmez. Mevcut `entry-points` ve `tool-registry` testleri araç sayısı beklentisi için güncellenir.
- **Semboller:** Bilgi klasörünün içinde kalan sembolik bağlar kabul edilir, dışına çıkanlar reddedilir.
- `find_examples` çıktı biçimi ve parça uzunluğu; önbellek süresi; sunucuda güncelleme yöntemi (elle ya da zamanlanmış `git pull`) yapıcıya bırakılır.
- Anonimleştirme sonrası da `ortamlar/` iş kuralları (süreç yapısı, tablo adları) tüm tenant'lara açıktır; bu karar gereğidir. Bir müşteri için kabul edilemez olursa tenant ayrımı ayrı iş olarak eklenir.

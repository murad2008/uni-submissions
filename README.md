# Universitet Təqdimat / Referat Yükləmə Sistemi

Universitet üçün sadə full-stack veb tətbiq: **Supabase PostgreSQL** (məlumatlar) + **Cloudflare R2** (fayllar) + **Render** (server). Tələbələr admin tərəfindən ağ siyahıya əlavə edildikdən sonra öz fənləri üzrə Word və Slayd fayllarını yükləyə bilirlər.

## Xüsusiyyətlər

- **Ağ siyahı (whitelist) giriş:** Yalnız adminin əlavə etdiyi tələbələr (Ad, Soyad, FİN) daxil ola bilir.
- **Yarımqrup:** Hər tələbəyə yarımqrup (`group_name`) təyin oluna bilər; monitorinq, filtr və yarımqrup ZIP endirməsində istifadə olunur.
- **Ulduz sistemi:** Admin tələbələri ulduzlayaraq qoruya bilər. "Ulduzlanmamışları sil" düyməsi yalnız ulduzlanmamış tələbələri (və onların fayllarını) silir.
- **FİN təhlükəsizliyi:** FİN kod bazada açıq saxlanılmır, `bcryptjs` ilə hash edilir.
- **Fənnlər, deadline və formatlar:** Hər fənn üçün son yükləmə tarixi (`deadline_at`) və Word/Slayd üçün icazəli formatlar təyin edilir. Deadline bitdikdə tələbə tərəfində yükləmə/silmə bağlanır.
- **Yükləmə:** Hər tələbə hər fənn üzrə 1 Word sənədi və 1 Slayd yükləyə bilir (fayl ölçüsü limiti yoxdur; ümumi 10 GB kvota var).
- **Əvəzləmə/Silmə:** Tələbə öz faylını yenisi ilə əvəz edə və ya silə bilər (köhnə obyekt R2-dən silinir).
- **Admin panel:**
  - Yaddaş göstəricisi: istifadə olunan / qalıq (**10 GB** limit, **100 MB** qaldıqda yükləmə dayanır)
  - Fənn üzrə statistika, hər tələbə üçün `2/2`, `1/2`, `0/2` statusu və fayl detalları
  - Sürətli filtr: ad/soyad, fənn, yarımqrup, yüklənmə tarixi
  - Fənni, **seçilmiş yarımqrupu** və ya bütün fənləri ZIP olaraq endirmək (`Fənn_Adı/Ad_Soyad/fayl`)
  - Tək fayl, fənn faylları və bütün faylları silmək
  - **Sağdan açılan idarəetmə paneli (drawer)**, 6 tab:
    1. **Monitorinq:** fənn + yarımqrup üzrə kim yükləyib (yaşıl + tarix) / kim yükləməyib (qırmızı "Gözlənilir"); "Yükləməyənlərin adlarını kopyala"
    2. **Tələbələr:** ağ siyahıda əlavə/redaktə/sil/ulduzlama + toplu əlavə
    3. **Fənlər:** deadline və icazəli fayl formatlarının fənn üzrə tənzimlənməsi
    4. **Yaddaş:** R2 + Supabase statusu, fənn üzrə həcm, təsdiqlə R2 və DB-dən sinxron təmizləmə
    5. **Mövzular:** referat mövzularını `.docx` (`mammoth`), şəkil (`tesseract.js` OCR) və ya yapışdırılmış mətndən avtomatik oxuma; önizləmə/redaktə/təsdiq; kim hansı mövzunu seçib (Ad, Soyad, FİN, tarix); "Seçimi ləğv et (Boşalt)"
    6. **Tarixçə:** kimin nəyi nə vaxt yüklədiyi/əvəz etdiyi/sildiyi və mövzu seçimləri (audit log)
- **Referat mövzuları (1 tələbə = 1 mövzu):** Girişdən sonra **Referat seçimi** və **Fayl yükləmə** panelləri ayrı tablarda açılır. Tələbə boş mövzuları görür, tutulmuşlar "Tutulub" kimi disabled olur; seçim təsdiqləndikdən sonra "Sizin seçdiyiniz referat: #X - ..." göstərilir və **"Seçimi dəyiş"** (`POST /api/topics/reset`) ilə seçim ləğv edilib başqa mövzu götürülə bilər. `POST /api/topics/select` şərti `UPDATE ... WHERE selected_by_fin IS NULL` + `UNIQUE (subject, selected_by_fin)` ilə eyni saniyədə gələn sorğularda race condition-dan qorunur.
- **Fayl saxlanması:** Bütün fayllar **Cloudflare R2** bucket-ində saxlanılır (server diskində yoxdur); meta məlumatlar Supabase PostgreSQL-də qalır.

## Texnologiyalar

- Frontend: HTML, CSS, Vanilla JavaScript
- Backend: Node.js, Express.js
- Verilənlər bazası: Supabase PostgreSQL (`pg`)
- Fayl anbarı: Cloudflare R2 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`)
- Paketlər: `express`, `cors`, `pg`, `multer`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `archiver`, `bcryptjs`, `dotenv`, `mammoth`, `tesseract.js`

## Qovluq strukturu

```text
/
├── server.js                 # Backend API, R2, static serving, ZIP
├── topicParser.js            # .docx / OCR / mətn mövzu oxuyucusu
├── package.json              # Asılılıqlar və start skripti
├── schema.sql                # Əsas PostgreSQL cədvəlləri
├── schema_admin_features.sql # Admin paneli üçün əlavə SQL (migrasiya)
├── schema_referat_topics.sql # Referat mövzuları cədvəli (SQL)
├── .env.example              # Mühit dəyişənləri nümunəsi
├── .gitignore
├── README.md
└── public/                   # Frontend
    ├── index.html            # Tələbə giriş / yükləmə səhifəsi
    ├── admin.html            # Admin panel + sağ drawer
    ├── style.css             # Ümumi stillər
    ├── app.js                # Tələbə tərəfi məntiqi
    └── admin.js              # Admin tərəfi məntiqi
```

## 1) Supabase PostgreSQL qurulumu

1. [https://supabase.com](https://supabase.com) üzərindən layihə yaradın.
2. **SQL Editor** bölməsində `schema.sql` faylının məzmununu çalışdırın (`students`, `subjects`, `submissions`).
3. Admin panelinin əlavə funksiyaları üçün `schema_admin_features.sql` faylını da çalışdırın:
   - `students.group_name`
   - `subjects.deadline_at`, `subjects.allowed_word_ext`, `subjects.allowed_slide_ext`
   - `audit_logs` cədvəli və indeksləri
   - *Qeyd:* Server hər dəfə başlayanda bu migrasiyaları idempotent şəkildə özü də tətbiq edir; SQL faylını əl ilə çalışdırmaq da təhlükəsizdir.
4. Referat mövzuları üçün `schema_referat_topics.sql` faylını çalışdırın (`referat_topics` cədvəli, `UNIQUE (subject, topic_number)` və `UNIQUE (subject, selected_by_fin)` məhdudiyyətləri, indekslər). Server bunu da avtomatik tətbiq edir.
5. **Settings → Database → Connection string (URI)** dəyərini `DATABASE_URL` kimi götürün.

## 2) Cloudflare R2 qurulumu

1. Cloudflare Dashboard → **R2 Object Storage** → **Create bucket** (məs. `submissions`).
2. **Manage R2 API Tokens** → **Create API Token** (Object Read & Write, yalnız bu bucket üçün).
3. Aşağıdakı dəyərləri `.env` / Render Environment Variables-a yazın:
   - `R2_ENDPOINT` = `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
   - `R2_ACCESS_KEY_ID`
   - `R2_SECRET_ACCESS_KEY`
   - `R2_BUCKET_NAME` = bucket adı
   - Region R2 üçün həmişə `auto` istifadə olunur.

> Əvvəllər Supabase Storage-də saxlanılan faylların obyekt açarları (`submissions.storage_path`) dəyişməyib; köhnə faylların R2 bucket-ə köçürülməsi əməliyyat məsələsidir.

## 3) Lokal işə salma

### Tələblər
- Node.js 18+ (tövsiyə: 20+)

### Addımlar
```bash
npm install
cp .env.example .env
```

`.env` faylını doldurun:

```env
PORT=3000
ADMIN_PASSWORD=guclu_sifre_yazin
DATABASE_URL=postgresql://... (Supabase connection string)
R2_ENDPOINT=https://YOUR_ACCOUNT_ID.r2.cloudflarestorage.com
R2_ACCESS_KEY_ID=YOUR_R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY=YOUR_R2_SECRET_ACCESS_KEY
R2_BUCKET_NAME=submissions
SESSION_SECRET=uzun_ve_taxtilim_olmayan_bir_secret
```

> ⚠️ `.env` faylı `.gitignore`-dadır və GitHub-a yüklənmir. `SESSION_SECRET` tələbə sessiyalarını imzalamaq üçün istifadə olunur; təyin edilməsə server başladıqda müvəqqəti açar yaradır.

Sonra:
```bash
npm start
```

Brauzerdə:
- Tələbə səhifəsi: `http://localhost:3000/`
- Admin panel: `http://localhost:3000/admin.html`

## 4) Render-ə deploy

1. Layihəni GitHub repoya yükləyin (`.env` yüklənməməlidir).
2. Render-də **New + → Web Service** seçin və reponu bağlayın.
3. Ayarlar: **Runtime:** Node, **Build Command:** `npm install`, **Start Command:** `npm start`.
4. **Environment Variables** bölməsinə əlavə edin:
   - `ADMIN_PASSWORD`, `DATABASE_URL`, `SESSION_SECRET`
   - `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`
   - (`PORT` Render tərəfindən avtomatik verilir)
5. Deploy edin.

### Dəyişiklikdən sonra Render-i yeniləmək

```bash
npm test
git add .
git commit -m "Update app"
git push origin master
```

Sonra Render Dashboard → **Manual Deploy → Deploy latest commit** (Auto Deploy açıqdırsa push kifayətdir).
`https://<service>.onrender.com/api/health` → `{"ok":true}` qaytarmalıdır. Brauzerdə `Ctrl+Shift+R` ilə yeniləyin.

## 5) İstifadə qaydası

### Admin
1. `/admin.html` səhifəsinə keçin və `ADMIN_PASSWORD` ilə daxil olun.
2. **Tələbələrin idarəsi** və ya sağ kənardakı **İdarəetmə → Tələbələr** bölməsində tələbələri əlavə edin:
   - Tək-tək: Ad, Soyad, FİN, (istəyə bağlı) Yarımqrup
   - Toplu: hər sətirdə `Ad Soyad FİN [Yarımqrup]`, ulduz üçün sətrin əvvəlinə `*`
3. **Fənnlərin idarəsi** və ya **İdarəetmə → Fənlər** bölməsində fənn yaradın, deadline və icazəli formatları təyin edin.
4. Fənnə klikləyərək statusu görün; sürətli filtr və **Yarımqrup ZIP** ilə yalnız seçilmiş qrupu endirin.
5. Saytın **sağ kənarındakı «İdarəetmə» tutacağına** basın — **«Əlavə alətlər»** pəncərəsi açılır. İstədiyiniz bölməyə (Monitorinq, Tələbələr, Fənlər, Yaddaş, **Mövzular**, Tarixçə) basdıqda birbaşa həmin bölmənin **tam səhifə** görünüşünə keçir (`#topics` və s.); üst paneldəki **«Referat mövzuları»** düyməsi isə birbaşa Mövzular səhifəsinə aparır.
6. **Mövzular** tabında fənn seçib nömrələnmiş mövzuları olan `.docx` və ya şəkil yükləyin (OCR), yaxud mətni yapışdırıb **"Mətndən oxu"** düyməsinə basın. Siyahını yoxlayıb düzəldin və **"Siyahını Yadda Saxla"** ilə Supabase-ə yazın. Aşağıda hər mövzunu kimin seçdiyini görə və **"Seçimi ləğv et (Boşalt)"** ilə boşalda bilərsiniz.

### Tələbə
1. `/` səhifəsində Ad, Soyad, FİN ilə daxil olun; **Referat seçimi** / **Fayl yükləmə** tabları dərhal görünür.
2. **Referat seçimi** tabında fənni seçib boş mövzulardan birini seçin və **"Seçimi təsdiqlə"** düyməsinə basın. Tutulmuş mövzular seçilməzdir; yanlış seçimsə **"Seçimi dəyiş"** ilə ləğv edib başqa mövzu seçə bilərsiniz.
3. **Fayl yükləmə** tabında həmin fənn üçün icazəli formatlarda Word və/və ya Slayd faylını yükləyin; lazım olduqda əvəz edin və ya silin (deadline keçibsə yükləmə bağlı görünür). Tablar arasında fənn modalının içindən də keçid edə bilərsiniz.

## Qeydlər və məhdudiyyətlər

- Ümumi yaddaş kvotası **10 GB**-dır. Qalıq yer **100 MB** və ya daha az olduqda `POST /api/submissions` server tərəfdə `403` ilə bloklanır.
- Defolt formatlar: Word üçün `.doc,.docx,.pdf`, Slayd üçün `.ppt,.pptx,.pdf`; hər fənn üçün ayrıca dəyişdirilə bilər. Ayrı-ayrı fayl ölçüsü limiti yoxdur.
- OCR üçün `tesseract.js` ilk işə salınmada dil məlumatlarını internetdən endirir (`OCR_LANG` ilə dəyişilə bilər, defolt `eng+aze`); internet olmadıqda əl ilə mətn yapışdırmaqdan istifadə edin.
- Mövzu seçimi üçün `selected_by_fin` sütununda tələbənin normallaşdırılmış FİN kodu saxlanılır (admin monitorinqdə göstərmək üçün); `students.fin_hash` dəyişməyib. Tələbə tokeni FİN-i HMAC imzası ilə daşıyır, ona görə bu yeniləmədən əvvəl daxil olmuş tələbələr mövzu seçmək üçün bir dəfə yenidən daxil olmalıdırlar.
- Bu layihə kiçik universitet istifadəsi üçün sadə həll kimi nəzərdə tutulub.
- Render pulsuz planında servis fəaliyyətsizlikdən sonra "sleep" ola bilər.

## Təhlükəsizlik qeydləri

- `ADMIN_PASSWORD` güclü seçin; bütün yeni admin API-ləri `requireAdmin` (`x-admin-password`) ilə qorunur.
- R2 açarları yalnız serverdə saxlanılmalıdır; fayllar admin endirmələrində qısa ömürlü signed URL ilə verilir.
- FİN kodlar bazada bcrypt hash kimi saxlanılır.
- Tələbə sessiyaları **HMAC ilə imzalanmış, 30 gün keçərli token** ilə işləyir.
- Giriş və admin şifrəsi üçün **rate-limit** var (15 dəqiqədə 5 uğursuz cəhddən sonra `429`).
- Bütün SQL sorğuları **parametrli** yazılıb; `:id` parametrləri UUID ilə yoxlanılır, uzunluq limitləri tətbiq olunur.

## Lisenziya

Daxili/universitet istifadəsi üçün.

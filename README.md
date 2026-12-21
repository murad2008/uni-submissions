# Universitet Təqdimat / Referat Yükləmə Sistemi

Universitet üçün sadə, təmiz və pulsuz (Render + Supabase) full-stack veb tətbiq. Tələbələr admin tərəfindən ağ siyahıya əlavə edildikdən sonra öz fənləri üzrə Word və Slayd fayllarını yükləyə bilirlər. Admin paneldən yükləmələri izləmək, ZIP kimi endirmək və idarə etmək mümkündür.

## Xüsusiyyətlər

- **Ağ siyahı (whitelist) giriş:** Yalnız adminin əlavə etdiyi tələbələr (Ad, Soyad, FİN) daxil ola bilir.
- **Ulduz sistemi:** Admin tələbələri ulduzlayaraq qoruya bilər. “Ulduzlanmamışları sil” düyməsi yalnız ulduzlanmamış tələbələri (və onların fayllarını) silir; ulduzlananlar qalır. Toplu əlavədə sətir əvvəlinə `*` qoymaq olar.
- **FİN təhlükəsizliyi:** FİN kod bazada açıq saxlanılmır, `bcryptjs` ilə hash edilir.
- **Fənnlər:** Admin fənn yarada, adı dəyişə və silə bilir.
- **Yükləmə:** Hər tələbə hər fənn üzrə 1 Word sənədi (`.doc/.docx/.pdf`) və 1 Slayd (`.ppt/.pptx/.pdf`) yükləyə bilir (fayl ölçüsü limiti yoxdur; ümumi yaddaş kvotası tətbiq olunur).
- **Əvəzləmə/Silmə:** Tələbə öz faylını yenisi ilə əvəz edə və ya silə bilər (köhnə fayl Storage-dən silinir).
- **Admin panel:**
  - Yaddaş göstəricisi: istifadə olunan / qalıq (1 GB limitə görə)
  - Fənn üzrə statistika: neçə tələbə yükləyib, cəmi neçə sənəd
  - Hər tələbə üçün `2/2`, `1/2`, `0/2` statusu və fayl detalları
  - Fənni və ya bütün fənləri ZIP olaraq endirmək (`Fənn_Adı/Ad_Soyad/fayl`)
  - Tək fayl, fənn faylları və bütün faylları silmək
- **Fayl saxlanması:** Bütün fayllar yalnız Supabase Storage-də saxlanılır (server diskində saxlanılmır).

## Texnologiyalar

- Frontend: HTML, CSS, Vanilla JavaScript
- Backend: Node.js, Express.js
- Verilənlər bazası: Supabase PostgreSQL
- Fayl anbarı: Supabase Storage
- Paketlər: `express`, `cors`, `pg`, `multer`, `@supabase/supabase-js`, `archiver`, `bcryptjs`, `dotenv`

## Qovluq strukturu

```text
/
├── server.js          # Backend API, static serving, ZIP
├── package.json       # Asılılıqlar və start skripti
├── schema.sql         # PostgreSQL cədvəlləri
├── .env.example       # Mühit dəyişənləri nümunəsi
├── .gitignore
├── README.md
└── public/            # Frontend
    ├── index.html     # Tələbə giriş / yükləmə səhifəsi
    ├── admin.html     # Admin panel
    ├── style.css      # Ümumi stillər
    ├── app.js         # Tələbə tərəfi məntiqi
    └── admin.js       # Admin tərəfi məntiqi
```

## 1) Supabase qurulumu

### 1.1 Layihə yaradın
1. [https://supabase.com](https://supabase.com) üzərindən layihə yaradın.
2. Layihənin **Project URL** və **API keys** dəyərlərini götürün.

### 1.2 Verilənlər bazası (schema)
1. Supabase Dashboard → **SQL Editor** bölməsinə keçin.
2. Bu repodakı `schema.sql` faylının məzmununu yapışdırın və çalışdırın.
3. Bu, `students`, `subjects`, `submissions` cədvəllərini yaradacaq.

### 1.3 Storage bucket
1. Supabase Dashboard → **Storage** bölməsinə keçin.
2. `submissions` adlı bucket yaradın (private saxlayın).
   - Qeyd: Server başladıqda service role key ilə bucket-i avtomatik yaratmağa da cəhd edir, amma əl ilə yaratmaq daha etibarlıdır.

### 1.4 Açarları götürün
Supabase Dashboard-dan bunları alın:
- **Project URL** → `SUPABASE_URL`
- **service_role key** (secret) → `SUPABASE_SERVICE_ROLE_KEY`
- **Database connection string (URI)** → `DATABASE_URL`

> ⚠️ `service_role` açarını heç vaxt frontend-ə qoymayın. Yalnız server `.env` içində saxlanmalıdır.

## 2) Lokal işə salma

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
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_KEY
SUPABASE_BUCKET=submissions
SESSION_SECRET=uzun_ve_taxtilim_olmayan_bir_secret
```

> `SESSION_SECRET` tələbə sessiyalarını imzalamaq üçün istifadə olunur. Render-ə env variable olaraq əlavə edilməlidir. Lokal `.env`-də avtomatik random dəyər yaradılıb.

Sonra:
```bash
npm start
```

Brauzerdə açın:
- Tələbə səhifəsi: `http://localhost:3000/`
- Admin panel: `http://localhost:3000/admin.html`

## 3) Render-ə deploy

1. Layihəni GitHub repoya yükləyin.
2. Render-də **New + → Web Service** seçin.
3. GitHub reposunu bağlayın.
4. Ayarlar:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. **Environment Variables** bölməsinə `.env` dəyərlərini əlavə edin:
   - `ADMIN_PASSWORD`
   - `DATABASE_URL`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `SUPABASE_BUCKET` = `submissions`
   - `SESSION_SECRET` (uzun random dəyər; `.env`-də hazır var)
   - (`PORT` Render tərəfindən avtomatik verilir; server onu oxuyur)
6. Deploy edin.

### Dəyişiklikdən sonra Render-i yeniləmək

Kod dəyişdirildikdən sonra Render avtomatik yenilənmir (Auto Deploy açıq deyilsə):

```bash
npm test          # qısa yoxlama (Azərbaycan hərfləri, storage açarı, ZIP başlığı)
git add .
git commit -m "Fix Azerbaijani filenames"
git push origin master
```

Sonra Render Dashboard → xidmətiniz → **Manual Deploy → Deploy latest commit**
(və ya **Settings → Build & Deploy → Auto Deploy** açıqdırsa, push kifayətdir).
Deploy bitdikdən sonra `https://<service>.onrender.com/api/health` açılmalı və
`{"ok":true}` qaytarmalıdır. Brauzerdə səhifəni `Ctrl+Shift+R` ilə yeniləyin
(statik fayllar cache-də qala bilər). Köhnə sessiya token-i localStorage-də
saxlanılır, yenidən giriş tələb olunmur.

## 4) İstifadə qaydası

### Admin
1. `/admin.html` səhifəsinə keçin və `.env`-dəki `ADMIN_PASSWORD` ilə daxil olun.
2. **Ağ siyahı** bölməsində tələbələri əlavə edin:
   - Tək-tək: Ad, Soyad, FİN
   - Toplu: hər sətirdə `Ad Soyad FİN`
3. **Fənnlər** bölməsində fənnləri yaradın.
4. Fənnə klikləyərək kimlərin yüklədiyini (`2/2`, `1/2`, `0/2`) görün.
5. Lazım olduqda faylları tək-tək, fənn üzrə və ya hamısını silin.
6. Fənni və ya bütün fənləri ZIP kimi endirin.

### Tələbə
1. `/` səhifəsində Ad, Soyad, FİN ilə daxil olun.
2. Fənni seçin.
3. Word və/və ya Slayd faylını yükləyin.
4. Lazım olduqda faylı dəyişin (replace) və ya silin.

## Qeydlər və məhdudiyyətlər

- Yaddaş limiti 10 GB olaraq konfiqurasiya edilib. Limitə 100 MB və ya daha az qaldıqda yükləmə sistemi dayandırılır (server tərəfdə bloklanır). Admin paneldəki sayğac bu limitə görə göstərilir.
- Word sahəsində `.doc/.docx/.pdf`, Slayd sahəsində `.ppt/.pptx/.pdf` qəbul edilir. Ayrı-ayrı fayl ölçüsü limiti yoxdur (yalnız ümumi 10 GB kvotası).
- Bu layihə kiçik universitet istifadəsi üçün sadə həll kimi nəzərdə tutulub.
- Render pulsuz planında servis müəyyən fəaliyyətsizlikdən sonra "sleep" ola bilər (ilk sorğu bir az gecikə bilər).

## Təhlükəsizlik qeydləri

- `ADMIN_PASSWORD` güclü seçin.
- `SUPABASE_SERVICE_ROLE_KEY` yalnız serverdə saxlanılmalıdır.
- FİN kodlar bazada bcrypt hash kimi saxlanılır.
- Fayllar Supabase Storage-də private bucket-də saxlanılır; admin endirmələri signed URL ilə verilir.
- Tələbə sessiyaları **HMAC ilə imzalanmış, 30 gün keçərli token** ilə işləyir; çılpaq UUID kifayət etmir.
- Giriş və admin şifrəsi üçün **rate-limit** var: eyni IP / identitet üçün 15 dəqiqədə 5 uğursuz cəhddən sonra `429` qaytarılır.
- Bütün SQL sorğuları **parametrli** (`$1`, `$2`, ...) yazılıb; müştəri dəyərləri SQL mətninə birləşdirilmir. `:id` parametrləri UUID ilə yoxlanılır, uzunluq limitləri tətbiq olunur.

## Lisenziya

Daxili/universitet istifadəsi üçün.
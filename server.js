/**
 * Uni Submissions - Express server
 * - Serves static frontend from /public
 * - JSON API for students, subjects, submissions
 * - Files are stored ONLY in Cloudflare R2 (S3-compatible, no local disk storage)
 * - PostgreSQL (Supabase) is used for metadata
 */
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const archiver = require('archiver');
const { parseNumberedTopics, extractTextFromTopicFile } = require('./topicParser');
const { Pool } = require('pg');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectsCommand, HeadBucketCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

// Render/Proxy arxasında req.ip-nin düzgün olması üçün
app.set('trust proxy', 1);

// ---------- Config ----------
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// Signed student sessions. In production this MUST come from .env / Render env vars.
let SESSION_SECRET = process.env.SESSION_SECRET || '';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 gun
const DATABASE_URL = process.env.DATABASE_URL || '';

// Cloudflare R2 (S3-compatible) storage
const R2_ENDPOINT = (process.env.R2_ENDPOINT || '').trim().replace(/\/+$/, '');
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || '';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || '';
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME || 'submissions';

const TOTAL_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const UPLOAD_FREEZE_REMAINING_BYTES = 100 * 1024 * 1024; // limitə 100 MB qaldıqda yükləmə dayanır

const WORD_EXT = new Set(['.doc', '.docx', '.pdf']);
const SLIDE_EXT = new Set(['.ppt', '.pptx', '.pdf']);
const DEFAULT_WORD_EXT = '.doc,.docx,.pdf';
const DEFAULT_SLIDE_EXT = '.ppt,.pptx,.pdf';

function normalizeGroup(str) {
  return String(str || '').trim().replace(/\s+/g, ' ').slice(0, 80) || null;
}

function parseAllowedExt(value, fallback) {
  const raw = String(value || '').trim();
  if (!raw) return new Set(fallback);
  const set = new Set();
  for (const part of raw.split(',')) {
    let ext = part.trim().toLowerCase();
    if (!ext) continue;
    if (!ext.startsWith('.')) ext = '.' + ext;
    if (/^\.[a-z0-9]{1,10}$/.test(ext)) set.add(ext);
  }
  return set.size ? set : new Set(fallback);
}

function allowedExtFor(subject, fileType) {
  if (fileType === 'word') {
    return parseAllowedExt(subject?.allowed_word_ext || subject?.allowedWordExt, DEFAULT_WORD_EXT);
  }
  return parseAllowedExt(subject?.allowed_slide_ext || subject?.allowedSlideExt, DEFAULT_SLIDE_EXT);
}

function isSubjectLocked(subject) {
  if (!subject || !subject.deadline_at) return false;
  const t = Date.parse(subject.deadline_at);
  return Number.isFinite(t) && Date.now() > t;
}

function getExt(name) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i).toLowerCase() : '';
}

function sanitizeName(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N} _.-]/gu, '') // keep letters/numbers/space/_/./-
    .replace(/\s/g, '_');
}

function normalizePerson(str) {
  return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeFin(str) {
  return String(str || '').trim().toLowerCase();
}

// Müştəridən gələn ID-lər yalnız UUID olmalıdır. Bu, DB-yə düşməzdən
// əvvəl yanlış/subhəli dəyərləri kəsir (SQL parametrləşdirmə ilə birlikdə).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuid(value) {
  return UUID_RE.test(String(value || ''));
}
function validText(value, max = 200) {
  const s = String(value || '').trim();
  return s.length > 0 && s.length <= max ? s : null;
}

// Busboy 0.x (used by multer 1.x) decodes multipart filename bytes as latin1,
// while browsers send UTF-8. "təpsırıq.docx" therefore arrives as
// "tapAYA�rA�q.docx". Convert the latin1 code points back to bytes and decode
// them as UTF-8 so both the stored name and the storage key are correct.
function fixFilenameEncoding(name) {
  const raw = String(name || '');
  if (!raw) return raw;

  // Code points above U+00FF mean the value is already proper UTF-8.
  let latin1Only = true;
  for (const ch of raw) {
    if (ch.codePointAt(0) > 0xff) {
      latin1Only = false;
      break;
    }
  }
  if (!latin1Only) return raw;

  const decoded = Buffer.from(Array.from(raw, (ch) => ch.codePointAt(0))).toString('utf8');
  // Only accept clean round-trips. Genuine latin1 names (e.g. "cafe")
  // decode with U+FFFD or control chars, so we keep them unchanged.
  if (decoded === raw || decoded.includes('\uFFFD') || /[\u0000-\u001f\u007f-\u009f]/u.test(decoded)) {
    return raw;
  }
  return decoded;
}

const AZ_TRANSLIT = {
  'ə': 'e', 'Ə': 'E', 'ı': 'i', 'İ': 'I', 'ş': 's', 'Ş': 'S',
  'ğ': 'g', 'Ğ': 'G', 'ö': 'o', 'Ö': 'O', 'ü': 'u', 'Ü': 'U', 'ç': 'c', 'Ç': 'C',
};

// Storage object keys and header filenames stay plain ASCII: Supabase rejects
// exotic characters and Node rejects non-latin1 header values (ERR_INVALID_CHAR).
function storageSafeName(name) {
  const replaced = Array.from(String(name || ''), (ch) => AZ_TRANSLIT[ch] || ch).join('');
  return replaced
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
}

function safeFileName(name) {
  const fixed = fixFilenameEncoding(name);
  const dot = fixed.lastIndexOf('.');
  let ext = dot >= 0 ? fixed.slice(dot).toLowerCase() : '';
  if (!/^\.[a-z0-9]{1,10}$/.test(ext)) ext = '';
  const base = dot >= 0 ? fixed.slice(0, dot) : fixed;
  const cleanBase = storageSafeName(path.basename(base)) || 'file';
  return cleanBase + ext;
}

// RFC 6266: ASCII fallback + UTF-8 encoded display filename.
function contentDisposition(displayName) {
  const name = String(displayName || 'download');
  const ascii = storageSafeName(path.basename(name)) || 'download';
  const encoded = encodeURIComponent(name)
    .replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// ---------- Signed student session tokens ----------
function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function signStudentToken(studentId, finNorm = '') {
  const payload = { sub: String(studentId), fin: normalizeFin(finNorm), exp: Date.now() + SESSION_TTL_MS };
  const body = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyStudentToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.sub || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function timingSafeEqualText(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------- Brute-force protection (in-memory, per process) ----------
const RATE_WINDOW_MS = 15 * 60 * 1000;
const attemptStore = new Map();

function clientIp(req) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function rateEntry(key, now) {
  let e = attemptStore.get(key);
  if (!e || now - e.firstAt > RATE_WINDOW_MS) {
    e = { count: 0, firstAt: now, blockedUntil: 0 };
    attemptStore.set(key, e);
  }
  return e;
}

// maxIp = limit for the whole IP, maxIdentity = limit for specific login identity
function loginLimiter(type, identityFn, maxIdentity, maxIp) {
  return (req, res, next) => {
    const now = Date.now();
    const ip = clientIp(req);
    const identity = identityFn(req);
    const keys = [`${type}:ip:${ip}`, `${type}:id:${identity}`];
    const maxima = [maxIp, maxIdentity];
    const entries = keys.map((k) => rateEntry(k, now));

    let retry = 0;
    entries.forEach((e) => {
      if (e.blockedUntil > now) retry = Math.max(retry, Math.ceil((e.blockedUntil - now) / 1000));
    });
    if (retry > 0) {
      res.set('Retry-After', String(retry));
      return res.status(429).json({ error: `Çox sayda uğursuz cəhd. ${retry} saniyə sonra yenidən cəhd edin.` });
    }

    req.rateState = { keys, entries, maxima, now };
    next();
  };
}

function markFailure(req) {
  const st = req.rateState;
  if (!st) return;
  st.entries.forEach((e, i) => {
    e.count++;
    if (e.count >= st.maxima[i]) e.blockedUntil = st.now + RATE_WINDOW_MS;
  });
}

function markSuccess(req) {
  if (!req.rateState) return;
  req.rateState.keys.forEach((k) => attemptStore.delete(k));
}

// Periodically forget expired keys so the map doesn't grow forever
setInterval(() => {
  const now = Date.now();
  for (const [k, e] of attemptStore.entries()) {
    if (now - e.firstAt > RATE_WINDOW_MS && e.blockedUntil <= now) attemptStore.delete(k);
  }
}, 5 * 60 * 1000).unref();

// ---------- Clients ----------
const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes('supabase') ? { rejectUnauthorized: false } : undefined,
    })
  : null;

const r2 = (R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY)
  ? new S3Client({
      region: 'auto',
      endpoint: R2_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
      },
    })
  : null;

// ---------- Middleware ----------
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Bütün /:id parametrləri üçün UUID yoxlaması (SQL injection tokenizer-ə belə düşməz)
app.param('id', (req, res, next, value) => {
  if (!isUuid(value)) return res.status(400).json({ error: 'Yanlış ID formatı.' });
  next();
});

// Simple admin auth via header x-admin-password
function requireAdmin(req, res, next) {
  const pass = req.header('x-admin-password');
  if (!ADMIN_PASSWORD) {
    return res.status(500).json({ error: 'ADMIN_PASSWORD serverdə təyin edilməyib.' });
  }
  if (!pass || !timingSafeEqualText(pass, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Admin şifrəsi yanlışdır.' });
  }
  next();
}

// Multer memory storage (we upload buffer directly to R2). No per-file size cap.
const upload = multer({
  storage: multer.memoryStorage(),
});

// Separate multer instance only for the admin "parse topics" endpoint (does not affect uploads above)
const topicParseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// ---------- Helpers ----------
async function db(query, params) {
  if (!pool) {
    const err = new Error('DATABASE_URL konfiqurasiya edilməyib. Layihə qovluğundakı .env faylını doldurun (Supabase PostgreSQL).');
    err.status = 503;
    throw err;
  }
  const client = await pool.connect();
  try {
    return await client.query(query, params);
  } finally {
    client.release();
  }
}

async function writeAuditLog({ action, actorRole, actorName, studentId = null, subjectId = null, submissionId = null, fileType = null, fileName = null, details = null }) {
  try {
    await db(
      `INSERT INTO audit_logs (action, actor_role, actor_name, student_id, subject_id, submission_id, file_type, file_name, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [action, actorRole, actorName || null, studentId, subjectId, submissionId, fileType, fileName || null, details || null]
    );
  } catch (e) {
    console.warn('Audit log yazılmadı:', e.message);
  }
}

async function ensureBucketExists() {
  if (!r2) { console.warn('R2 konfiqurasiya edilməyib, bucket yoxlaması oturuldu.'); return; }
  try {
    await r2.send(new HeadBucketCommand({ Bucket: R2_BUCKET_NAME }));
    console.log(`R2 bucket əlcatandır: ${R2_BUCKET_NAME}`);
  } catch (e) {
    console.warn(`R2 bucket yoxlanmadı (${R2_BUCKET_NAME}):`, e.message || e);
  }
}

async function getStudentByIdentity(firstName, lastName, fin) {
  const fn = normalizePerson(firstName);
  const ln = normalizePerson(lastName);
  const finNorm = normalizeFin(fin);
  if (!fn || !ln || !finNorm) return null;

  // Fetch candidates by normalized name (small table) then bcrypt compare FIN
  const { rows } = await db(
    `SELECT id, first_name, last_name, fin_hash
     FROM students
     WHERE lower(trim(first_name)) = $1 AND lower(trim(last_name)) = $2`,
    [fn, ln]
  );
  for (const row of rows) {
    const ok = await bcrypt.compare(finNorm, row.fin_hash);
    if (ok) return row;
  }
  return null;
}

function requireStudentAuth(req, res, next) {
  // Signed, expiring token instead of a bare student UUID.
  // A stolen/guessed ID alone is no longer enough to act as that student.
  const raw = (req.header('x-student-token') || '').replace(/^Bearer\s+/i, '');
  const payload = verifyStudentToken(raw);
  if (!payload || !payload.sub) {
    return res.status(401).json({ error: 'Tələbə girişi tələb olunur və ya sessiyanın vaxtı bitib.' });
  }
  req.studentId = payload.sub;
  req.studentFin = payload.fin || '';
  next();
}

async function getOwnedSubmission(submissionId, studentId) {
  const { rows } = await db(
    `SELECT s.*, sub.name AS subject_name, st.first_name, st.last_name
     FROM submissions s
     JOIN subjects sub ON sub.id = s.subject_id
     JOIN students st ON st.id = s.student_id
     WHERE s.id = $1 AND s.student_id = $2`,
    [submissionId, studentId]
  );
  return rows[0] || null;
}

function validateUploadMeta(fileType, file, subject = null) {
  const ext = getExt(file.originalname);
  if (fileType === 'word') {
    const allowed = subject ? allowedExtFor(subject, 'word') : WORD_EXT;
    if (!allowed.has(ext)) return 'Word sahəsinə yalnız ' + Array.from(allowed).join(', ') + ' formatında fayl yükləyə bilərsiniz.';
  } else if (fileType === 'slide') {
    const allowed = subject ? allowedExtFor(subject, 'slide') : SLIDE_EXT;
    if (!allowed.has(ext)) return 'Slayd üçün yalnız ' + Array.from(allowed).join(', ') + ' formatında fayl yükləyə bilərsiniz.';
  } else {
    return 'fileType yanlışdır (word və ya slide olmalıdır).';
  }
  return null;
}

async function storageRemove(paths) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilməyib (.env).');
  const list = (paths || []).filter(Boolean);
  if (list.length === 0) return;
  // S3 DeleteObjects supports up to 1000 keys per call; chunk defensively.
  for (let i = 0; i < list.length; i += 1000) {
    const chunk = list.slice(i, i + 1000);
    try {
      const out = await r2.send(new DeleteObjectsCommand({
        Bucket: R2_BUCKET_NAME,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }));
      const errs = out.Errors || [];
      if (errs.length) console.warn('R2 silmə xətası:', errs.map((e) => e.Key));
    } catch (e) {
      // Log but don't hard-fail the DB cleanup; orphaned storage can be reaped later.
      console.warn('R2 silmə xətası:', e.message || e, chunk);
    }
  }
}

async function storageUpload(storagePath, buffer, mimeType) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilməyib (.env).');
  try {
    await r2.send(new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: storagePath,
      Body: buffer,
      ContentType: mimeType || 'application/octet-stream',
    }));
  } catch (e) {
    throw new Error('R2 yükləmə xətası: ' + (e.message || e));
  }
}

async function storageSignedUrl(storagePath, expiresIn = 60) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilməyib (.env).');
  try {
    return await getSignedUrl(
      r2,
      new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: storagePath }),
      { expiresIn }
    );
  } catch (e) {
    throw new Error('Signed URL xətası: ' + (e.message || e));
  }
}

async function storageDownload(storagePath) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilməyib (.env).');
  try {
    const out = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: storagePath }));
    const chunks = [];
    for await (const chunk of out.Body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  } catch (e) {
    throw new Error('R2 download xətası: ' + (e.message || e));
  }
}

// ---------- API: Health / Config ----------
app.get('/api/health', async (req, res) => {
  try {
    await db('SELECT 1');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------- API: Admin auth check ----------
app.post(
  '/api/admin/login',
  loginLimiter('admin-login', () => 'admin', 5, 8),
  (req, res) => {
    const { password } = req.body || {};
    if (!ADMIN_PASSWORD) return res.status(500).json({ error: 'ADMIN_PASSWORD təyin edilməyib.' });
    if (!password || !timingSafeEqualText(password, ADMIN_PASSWORD)) {
      markFailure(req);
      return res.status(401).json({ error: 'Şifrə yanlışdır.' });
    }
    markSuccess(req);
    res.json({ ok: true });
  }
);

// ---------- API: Students (Admin) ----------
app.get('/api/admin/students', requireAdmin, async (req, res) => {
  try {
    const { rows } = await db(
      `SELECT id, first_name, last_name, group_name, is_starred, created_at
       FROM students ORDER BY last_name ASC, first_name ASC`
    );
    res.json({ students: rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/students', requireAdmin, async (req, res) => {
  try {
    const { firstName, lastName, fin, starred, groupName } = req.body || {};
    const fn = normalizePerson(firstName);
    const ln = normalizePerson(lastName);
    const finNorm = normalizeFin(fin);
    const group = normalizeGroup(groupName);
    if (!fn || !ln || !finNorm) return res.status(400).json({ error: 'Ad, soyad və FIN tələb olunur.' });
    if (fn.length > 100 || ln.length > 100 || finNorm.length > 100) return res.status(400).json({ error: 'Sahələr çox uzundur.' });
    if (finNorm.length < 5) return res.status(400).json({ error: 'FIN kod çox qısadır.' });

    const existing = await getStudentByIdentity(fn, ln, finNorm);
    if (existing) return res.status(409).json({ error: 'Bu tələbə artıq mövcuddur.' });

    const hash = await bcrypt.hash(finNorm, 10);
    const { rows } = await db(
      `INSERT INTO students (first_name, last_name, fin_hash, is_starred, group_name)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, first_name, last_name, group_name, is_starred, created_at`,
      [fn, ln, hash, !!starred, group]
    );
    await writeAuditLog({ action: 'student_add', actorRole: 'admin', actorName: 'admin', studentId: rows[0].id, details: fn + ' ' + ln });
    res.status(201).json({ student: rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Bulk add students: { lines: "Ad Soyad FIN [Yarımqrup]\n..." } or { students: [{firstName,lastName,fin,groupName,starred}, ...] }
app.post('/api/admin/students/bulk', requireAdmin, async (req, res) => {
  try {
    let items = [];
    if (Array.isArray(req.body?.students)) {
      items = req.body.students;
    } else if (typeof req.body?.lines === 'string') {
      const lines = req.body.lines.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const rawLine of lines) {
        const isStarredLine = rawLine.startsWith('*');
        const line = isStarredLine ? rawLine.slice(1).trim() : rawLine;
        const parts = line.split(/\s+/);
        if (parts.length < 3) {
          items.push({ _raw: rawLine, _error: 'Format: Ad Soyad FIN [Yarımqrup]' });
          continue;
        }
        // Optional last token as group when 4+ tokens (e.g. "Ad Soyad FIN 1A")
        const groupName = parts.length >= 4 ? parts.pop() : null;
        const fin = parts.pop();
        const firstName = parts.shift();
        const lastName = parts.join(' ');
        items.push({ firstName, lastName, fin, groupName, starred: isStarredLine });
      }
    } else {
      return res.status(400).json({ error: 'students və ya lines göndərin.' });
    }

    const results = { added: 0, skipped: 0, errors: [] };
    for (const it of items) {
      if (it._error) {
        results.skipped++;
        results.errors.push({ line: it._raw, error: it._error });
        continue;
      }
      const fn = normalizePerson(it.firstName);
      const ln = normalizePerson(it.lastName);
      const finNorm = normalizeFin(it.fin);
      if (!fn || !ln || !finNorm || fn.length > 100 || ln.length > 100 || finNorm.length > 100) {
        results.skipped++;
        results.errors.push({ line: `${it.firstName || ''} ${it.lastName || ''}`.trim(), error: 'Boş və ya çox uzun sahə' });
        continue;
      }
      const existing = await getStudentByIdentity(fn, ln, finNorm);
      if (existing) {
        results.skipped++;
        continue;
      }
      const hash = await bcrypt.hash(finNorm, 10);
      await db(
        `INSERT INTO students (first_name, last_name, fin_hash, is_starred, group_name) VALUES ($1, $2, $3, $4, $5)`,
        [fn, ln, hash, !!it.starred, normalizeGroup(it.groupName)]
      );
      results.added++;
    }
    res.json(results);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Edit student (whitelist CRUD)
app.put('/api/admin/students/:id', requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const { firstName, lastName, fin, groupName, starred } = req.body || {};
    const fn = normalizePerson(firstName);
    const ln = normalizePerson(lastName);
    const group = normalizeGroup(groupName);
    if (!fn || !ln) return res.status(400).json({ error: 'Ad və soyad tələb olunur.' });
    if (fn.length > 100 || ln.length > 100) return res.status(400).json({ error: 'Sahələr çox uzundur.' });

    const updates = ['first_name = $1', 'last_name = $2', 'group_name = $3'];
    const params = [fn, ln, group];
    if (fin !== undefined && String(fin).trim() !== '') {
      const finNorm = normalizeFin(fin);
      if (finNorm.length < 5 || finNorm.length > 100) return res.status(400).json({ error: 'FIN kod çox qısa və ya uzundur.' });
      params.push(await bcrypt.hash(finNorm, 10));
      updates.push(`fin_hash = $${params.length}`);
    }
    if (starred !== undefined) {
      params.push(!!starred);
      updates.push(`is_starred = $${params.length}`);
    }
    params.push(id);
    const { rows } = await db(
      `UPDATE students SET ${updates.join(', ')} WHERE id = $${params.length} RETURNING id, first_name, last_name, group_name, is_starred, created_at`,
      params
    );
    if (!rows[0]) return res.status(404).json({ error: 'Tələbə tapılmadı.' });
    res.json({ student: rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Toggle star/protection for a student
app.patch('/api/admin/students/:id/star', requireAdmin, async (req, res) => {
  try {
    const { starred } = req.body || {};
    const { rows } = await db(
      `UPDATE students SET is_starred = $1 WHERE id = $2 RETURNING id, first_name, last_name, group_name, is_starred, created_at`,
      [!!starred, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Tələbə tapılmadı.' });
    await writeAuditLog({ action: 'student_star', actorRole: 'admin', actorName: 'admin', studentId: rows[0].id, details: starred ? 'starred' : 'unstarred' });
    res.json({ student: rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Delete ALL non-starred students (and their files). Starred students are protected.
// NOTE: keep this route BEFORE /api/admin/students/:id so "unstarred" isn't treated as an id.
app.delete('/api/admin/students/unstarred', requireAdmin, async (req, res) => {
  try {
    const { rows: victims } = await db(
      `SELECT id FROM students WHERE COALESCE(is_starred, FALSE) = FALSE`
    );
    const ids = victims.map((v) => v.id);
    if (!ids.length) return res.json({ ok: true, deleted: 0 });

    // Remove their files from storage (chunked)
    const { rows: subs } = await db(
      `SELECT storage_path FROM submissions WHERE student_id = ANY($1::uuid[])`,
      [ids]
    );
    const paths = subs.map((s) => s.storage_path).filter(Boolean);
    for (let i = 0; i < paths.length; i += 500) {
      await storageRemove(paths.slice(i, i + 500));
    }

    await db(`DELETE FROM students WHERE id = ANY($1::uuid[])`, [ids]);
    res.json({ ok: true, deleted: ids.length, filesDeleted: paths.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/admin/students/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    // Remove student's files from storage first
    const { rows: subs } = await db(`SELECT storage_path FROM submissions WHERE student_id = $1`, [id]);
    const { rows: stuRows } = await db(`SELECT first_name, last_name FROM students WHERE id = $1`, [id]);
    await storageRemove(subs.map((s) => s.storage_path));
    await db(`DELETE FROM students WHERE id = $1`, [id]);
    const label = stuRows[0] ? `${stuRows[0].first_name} ${stuRows[0].last_name}` : id;
    await writeAuditLog({ action: 'student_delete', actorRole: 'admin', actorName: 'admin', details: `${label} · ${subs.length} files` });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Subjects ----------
app.get('/api/subjects', async (req, res) => {
  try {
    const { rows } = await db(
      `SELECT s.id, s.name, s.created_at, s.deadline_at,
              s.allowed_word_ext, s.allowed_slide_ext,
              COALESCE(COUNT(sub.id), 0)::int AS file_count,
              COALESCE(SUM(sub.file_size), 0)::bigint AS total_bytes
       FROM subjects s
       LEFT JOIN submissions sub ON sub.subject_id = s.id
       GROUP BY s.id
       ORDER BY s.created_at DESC`
    );
    res.json({ subjects: rows.map((r) => ({ ...r, is_locked: isSubjectLocked(r) })) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

function parseDeadline(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) return invalidDeadline;
  return new Date(ms).toISOString();
}
const invalidDeadline = Symbol('invalid-deadline');

app.post('/api/admin/subjects', requireAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Fənn adı tələb olunur.' });
    if (name.length > 200) return res.status(400).json({ error: 'Fənn adı çox uzundur.' });
    const deadline = parseDeadline(req.body?.deadlineAt);
    if (deadline === invalidDeadline) return res.status(400).json({ error: 'Yanlış deadline tarixi.' });
    const wordExt = String(req.body?.allowedWordExt || '').trim() || DEFAULT_WORD_EXT;
    const slideExt = String(req.body?.allowedSlideExt || '').trim() || DEFAULT_SLIDE_EXT;
    const { rows } = await db(
      `INSERT INTO subjects (name, deadline_at, allowed_word_ext, allowed_slide_ext)
       VALUES ($1, $2, $3, $4) RETURNING id, name, created_at, deadline_at, allowed_word_ext, allowed_slide_ext`,
      [name, deadline, wordExt, slideExt]
    );
    res.status(201).json({ subject: rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Bu adda fənn artıq var.' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/admin/subjects/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Fənn adı tələb olunur.' });
    if (name.length > 200) return res.status(400).json({ error: 'Fənn adı çox uzundur.' });
    const deadline = parseDeadline(req.body?.deadlineAt);
    if (deadline === invalidDeadline) return res.status(400).json({ error: 'Yanlış deadline tarixi.' });
    const { rows } = await db(
      `UPDATE subjects
       SET name = $1,
           deadline_at = COALESCE($2, deadline_at),
           allowed_word_ext = COALESCE($3, allowed_word_ext),
           allowed_slide_ext = COALESCE($4, allowed_slide_ext)
       WHERE id = $5
       RETURNING id, name, created_at, deadline_at, allowed_word_ext, allowed_slide_ext`,
      [name, deadline, req.body?.allowedWordExt || null, req.body?.allowedSlideExt || null, id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Fənn tapılmadı.' });
    res.json({ subject: rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Bu adda fənn artıq var.' });
    res.status(500).json({ error: e.message });
  }
});

// Update deadline & allowed formats for a subject
app.patch('/api/admin/subjects/:id/settings', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const hasDeadline = Object.prototype.hasOwnProperty.call(req.body || {}, 'deadlineAt');
    const deadline = hasDeadline ? parseDeadline(req.body.deadlineAt) : undefined;
    if (deadline === invalidDeadline) return res.status(400).json({ error: 'Yanlış deadline tarixi.' });
    const { rows } = await db(
      `UPDATE subjects SET
         deadline_at = CASE WHEN $2::boolean THEN $3::timestamptz ELSE deadline_at END,
         allowed_word_ext = COALESCE($4, allowed_word_ext),
         allowed_slide_ext = COALESCE($5, allowed_slide_ext)
       WHERE id = $1
       RETURNING id, name, created_at, deadline_at, allowed_word_ext, allowed_slide_ext`,
      [id, hasDeadline, hasDeadline ? deadline : null, req.body?.allowedWordExt || null, req.body?.allowedSlideExt || null]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Fənn tapılmadı.' });
    await writeAuditLog({ action: 'subject_settings', actorRole: 'admin', actorName: 'admin', subjectId: id, details: JSON.stringify(req.body || {}) });
    res.json({ subject: { ...rows[0], is_locked: isSubjectLocked(rows[0]) } });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/admin/subjects/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: subs } = await db(`SELECT storage_path FROM submissions WHERE subject_id = $1`, [id]);
    const { rows: subjRows } = await db(`SELECT name FROM subjects WHERE id = $1`, [id]);
    await storageRemove(subs.map((s) => s.storage_path));
    await db(`DELETE FROM subjects WHERE id = $1`, [id]);
    const label = subjRows[0] ? subjRows[0].name : id;
    await writeAuditLog({ action: 'subject_delete', actorRole: 'admin', actorName: 'admin', details: `${label} · ${subs.length} files` });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Student login ----------
app.post(
  '/api/student/login',
  loginLimiter(
    'student-login',
    (req) => `${normalizePerson(req.body?.firstName)}|${normalizePerson(req.body?.lastName)}|${normalizeFin(req.body?.fin)}`,
    5,   // same name+FIN combination
    15   // whole IP (protects against trying many identities)
  ),
  async (req, res) => {
    try {
      const { firstName, lastName, fin } = req.body || {};
      const student = await getStudentByIdentity(firstName, lastName, fin);
      if (!student) {
        markFailure(req);
        return res.status(401).json({ error: 'Məlumatlar tapılmadı. Ad, soyad və FIN kodu yoxlayın.' });
      }
      markSuccess(req);
      res.json({
        student: {
          id: student.id,
          firstName: student.first_name,
          lastName: student.last_name,
        },
        token: signStudentToken(student.id, fin), // signed + expiring session; FIN is inside the signed token, not stored in DB
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }
);

// ---------- API: Referat topics (admin: parse / preview / save / monitor / reset) ----------
app.post(
  '/api/admin/topics/parse',
  requireAdmin,
  (req, res, next) => {
    if (req.is('multipart/form-data')) return topicParseUpload.single('file')(req, res, next);
    next();
  },
  async (req, res) => {
    try {
      let text = '';
      let source = 'text';
      if (req.file) {
        const file = { ...req.file, originalname: fixFilenameEncoding(req.file.originalname || '') };
        const extracted = await extractTextFromTopicFile(file);
        text = extracted.text;
        source = extracted.source;
      } else if (req.body && typeof req.body.text === 'string') {
        text = req.body.text;
      } else {
        return res.status(400).json({ error: 'Fayl və ya mətn göndərin.' });
      }
      const topics = parseNumberedTopics(text);
      res.json({
        topics,
        source,
        rawText: text.slice(0, 20000),
        warning: topics.length
          ? null
          : 'Nömrələnmiş mövzu tapılmadı. Mətni yoxlayın və ya aşağıdan əl ilə əlavə edin.',
      });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Mövzular oxunmadı.' });
    }
  }
);

app.get('/api/admin/topics', requireAdmin, async (req, res) => {
  try {
    const subject = validText(req.query.subject, 200);
    if (!subject) return res.status(400).json({ error: 'Fənn adı tələb olunur.' });
    const { rows } = await db(
      `SELECT id, subject, topic_number, topic_title, selected_by_fin, selected_by_name, selected_at, created_at
       FROM referat_topics
       WHERE subject = $1
       ORDER BY topic_number ASC`,
      [subject]
    );
    res.json({
      subject,
      topics: rows.map((r) => ({ ...r, selected: !!r.selected_by_fin })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Save the admin-approved (edited) topic list for a subject.
// Existing selections are preserved for unchanged topic numbers.
app.put('/api/admin/topics', requireAdmin, async (req, res) => {
  const client = pool ? await pool.connect() : null;
  try {
    const subject = validText(req.body?.subject, 200);
    const rawTopics = Array.isArray(req.body?.topics) ? req.body.topics : null;
    if (!subject) return res.status(400).json({ error: 'Fənn adı tələb olunur.' });
    if (!rawTopics || !rawTopics.length) return res.status(400).json({ error: 'Ən azı bir mövzu olmalıdır.' });
    if (rawTopics.length > 500) return res.status(400).json({ error: 'Mövzu sayı 500-dən çox ola bilməz.' });

    const topics = [];
    for (let i = 0; i < rawTopics.length; i++) {
      const title = validText(rawTopics[i]?.topic_title ?? rawTopics[i]?.title, 500);
      if (!title) return res.status(400).json({ error: `${i + 1}-ci mövzunun mətni boşdur və ya çox uzundur.` });
      topics.push({ topic_number: i + 1, topic_title: title });
    }

    if (!client) throw new Error('DATABASE_URL konfiqurasiya edilməyib.');
    await client.query('BEGIN');
    const numbers = topics.map((t) => t.topic_number);
    await client.query(
      `DELETE FROM referat_topics WHERE subject = $1 AND topic_number <> ALL($2::int[])`,
      [subject, numbers]
    );
    for (const t of topics) {
      await client.query(
        `INSERT INTO referat_topics (subject, topic_number, topic_title)
         VALUES ($1, $2, $3)
         ON CONFLICT (subject, topic_number) DO UPDATE SET topic_title = EXCLUDED.topic_title`,
        [subject, t.topic_number, t.topic_title]
      );
    }
    await client.query('COMMIT');

    await writeAuditLog({ action: 'topics_save', actorRole: 'admin', actorName: 'admin', details: `${subject} · ${topics.length} mövzu` });
    const { rows } = await db(
      `SELECT id, subject, topic_number, topic_title, selected_by_fin, selected_by_name, selected_at
       FROM referat_topics WHERE subject = $1 ORDER BY topic_number ASC`,
      [subject]
    );
    res.json({ subject, topics: rows.map((r) => ({ ...r, selected: !!r.selected_by_fin })) });
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  } finally {
    if (client) client.release();
  }
});

// Admin clears a wrong selection
app.post('/api/admin/topics/:id/reset', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await db(
      `UPDATE referat_topics
          SET selected_by_fin = NULL, selected_by_name = NULL, selected_at = NULL
        WHERE id = $1
        RETURNING id, subject, topic_number, topic_title, selected_by_fin, selected_by_name, selected_at`,
      [id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Mövzu tapılmadı.' });
    await writeAuditLog({ action: 'topic_reset', actorRole: 'admin', actorName: 'admin', details: `${rows[0].subject} · #${rows[0].topic_number}` });
    res.json({ topic: rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Referat topics (student: view / select) ----------
app.get('/api/topics', requireStudentAuth, async (req, res) => {
  try {
    const { subjectId } = req.query;
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanlış subjectId formatı.' });
    const subRes = await db(`SELECT id, name FROM subjects WHERE id = $1`, [subjectId]);
    const subject = subRes.rows[0];
    if (!subject) return res.status(404).json({ error: 'Fənn tapılmadı.' });

    const { rows } = await db(
      `SELECT id, subject, topic_number, topic_title, selected_by_fin, selected_at
       FROM referat_topics
       WHERE subject = $1
       ORDER BY topic_number ASC`,
      [subject.name]
    );
    const myFin = req.studentFin;
    const topics = rows.map((r) => {
      const mine = !!(myFin && r.selected_by_fin === myFin);
      return {
        id: r.id,
        topic_number: r.topic_number,
        topic_title: r.topic_title,
        selected: !!r.selected_by_fin,
        mine,
        selected_at: mine ? r.selected_at : null,
      };
    });
    res.json({
      subject: subject.name,
      myTopic: topics.find((t) => t.mine) || null,
      topics,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Atomic selection: conditional UPDATE + UNIQUE(subject, selected_by_fin) protect against races
app.post('/api/topics/select', requireStudentAuth, async (req, res) => {
  try {
    const { topicId, subjectId } = req.body || {};
    if (!isUuid(topicId)) return res.status(400).json({ error: 'Yanlış mövzu ID formatı.' });
    if (subjectId !== undefined && !isUuid(subjectId)) return res.status(400).json({ error: 'Yanlış subjectId formatı.' });
    if (!req.studentFin) return res.status(401).json({ error: 'Mövzu seçmək üçün yenidən daxil olun.' });

    const stuRes = await db(`SELECT id, first_name, last_name, fin_hash FROM students WHERE id = $1`, [req.studentId]);
    const student = stuRes.rows[0];
    if (!student) return res.status(401).json({ error: 'Tələbə tapılmadı. Yenidən daxil olun.' });
    if (!(await bcrypt.compare(req.studentFin, student.fin_hash))) {
      return res.status(401).json({ error: 'Sessiya doğrulanmadı. Yenidən daxil olun.' });
    }
    const fin = normalizeFin(req.studentFin);
    const fullName = normalizePerson(`${student.first_name} ${student.last_name}`);

    const topicRes = await db(`SELECT id, subject, topic_number, topic_title FROM referat_topics WHERE id = $1`, [topicId]);
    const topic = topicRes.rows[0];
    if (!topic) return res.status(404).json({ error: 'Mövzu tapılmadı.' });
    if (subjectId) {
      const subRes = await db(`SELECT name FROM subjects WHERE id = $1`, [subjectId]);
      if (!subRes.rows[0] || subRes.rows[0].name !== topic.subject) {
        return res.status(400).json({ error: 'Mövzu bu fənnə aid deyil.' });
      }
    }

    // Single atomic statement: Postgres locks the row and re-checks the predicate
    // after any concurrent transaction commits, so only one student wins a topic.
    const { rows } = await db(
      `UPDATE referat_topics
          SET selected_by_fin = $1,
              selected_by_name = $2,
              selected_at = NOW()
        WHERE id = $3
          AND selected_by_fin IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM referat_topics
             WHERE subject = $4 AND selected_by_fin = $1
          )
        RETURNING id, subject, topic_number, topic_title, selected_by_fin, selected_by_name, selected_at`,
      [fin, fullName, topicId, topic.subject]
    );

    if (!rows[0]) {
      const own = await db(`SELECT id, topic_number FROM referat_topics WHERE subject = $1 AND selected_by_fin = $2`, [topic.subject, fin]);
      if (own.rows[0]) {
        return res.status(409).json({ error: `Bu fənndən artıq #${own.rows[0].topic_number} mövzunu seçmisiniz. Bir tələbə yalnız 1 mövzu seçə bilər.` });
      }
      return res.status(409).json({ error: 'Bu mövzu artıq başqa tələbə tərəfindən tutulub. Başqa mövzu seçin.' });
    }

    await writeAuditLog({
      action: 'topic_select',
      actorRole: 'student',
      actorName: fullName,
      studentId: student.id,
      details: `${topic.subject} · #${topic.topic_number} - ${topic.topic_title}`,
    });
    res.json({ ok: true, topic: rows[0] });
  } catch (e) {
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Bu mövzu və ya fənn üzrə seçim artıq mövcuddur. Səhifəni yeniləyin.' });
    }
    res.status(500).json({ error: e.message });
  }
});

// Student releases their own topic so they can pick a different one
app.post('/api/topics/reset', requireStudentAuth, async (req, res) => {
  try {
    const { subjectId } = req.body || {};
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanlış subjectId formatı.' });
    if (!req.studentFin) return res.status(401).json({ error: 'Yenidən daxil olun.' });

    const stuRes = await db(`SELECT id, first_name, last_name, fin_hash FROM students WHERE id = $1`, [req.studentId]);
    const student = stuRes.rows[0];
    if (!student) return res.status(401).json({ error: 'Tələbə tapılmadı. Yenidən daxil olun.' });
    if (!(await bcrypt.compare(req.studentFin, student.fin_hash))) {
      return res.status(401).json({ error: 'Sessiya doğrulanmadı. Yenidən daxil olun.' });
    }
    const fin = normalizeFin(req.studentFin);
    const fullName = normalizePerson(`${student.first_name} ${student.last_name}`);

    const subRes = await db(`SELECT name FROM subjects WHERE id = $1`, [subjectId]);
    if (!subRes.rows[0]) return res.status(404).json({ error: 'Fənn tapılmadı.' });

    const { rows } = await db(
      `UPDATE referat_topics
          SET selected_by_fin = NULL, selected_by_name = NULL, selected_at = NULL
        WHERE subject = $1 AND selected_by_fin = $2
        RETURNING id, subject, topic_number, topic_title`,
      [subRes.rows[0].name, fin]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Bu fənndə seçdiyiniz mövzu tapılmadı.' });

    await writeAuditLog({
      action: 'topic_reset_self',
      actorRole: 'student',
      actorName: fullName,
      studentId: student.id,
      details: `${rows[0].subject} · #${rows[0].topic_number} - ${rows[0].topic_title}`,
    });
    res.json({ ok: true, topic: rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Student submissions (own) ----------
app.get('/api/my/submissions', requireStudentAuth, async (req, res) => {
  try {
    const { subjectId } = req.query;
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanlış subjectId formatı.' });
    const { rows } = await db(
      `SELECT id, file_type, original_name, file_size, created_at, updated_at
       FROM submissions
       WHERE student_id = $1 AND subject_id = $2
       ORDER BY file_type ASC`,
      [req.studentId, subjectId]
    );
    // Repair names saved by older versions with broken multipart encoding.
    res.json({
      submissions: rows.map((r) => ({ ...r, original_name: fixFilenameEncoding(r.original_name) })),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Upload or replace a submission (student)
app.post('/api/submissions', requireStudentAuth, upload.single('file'), async (req, res) => {
  try {
    const { subjectId, fileType } = req.body || {};
    const file = req.file;
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanlış subjectId formatı.' });
    if (!file) return res.status(400).json({ error: 'Fayl seçilməyib.' });

    // Repair multipart filename encoding before validation / storage key creation
    if (file.originalname) file.originalname = fixFilenameEncoding(file.originalname);

    // Verify subject exists
    const subRes = await db(`SELECT id, name, deadline_at, allowed_word_ext, allowed_slide_ext FROM subjects WHERE id = $1`, [subjectId]);
    const subject = subRes.rows[0];
    if (!subject) return res.status(404).json({ error: 'Fənn tapılmadı.' });
    if (isSubjectLocked(subject)) return res.status(403).json({ error: 'Bu fənn üçün yükləmə müddəti bitib. Yükləmə bağlanıb.' });

    const validationError = validateUploadMeta(fileType, file, subject);
    if (validationError) return res.status(400).json({ error: validationError });

    // Verify student exists
    const stuRes = await db(`SELECT id, first_name, last_name FROM students WHERE id = $1`, [req.studentId]);
    if (!stuRes.rows[0]) return res.status(401).json({ error: 'Tələbə tapılmadı. Yenidən daxil olun.' });
    const student = stuRes.rows[0];

    // If replacing, delete old storage object first
    const existing = await db(
      `SELECT id, storage_path, file_size FROM submissions WHERE student_id = $1 AND subject_id = $2 AND file_type = $3`,
      [req.studentId, subjectId, fileType]
    );

    // Storage limit: freeze uploads when <= 100 MB remains before the limit
    const usedRes = await db(`SELECT COALESCE(SUM(file_size),0)::bigint AS bytes FROM submissions`);
    const usedBytes = Number(usedRes.rows[0]?.bytes || 0);
    const remainingBytes = Math.max(0, TOTAL_QUOTA_BYTES - usedBytes);
    const existingSize = existing.rows[0] ? Number(existing.rows[0].file_size || 0) : 0;
    const projectedRemaining = TOTAL_QUOTA_BYTES - (usedBytes - existingSize + file.size);
    if (remainingBytes <= UPLOAD_FREEZE_REMAINING_BYTES) {
      return res.status(403).json({ error: 'Yaddaş limitinə 100 MB və ya daha az yer qalıb. Yükləmə sistemi müvəqqəti dayandırılıb.' });
    }
    if (projectedRemaining < 0) {
      return res.status(403).json({ error: 'Yaddaş limiti doludur. Fayl yüklənə bilmədi.' });
    }

    const safeOriginal = safeFileName(file.originalname);
    const storagePath = `${subjectId}/${req.studentId}/${fileType}/${Date.now()}_${safeOriginal}`;

    // Upload new file to storage
    await storageUpload(storagePath, file.buffer, file.mimetype);

    if (existing.rows[0]) {
      const old = existing.rows[0];
      // Update DB row
      const { rows } = await db(
        `UPDATE submissions
         SET original_name = $1, storage_path = $2, file_size = $3, mime_type = $4, updated_at = NOW()
         WHERE id = $5
         RETURNING id, file_type, original_name, file_size, created_at, updated_at`,
        [file.originalname, storagePath, file.size, file.mimetype || null, old.id]
      );
      // Remove old storage object (best-effort)
      await storageRemove([old.storage_path]);
      await writeAuditLog({ action: 'replace', actorRole: 'student', actorName: student.first_name + ' ' + student.last_name, studentId: req.studentId, subjectId, submissionId: rows[0].id, fileType, fileName: file.originalname });
      return res.json({ submission: rows[0], replaced: true });
    } else {
      const { rows } = await db(
        `INSERT INTO submissions (student_id, subject_id, file_type, original_name, storage_path, file_size, mime_type)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, file_type, original_name, file_size, created_at, updated_at`,
        [req.studentId, subjectId, fileType, file.originalname, storagePath, file.size, file.mimetype || null]
      );
      await writeAuditLog({ action: 'upload', actorRole: 'student', actorName: student.first_name + ' ' + student.last_name, studentId: req.studentId, subjectId, submissionId: rows[0].id, fileType, fileName: file.originalname });
      return res.status(201).json({ submission: rows[0], replaced: false });
    }
  } catch (e) {
    console.error('Upload error:', e);
    res.status(500).json({ error: e.message || 'Yükləmə zamanı xəta baş verdi.' });
  }
});

// Student deletes own submission
app.delete('/api/submissions/:id', requireStudentAuth, async (req, res) => {
  try {
    const sub = await getOwnedSubmission(req.params.id, req.studentId);
    if (!sub) return res.status(404).json({ error: 'Fayl tapılmadı.' });
    const lockRes = await db(`SELECT deadline_at FROM subjects WHERE id = $1`, [sub.subject_id]);
    if (isSubjectLocked(lockRes.rows[0])) return res.status(403).json({ error: 'Bu fənn üçün yükləmə müddəti bitib. Fayl silinə bilməz.' });
    await storageRemove([sub.storage_path]);
    await db(`DELETE FROM submissions WHERE id = $1`, [sub.id]);
    await writeAuditLog({ action: 'delete', actorRole: 'student', actorName: sub.first_name + ' ' + sub.last_name, studentId: req.studentId, subjectId: sub.subject_id, submissionId: sub.id, fileType: sub.file_type, fileName: sub.original_name });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Student download own submission (signed URL redirect)
app.get('/api/submissions/:id/download', requireStudentAuth, async (req, res) => {
  try {
    const sub = await getOwnedSubmission(req.params.id, req.studentId);
    if (!sub) return res.status(404).json({ error: 'Fayl tapılmadı.' });
    const url = await storageSignedUrl(sub.storage_path, 60);
    res.json({ url });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Admin stats & overview ----------
app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  try {
    const totalStudentsRes = await db(`SELECT COUNT(*)::int AS count FROM students`);
    const totalSubjectsRes = await db(`SELECT COUNT(*)::int AS count FROM subjects`);
    const totalFilesRes = await db(`SELECT COUNT(*)::int AS count, COALESCE(SUM(file_size),0)::bigint AS bytes FROM submissions`);

    const perSubjectRes = await db(
      `SELECT s.id, s.name,
              COUNT(DISTINCT st.id)::int AS total_students,
              COUNT(DISTINCT sub.student_id)::int AS submitted_students,
              COUNT(sub.id)::int AS file_count,
              COALESCE(SUM(sub.file_size),0)::bigint AS total_bytes
       FROM subjects s
       CROSS JOIN students st
       LEFT JOIN submissions sub ON sub.subject_id = s.id
       GROUP BY s.id
       ORDER BY s.created_at DESC`
    );

    const usedBytes = Number(totalFilesRes.rows[0].bytes || 0);
    res.json({
      usedBytes,
      quotaBytes: TOTAL_QUOTA_BYTES,
      remainingBytes: Math.max(0, TOTAL_QUOTA_BYTES - usedBytes),
      totalStudents: totalStudentsRes.rows[0].count,
      totalSubjects: totalSubjectsRes.rows[0].count,
      totalFiles: totalFilesRes.rows[0].count,
      subjects: perSubjectRes.rows,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Per-subject detailed status: each student + their files
app.get('/api/admin/subjects/:id/report', requireAdmin, async (req, res) => {
  try {
    const subjectId = req.params.id;
    const subRes = await db(`SELECT id, name, deadline_at, allowed_word_ext, allowed_slide_ext FROM subjects WHERE id = $1`, [subjectId]);
    if (!subRes.rows[0]) return res.status(404).json({ error: 'Fənn tapılmadı.' });

    const studentsRes = await db(
      `SELECT id, first_name, last_name, group_name FROM students ORDER BY last_name ASC, first_name ASC`
    );
    const filesRes = await db(
      `SELECT id, student_id, file_type, original_name, file_size, created_at, updated_at
       FROM submissions WHERE subject_id = $1`,
      [subjectId]
    );

    const filesByStudent = new Map();
    for (const f of filesRes.rows) {
      // Repair names saved by older versions with broken multipart encoding.
      f.original_name = fixFilenameEncoding(f.original_name);
      if (!filesByStudent.has(f.student_id)) filesByStudent.set(f.student_id, []);
      filesByStudent.get(f.student_id).push(f);
    }

    const rows = studentsRes.rows.map((st) => {
      const files = filesByStudent.get(st.id) || [];
      const word = files.find((f) => f.file_type === 'word') || null;
      const slide = files.find((f) => f.file_type === 'slide') || null;
      const count = (word ? 1 : 0) + (slide ? 1 : 0);
      return {
        studentId: st.id,
        firstName: st.first_name,
        lastName: st.last_name,
        groupName: st.group_name || '',
        submittedCount: count,
        status: `${count}/2`,
        uploadedAt: [word?.updated_at || word?.created_at, slide?.updated_at || slide?.created_at].filter(Boolean).sort().pop() || null,
        word,
        slide,
      };
    });

    const submittedStudents = rows.filter((r) => r.submittedCount > 0).length;
    res.json({
      subject: { ...subRes.rows[0], is_locked: isSubjectLocked(subRes.rows[0]) },
      totalStudents: rows.length,
      submittedStudents,
      totalFiles: filesRes.rows.length,
      rows,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Admin: download any submission
app.get('/api/admin/submissions/:id/download', requireAdmin, async (req, res) => {
  try {
    const { rows } = await db(`SELECT * FROM submissions WHERE id = $1`, [req.params.id]);
    const sub = rows[0];
    if (!sub) return res.status(404).json({ error: 'Fayl tapılmadı.' });
    const url = await storageSignedUrl(sub.storage_path, 60);
    res.json({ url });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Admin: delete a single submission
app.delete('/api/admin/submissions/:id', requireAdmin, async (req, res) => {
  try {
    const { rows } = await db(`SELECT * FROM submissions WHERE id = $1`, [req.params.id]);
    const sub = rows[0];
    if (!sub) return res.status(404).json({ error: 'Fayl tapılmadı.' });
    await storageRemove([sub.storage_path]);
    await db(`DELETE FROM submissions WHERE id = $1`, [sub.id]);
    await writeAuditLog({ action: 'admin_delete', actorRole: 'admin', actorName: 'admin', studentId: sub.student_id, subjectId: sub.subject_id, submissionId: sub.id, fileType: sub.file_type, fileName: sub.original_name });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Admin: delete all files for a subject
app.delete('/api/admin/subjects/:id/submissions', requireAdmin, async (req, res) => {
  try {
    const subjectId = req.params.id;
    const { rows } = await db(`SELECT storage_path FROM submissions WHERE subject_id = $1`, [subjectId]);
    await storageRemove(rows.map((r) => r.storage_path));
    await db(`DELETE FROM submissions WHERE subject_id = $1`, [subjectId]);
    await writeAuditLog({ action: 'cleanup', actorRole: 'admin', actorName: 'admin', subjectId, details: rows.length + ' files' });
    res.json({ ok: true, deleted: rows.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Admin: delete ALL files (all subjects)
app.delete('/api/admin/submissions', requireAdmin, async (req, res) => {
  try {
    // Fetch in batches to be safe
    const { rows } = await db(`SELECT storage_path FROM submissions`);
    // R2 DeleteObjects supports up to 1000 keys per call; chunk it
    const paths = rows.map((r) => r.storage_path).filter(Boolean);
    for (let i = 0; i < paths.length; i += 500) {
      await storageRemove(paths.slice(i, i + 500));
    }
    await db(`DELETE FROM submissions`);
    await writeAuditLog({ action: 'cleanup', actorRole: 'admin', actorName: 'admin', details: rows.length + ' files (all subjects)' });
    res.json({ ok: true, deleted: rows.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Admin monitoring / groups / storage / audit ----------
app.get('/api/admin/groups', requireAdmin, async (req, res) => {
  try {
    const { rows } = await db(`SELECT DISTINCT group_name FROM students WHERE group_name IS NOT NULL AND trim(group_name) <> '' ORDER BY group_name ASC`);
    res.json({ groups: rows.map((r) => r.group_name) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Monitoring: who uploaded / who is pending, filtered by subject and group
app.get('/api/admin/monitoring', requireAdmin, async (req, res) => {
  try {
    const { subjectId, group } = req.query;
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanlış subjectId formatı.' });
    const groupFilter = normalizeGroup(group);
    const subRes = await db(`SELECT id, name, deadline_at FROM subjects WHERE id = $1`, [subjectId]);
    if (!subRes.rows[0]) return res.status(404).json({ error: 'Fənn tapılmadı.' });
    const { rows } = await db(
      `SELECT st.id AS student_id, st.first_name, st.last_name, st.group_name,
              sub.id AS submission_id, sub.file_type, sub.original_name, sub.created_at, sub.updated_at
       FROM students st
       LEFT JOIN submissions sub ON sub.student_id = st.id AND sub.subject_id = $1
       WHERE ($2::text IS NULL OR st.group_name = $2)
       ORDER BY st.group_name NULLS LAST, st.last_name ASC, st.first_name ASC`,
      [subjectId, groupFilter]
    );
    const byStudent = new Map();
    for (const r of rows) {
      if (!byStudent.has(r.student_id)) {
        byStudent.set(r.student_id, {
          studentId: r.student_id,
          firstName: r.first_name,
          lastName: r.last_name,
          groupName: r.group_name || '',
          files: [],
        });
      }
      if (r.submission_id) byStudent.get(r.student_id).files.push({
        id: r.submission_id, fileType: r.file_type,
        originalName: fixFilenameEncoding(r.original_name),
        createdAt: r.created_at, updatedAt: r.updated_at,
      });
    }
    const students = Array.from(byStudent.values()).map((s) => {
      const uploadedAt = s.files.map((f) => f.updatedAt || f.createdAt).filter(Boolean).sort().pop() || null;
      return {
        ...s,
        uploaded: s.files.length > 0,
        uploadedAt,
        word: s.files.find((f) => f.fileType === 'word') || null,
        slide: s.files.find((f) => f.fileType === 'slide') || null,
      };
    });
    res.json({
      subject: { ...subRes.rows[0], is_locked: isSubjectLocked(subRes.rows[0]) },
      group: groupFilter,
      students,
      uploadedCount: students.filter((s) => s.uploaded).length,
      pendingCount: students.filter((s) => !s.uploaded).length,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Storage & system status (R2 + Supabase Postgres)
app.get('/api/admin/storage-status', requireAdmin, async (req, res) => {
  try {
    await db('SELECT 1');
    let r2Ok = false;
    let r2Error = null;
    if (!r2) {
      r2Error = 'R2 konfiqurasiya edilməyib (.env).';
    } else {
      try {
        await r2.send(new HeadBucketCommand({ Bucket: R2_BUCKET_NAME }));
        r2Ok = true;
      } catch (e) {
        r2Error = e.message || String(e);
      }
    }
    const totalRes = await db(`SELECT COUNT(*)::int AS count, COALESCE(SUM(file_size),0)::bigint AS bytes FROM submissions`);
    const perSubjectRes = await db(
      `SELECT s.id, s.name, COUNT(sub.id)::int AS file_count, COALESCE(SUM(sub.file_size),0)::bigint AS total_bytes
       FROM subjects s LEFT JOIN submissions sub ON sub.subject_id = s.id
       GROUP BY s.id ORDER BY total_bytes DESC`
    );
    const usedBytes = Number(totalRes.rows[0].bytes || 0);
    res.json({
      usedBytes,
      quotaBytes: TOTAL_QUOTA_BYTES,
      remainingBytes: Math.max(0, TOTAL_QUOTA_BYTES - usedBytes),
      freezeRemainingBytes: UPLOAD_FREEZE_REMAINING_BYTES,
      uploadsFrozen: usedBytes >= TOTAL_QUOTA_BYTES - UPLOAD_FREEZE_REMAINING_BYTES,
      totalFiles: totalRes.rows[0].count || 0,
      perSubject: perSubjectRes.rows.map((r) => ({ ...r, total_bytes: Number(r.total_bytes || 0) })),
      supabaseOk: true,
      r2Ok,
      r2Error,
      r2Bucket: R2_BUCKET_NAME,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Audit log (chronological)
app.get('/api/admin/audit-logs', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const { rows } = await db(
      `SELECT a.id, a.action, a.actor_role, a.actor_name, a.student_id, a.subject_id,
              a.submission_id, a.file_type, a.file_name, a.details, a.created_at,
              s.name AS subject_name
       FROM audit_logs a
       LEFT JOIN subjects s ON s.id = a.subject_id
       ORDER BY a.created_at DESC
       LIMIT $1`,
      [limit]
    );
    res.json({ logs: rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: ZIP downloads ----------

function buildStudentFolderName(student, used) {
  const base = `${sanitizeName(student.first_name)}_${sanitizeName(student.last_name)}` || 'telebe';
  let name = base;
  if (used.has(name)) {
    // Disambiguate with short id suffix
    const suffix = String(student.student_id || student.id || '').replace(/-/g, '').slice(0, 6) || crypto.randomBytes(2).toString('hex');
    name = `${base}_${suffix}`;
  }
  used.add(name);
  return name;
}

async function streamSubjectZip(subjectId, res, group = null) {
  const subRes = await db(`SELECT id, name FROM subjects WHERE id = $1`, [subjectId]);
  const subject = subRes.rows[0];
  if (!subject) {
    res.status(404).json({ error: 'Fənn tapılmadı.' });
    return;
  }

  const { rows: files } = await db(
    `SELECT sub.id, sub.original_name, sub.storage_path, sub.file_type,
            st.id AS student_id, st.first_name, st.last_name
     FROM submissions sub
     JOIN students st ON st.id = sub.student_id
     WHERE sub.subject_id = $1 AND ($2::text IS NULL OR st.group_name = $2)
     ORDER BY st.last_name ASC, st.first_name ASC, sub.file_type ASC`,
    [subjectId, group]
  );

  const zipName = `${subject.name || 'fenn'}${group ? '_' + group : ''}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition(zipName));

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('warning', (err) => console.warn('ZIP warning:', err));
  archive.on('error', (err) => {
    console.error('ZIP error:', err);
    if (!res.headersSent) res.status(500).end();
    else res.end();
  });
  archive.pipe(res);

  const usedFolderNames = new Set();
  // Group by student for folder naming consistency
  const byStudent = new Map();
  for (const f of files) {
    if (!byStudent.has(f.student_id)) byStudent.set(f.student_id, { student: f, files: [] });
    byStudent.get(f.student_id).files.push(f);
  }

  for (const { student, files: sFiles } of byStudent.values()) {
    const folder = buildStudentFolderName(student, usedFolderNames);
    for (const f of sFiles) {
      try {
        const buffer = await storageDownload(f.storage_path);
        const safeName = safeFileName(f.original_name);
        archive.append(buffer, { name: `${sanitizeName(subject.name)}/${folder}/${safeName}` });
      } catch (e) {
        console.warn('ZIP fayl oturuldu:', f.storage_path, e.message);
        archive.append(`Fayl yüklənə bilmədi: ${f.original_name}\nSəbəb: ${e.message}`, {
          name: `${sanitizeName(subject.name)}/${folder}/_XETA.txt`,
        });
      }
    }
  }

  await archive.finalize();
}

async function streamAllZip(res, group = null) {
  const { rows: subjects } = await db(`SELECT id, name FROM subjects ORDER BY name ASC`);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', contentDisposition('butun_fennler.zip'));

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('warning', (err) => console.warn('ZIP warning:', err));
  archive.on('error', (err) => {
    console.error('ZIP error:', err);
    if (!res.headersSent) res.status(500).end();
    else res.end();
  });
  archive.pipe(res);

  for (const subject of subjects) {
    const { rows: files } = await db(
      `SELECT sub.original_name, sub.storage_path,
              st.id AS student_id, st.first_name, st.last_name
       FROM submissions sub
       JOIN students st ON st.id = sub.student_id
       WHERE sub.subject_id = $1 AND ($2::text IS NULL OR st.group_name = $2)
       ORDER BY st.last_name ASC, st.first_name ASC`,
      [subject.id, group]
    );

    const usedFolderNames = new Set();
    const byStudent = new Map();
    for (const f of files) {
      if (!byStudent.has(f.student_id)) byStudent.set(f.student_id, { student: f, files: [] });
      byStudent.get(f.student_id).files.push(f);
    }

    // If subject has no files, still create an empty folder marker
    if (files.length === 0) {
      archive.append('', { name: `${sanitizeName(subject.name)}/.empty` });
      continue;
    }

    for (const { student, files: sFiles } of byStudent.values()) {
      const folder = buildStudentFolderName(student, usedFolderNames);
      for (const f of sFiles) {
        try {
          const buffer = await storageDownload(f.storage_path);
          const safeName = safeFileName(f.original_name);
          archive.append(buffer, { name: `${sanitizeName(subject.name)}/${folder}/${safeName}` });
        } catch (e) {
          console.warn('ZIP fayl oturuldu:', f.storage_path, e.message);
          archive.append(`Fayl yüklənə bilmədi: ${f.original_name}\nSəbəb: ${e.message}`, {
            name: `${sanitizeName(subject.name)}/${folder}/_XETA.txt`,
          });
        }
      }
    }
  }

  await archive.finalize();
}

// Admin: download one subject as ZIP
app.get('/api/admin/subjects/:id/download-zip', requireAdmin, async (req, res) => {
  try {
    await streamSubjectZip(req.params.id, res, normalizeGroup(req.query.group));
  } catch (e) {
    console.error('ZIP error:', e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// Admin: download all subjects as ZIP
app.get('/api/admin/download-all-zip', requireAdmin, async (req, res) => {
  try {
    await streamAllZip(res, normalizeGroup(req.query.group));
  } catch (e) {
    console.error('ZIP error:', e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// ---------- Multer / general error handler ----------
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'Fayl çox böyükdür.' });
  }
  if (err) {
    console.error('Server xətası:', err);
    return res.status(500).json({ error: err.message || 'Server xətası baş verdi.' });
  }
  next();
});

// ---------- Static frontend ----------
app.use(express.static(path.join(__dirname, 'public')));

// Fallback to index.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---------- Start ----------
async function start() {
  if (!DATABASE_URL) console.warn('XƏBƏRDARLIQ: DATABASE_URL təyin edilməyib.');
  if (!R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) console.warn('XƏBƏRDARLIQ: R2 açarları təyin edilməyib (R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).');
  if (!ADMIN_PASSWORD) console.warn('XƏBƏRDARLIQ: ADMIN_PASSWORD təyin edilməyib.');
  if (!SESSION_SECRET) {
    SESSION_SECRET = crypto.randomBytes(32).toString('hex');
    console.warn('XƏBƏRDARLIQ: SESSION_SECRET təyin edilməyib – müvəqqəti açar istifadə olunur (restart-da sessiyalar duballasacaq).');
  }

  // Schema migrations for older databases (idempotent).
  const migrations = [
    "ALTER TABLE students ADD COLUMN IF NOT EXISTS is_starred BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE students ADD COLUMN IF NOT EXISTS group_name TEXT",
    "ALTER TABLE subjects ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ",
    "ALTER TABLE subjects ADD COLUMN IF NOT EXISTS allowed_word_ext TEXT NOT NULL DEFAULT '.doc,.docx,.pdf'",
    "ALTER TABLE subjects ADD COLUMN IF NOT EXISTS allowed_slide_ext TEXT NOT NULL DEFAULT '.ppt,.pptx,.pdf'",
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      action TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      actor_name TEXT,
      student_id UUID REFERENCES students(id) ON DELETE SET NULL,
      subject_id UUID REFERENCES subjects(id) ON DELETE SET NULL,
      submission_id UUID,
      file_type TEXT,
      file_name TEXT,
      details TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    "CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_audit_logs_subject ON audit_logs(subject_id)",
    "CREATE INDEX IF NOT EXISTS idx_students_group_name ON students(group_name)",
    `CREATE TABLE IF NOT EXISTS referat_topics (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      subject TEXT NOT NULL,
      topic_number INTEGER NOT NULL CHECK (topic_number > 0),
      topic_title TEXT NOT NULL,
      selected_by_fin TEXT,
      selected_by_name TEXT,
      selected_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_referat_subject_number UNIQUE (subject, topic_number),
      CONSTRAINT uq_referat_one_per_subject UNIQUE (subject, selected_by_fin)
    )`,
    "CREATE INDEX IF NOT EXISTS idx_referat_topics_subject ON referat_topics (subject, topic_number)",
    "CREATE INDEX IF NOT EXISTS idx_referat_topics_fin ON referat_topics (selected_by_fin)"
  ];
  for (const sql of migrations) {
    try { await db(sql); } catch (e) { console.warn('Migration warning:', e.message); }
  }

  await ensureBucketExists();

  // Bind to 0.0.0.0 so the site is reachable from phone on the same Wi-Fi
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server işə düşdü: http://localhost:${PORT}`);
  });
}

module.exports = {
  fixFilenameEncoding,
  storageSafeName,
  safeFileName,
  contentDisposition,
};

if (require.main === module) {
  start().catch((e) => {
    console.error('Server başlaya bilmədi:', e);
    process.exit(1);
  });
}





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
const { Pool } = require('pg');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectsCommand, HeadBucketCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

// Render/Proxy arxas?nda req.ip-nin duzgun olmas? ucun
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

const MAX_WORD_BYTES = 1 * 1024 * 1024;    // 1 MB
const MAX_SLIDE_BYTES = 20 * 1024 * 1024;  // 20 MB
const TOTAL_QUOTA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const UPLOAD_FREEZE_REMAINING_BYTES = 100 * 1024 * 1024; // limitə 100 MB qaldıqda yükləmə dayanır

const WORD_EXT = new Set(['.doc', '.docx', '.pdf']);
const SLIDE_EXT = new Set(['.ppt', '.pptx', '.pdf']);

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

// Must?rid?n g?l?n ID-l?r yaln?z UUID olmal?d?r. Bu, DB-y? dusm?zd?n
// ?vv?l yanl?s/subh?li d?y?rl?ri k?sir (SQL parametrl?sdirm? il? birlikd?).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isUuid(value) {
  return UUID_RE.test(String(value || ''));
}
function validText(value, max = 200) {
  const s = String(value || '').trim();
  return s.length > 0 && s.length <= max ? s : null;
}

// Busboy 0.x (used by multer 1.x) decodes multipart filename bytes as latin1,
// while browsers send UTF-8. "taps?r?q.docx" therefore arrives as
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

function signStudentToken(studentId) {
  const payload = { sub: String(studentId), exp: Date.now() + SESSION_TTL_MS };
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
      return res.status(429).json({ error: `Cox sayda ugursuz c?hd. ${retry} saniy? sonra yenid?n c?hd edin.` });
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

// Butun /:id parametrleri ucun UUID yoxlamas? (SQL injection tokenizer-? bel? dusm?z)
app.param('id', (req, res, next, value) => {
  if (!isUuid(value)) return res.status(400).json({ error: 'Yanl?s ID format?.' });
  next();
});

// Simple admin auth via header x-admin-password
function requireAdmin(req, res, next) {
  const pass = req.header('x-admin-password');
  if (!ADMIN_PASSWORD) {
    return res.status(500).json({ error: 'ADMIN_PASSWORD serverd? t?yin edilm?yib.' });
  }
  if (!pass || !timingSafeEqualText(pass, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Admin sifr?si yanl?sd?r.' });
  }
  next();
}

// Multer memory storage (we upload buffer directly to Supabase)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SLIDE_BYTES }, // hard upper bound; per-type checked below
});

// ---------- Helpers ----------
async function db(query, params) {
  if (!pool) {
    const err = new Error('DATABASE_URL konfiqurasiya edilm?yib. Layih? qovlugundak? .env fayl?n? doldurun (Supabase PostgreSQL).');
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

async function ensureBucketExists() {
  if (!r2) { console.warn('R2 konfiqurasiya edilm?yib, bucket yoxlamas? oturuldu.'); return; }
  try {
    await r2.send(new HeadBucketCommand({ Bucket: R2_BUCKET_NAME }));
    console.log(`R2 bucket ?lcatand?r: ${R2_BUCKET_NAME}`);
  } catch (e) {
    console.warn(`R2 bucket yoxlanmad? (${R2_BUCKET_NAME}):`, e.message || e);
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
    return res.status(401).json({ error: 'T?l?b? girisi t?l?b olunur v? ya sessiyan?n vaxt? bitib.' });
  }
  req.studentId = payload.sub;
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

function validateUploadMeta(fileType, file) {
  const ext = getExt(file.originalname);
  if (fileType === 'word') {
    if (!WORD_EXT.has(ext)) return 'Word sah?sin? yaln?z .doc, .docx v? ya .pdf format?nda fayl yukl?y? bil?rsiniz.';
    if (file.size > MAX_WORD_BYTES) return 'Word fayl? maksimum 1 MB ola bil?r.';
  } else if (fileType === 'slide') {
    if (!SLIDE_EXT.has(ext)) return 'Slayd yaln?z .ppt, .pptx v? ya .pdf format?nda ola bil?r.';
    if (file.size > MAX_SLIDE_BYTES) return 'Slayd fayl? maksimum 20 MB ola bil?r.';
  } else {
    return 'fileType yanl?sd?r (word v? ya slide olmal?d?r).';
  }
  return null;
}

async function storageRemove(paths) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilm?yib (.env).');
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
      if (errs.length) console.warn('R2 silm? x?tas?:', errs.map((e) => e.Key));
    } catch (e) {
      // Log but don't hard-fail the DB cleanup; orphaned storage can be reaped later.
      console.warn('R2 silm? x?tas?:', e.message || e, chunk);
    }
  }
}

async function storageUpload(storagePath, buffer, mimeType) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilm?yib (.env).');
  try {
    await r2.send(new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: storagePath,
      Body: buffer,
      ContentType: mimeType || 'application/octet-stream',
    }));
  } catch (e) {
    throw new Error('R2 yukl?m? x?tas?: ' + (e.message || e));
  }
}

async function storageSignedUrl(storagePath, expiresIn = 60) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilm?yib (.env).');
  try {
    return await getSignedUrl(
      r2,
      new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: storagePath }),
      { expiresIn }
    );
  } catch (e) {
    throw new Error('Signed URL x?tas?: ' + (e.message || e));
  }
}

async function storageDownload(storagePath) {
  if (!r2) throw new Error('R2 Storage konfiqurasiya edilm?yib (.env).');
  try {
    const out = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: storagePath }));
    const chunks = [];
    for await (const chunk of out.Body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  } catch (e) {
    throw new Error('R2 download x?tas?: ' + (e.message || e));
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
    if (!ADMIN_PASSWORD) return res.status(500).json({ error: 'ADMIN_PASSWORD t?yin edilm?yib.' });
    if (!password || !timingSafeEqualText(password, ADMIN_PASSWORD)) {
      markFailure(req);
      return res.status(401).json({ error: 'Sifr? yanl?sd?r.' });
    }
    markSuccess(req);
    res.json({ ok: true });
  }
);

// ---------- API: Students (Admin) ----------
app.get('/api/admin/students', requireAdmin, async (req, res) => {
  try {
    const { rows } = await db(
      `SELECT id, first_name, last_name, is_starred, created_at
       FROM students ORDER BY last_name ASC, first_name ASC`
    );
    res.json({ students: rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/students', requireAdmin, async (req, res) => {
  try {
    const { firstName, lastName, fin, starred } = req.body || {};
    const fn = normalizePerson(firstName);
    const ln = normalizePerson(lastName);
    const finNorm = normalizeFin(fin);
    if (!fn || !ln || !finNorm) return res.status(400).json({ error: 'Ad, soyad v? FIN t?l?b olunur.' });
    if (fn.length > 100 || ln.length > 100 || finNorm.length > 100) return res.status(400).json({ error: 'Sah?l?r cox uzundur.' });
    if (finNorm.length < 5) return res.status(400).json({ error: 'FIN kod cox q?sad?r.' });

    // Prevent duplicate (same name + same FIN)
    const existing = await getStudentByIdentity(fn, ln, finNorm);
    if (existing) return res.status(409).json({ error: 'Bu t?l?b? art?q movcuddur.' });

    const hash = await bcrypt.hash(finNorm, 10);
    const { rows } = await db(
      `INSERT INTO students (first_name, last_name, fin_hash, is_starred)
       VALUES ($1, $2, $3, $4) RETURNING id, first_name, last_name, is_starred, created_at`,
      [fn, ln, hash, !!starred]
    );
    res.status(201).json({ student: rows[0] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Bulk add students: accepts { lines: "Ad Soyad FIN\n..." } or { students: [{firstName,lastName,fin}, ...] }
app.post('/api/admin/students/bulk', requireAdmin, async (req, res) => {
  try {
    let items = [];
    if (Array.isArray(req.body?.students)) {
      items = req.body.students;
    } else if (typeof req.body?.lines === 'string') {
      const lines = req.body.lines.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const rawLine of lines) {
        // Optional leading '*' marks the student as starred/protected.
        const isStarredLine = rawLine.startsWith('*');
        const line = isStarredLine ? rawLine.slice(1).trim() : rawLine;
        // Expected: FirstName LastName FIN (FIN is last token)
        const parts = line.split(/\s+/);
        if (parts.length < 3) {
          items.push({ _raw: rawLine, _error: 'Format: Ad Soyad FIN' });
          continue;
        }
        const fin = parts.pop();
        const firstName = parts.shift();
        const lastName = parts.join(' '); // allow multi-part last names
        items.push({ firstName, lastName, fin, starred: isStarredLine });
      }
    } else {
      return res.status(400).json({ error: 'students v? ya lines gond?rin.' });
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
        results.errors.push({ line: `${it.firstName || ''} ${it.lastName || ''}`.trim(), error: 'Bos v? ya cox uzun sah?' });
        continue;
      }
      const existing = await getStudentByIdentity(fn, ln, finNorm);
      if (existing) {
        results.skipped++;
        continue;
      }
      const hash = await bcrypt.hash(finNorm, 10);
      await db(
        `INSERT INTO students (first_name, last_name, fin_hash, is_starred) VALUES ($1, $2, $3, $4)`,
        [fn, ln, hash, !!it.starred]
      );
      results.added++;
    }
    res.json(results);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Toggle star/protection for a student
app.patch('/api/admin/students/:id/star', requireAdmin, async (req, res) => {
  try {
    const { starred } = req.body || {};
    const { rows } = await db(
      `UPDATE students SET is_starred = $1 WHERE id = $2 RETURNING id, first_name, last_name, is_starred`,
      [!!starred, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Tal?b? tap?lmad?.' });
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
    await storageRemove(subs.map((s) => s.storage_path));
    await db(`DELETE FROM students WHERE id = $1`, [id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- API: Subjects ----------
app.get('/api/subjects', async (req, res) => {
  try {
    const { rows } = await db(
      `SELECT s.id, s.name, s.created_at,
              COALESCE(COUNT(sub.id), 0)::int AS file_count,
              COALESCE(SUM(sub.file_size), 0)::bigint AS total_bytes
       FROM subjects s
       LEFT JOIN submissions sub ON sub.subject_id = s.id
       GROUP BY s.id
       ORDER BY s.created_at DESC`
    );
    res.json({ subjects: rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/subjects', requireAdmin, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'F?nn ad? t?l?b olunur.' });
    if (name.length > 200) return res.status(400).json({ error: 'F?nn ad? cox uzundur.' });
    const { rows } = await db(
      `INSERT INTO subjects (name) VALUES ($1) RETURNING id, name, created_at`,
      [name]
    );
    res.status(201).json({ subject: rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Bu adda f?nn art?q var.' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/admin/subjects/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'F?nn ad? t?l?b olunur.' });
    if (name.length > 200) return res.status(400).json({ error: 'F?nn ad? cox uzundur.' });
    const { rows } = await db(
      `UPDATE subjects SET name = $1 WHERE id = $2 RETURNING id, name, created_at`,
      [name, id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'F?nn tap?lmad?.' });
    res.json({ subject: rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Bu adda f?nn art?q var.' });
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/admin/subjects/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    // Delete files in storage for this subject
    const { rows: subs } = await db(`SELECT storage_path FROM submissions WHERE subject_id = $1`, [id]);
    await storageRemove(subs.map((s) => s.storage_path));
    await db(`DELETE FROM subjects WHERE id = $1`, [id]);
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
        return res.status(401).json({ error: 'M?lumatlar tap?lmad?. Ad, soyad v? FIN kodu yoxlay?n.' });
      }
      markSuccess(req);
      res.json({
        student: {
          id: student.id,
          firstName: student.first_name,
          lastName: student.last_name,
        },
        token: signStudentToken(student.id), // signed + expiring session
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }
);

// ---------- API: Student submissions (own) ----------
app.get('/api/my/submissions', requireStudentAuth, async (req, res) => {
  try {
    const { subjectId } = req.query;
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanl?s subjectId format?.' });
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
    if (!isUuid(subjectId)) return res.status(400).json({ error: 'Yanl?s subjectId format?.' });
    if (!file) return res.status(400).json({ error: 'Fayl secilm?yib.' });

    // Repair multipart filename encoding before validation / storage key creation
    if (file.originalname) file.originalname = fixFilenameEncoding(file.originalname);

    const validationError = validateUploadMeta(fileType, file);
    if (validationError) return res.status(400).json({ error: validationError });

    // Verify subject exists
    const subRes = await db(`SELECT id, name FROM subjects WHERE id = $1`, [subjectId]);
    if (!subRes.rows[0]) return res.status(404).json({ error: 'F?nn tap?lmad?.' });

    // Verify student exists
    const stuRes = await db(`SELECT id, first_name, last_name FROM students WHERE id = $1`, [req.studentId]);
    if (!stuRes.rows[0]) return res.status(401).json({ error: 'T?l?b? tap?lmad?. Yenid?n daxil olun.' });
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
      return res.json({ submission: rows[0], replaced: true });
    } else {
      const { rows } = await db(
        `INSERT INTO submissions (student_id, subject_id, file_type, original_name, storage_path, file_size, mime_type)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, file_type, original_name, file_size, created_at, updated_at`,
        [req.studentId, subjectId, fileType, file.originalname, storagePath, file.size, file.mimetype || null]
      );
      return res.status(201).json({ submission: rows[0], replaced: false });
    }
  } catch (e) {
    console.error('Upload error:', e);
    res.status(500).json({ error: e.message || 'Yukl?m? zaman? x?ta bas verdi.' });
  }
});

// Student deletes own submission
app.delete('/api/submissions/:id', requireStudentAuth, async (req, res) => {
  try {
    const sub = await getOwnedSubmission(req.params.id, req.studentId);
    if (!sub) return res.status(404).json({ error: 'Fayl tap?lmad?.' });
    await storageRemove([sub.storage_path]);
    await db(`DELETE FROM submissions WHERE id = $1`, [sub.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Student download own submission (signed URL redirect)
app.get('/api/submissions/:id/download', requireStudentAuth, async (req, res) => {
  try {
    const sub = await getOwnedSubmission(req.params.id, req.studentId);
    if (!sub) return res.status(404).json({ error: 'Fayl tap?lmad?.' });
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
    const subRes = await db(`SELECT id, name FROM subjects WHERE id = $1`, [subjectId]);
    if (!subRes.rows[0]) return res.status(404).json({ error: 'F?nn tap?lmad?.' });

    const studentsRes = await db(
      `SELECT id, first_name, last_name FROM students ORDER BY last_name ASC, first_name ASC`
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
        submittedCount: count,
        status: `${count}/2`,
        word,
        slide,
      };
    });

    const submittedStudents = rows.filter((r) => r.submittedCount > 0).length;
    res.json({
      subject: subRes.rows[0],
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
    if (!sub) return res.status(404).json({ error: 'Fayl tap?lmad?.' });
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
    if (!sub) return res.status(404).json({ error: 'Fayl tap?lmad?.' });
    await storageRemove([sub.storage_path]);
    await db(`DELETE FROM submissions WHERE id = $1`, [sub.id]);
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
    // Supabase remove supports up to 1000 paths per call; chunk it
    const paths = rows.map((r) => r.storage_path).filter(Boolean);
    for (let i = 0; i < paths.length; i += 500) {
      await storageRemove(paths.slice(i, i + 500));
    }
    await db(`DELETE FROM submissions`);
    res.json({ ok: true, deleted: rows.length });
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

async function streamSubjectZip(subjectId, res) {
  const subRes = await db(`SELECT id, name FROM subjects WHERE id = $1`, [subjectId]);
  const subject = subRes.rows[0];
  if (!subject) {
    res.status(404).json({ error: 'F?nn tap?lmad?.' });
    return;
  }

  const { rows: files } = await db(
    `SELECT sub.id, sub.original_name, sub.storage_path, sub.file_type,
            st.id AS student_id, st.first_name, st.last_name
     FROM submissions sub
     JOIN students st ON st.id = sub.student_id
     WHERE sub.subject_id = $1
     ORDER BY st.last_name ASC, st.first_name ASC, sub.file_type ASC`,
    [subjectId]
  );

  const zipName = `${subject.name || 'fenn'}.zip`;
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
        archive.append(`Fayl yukl?n? bilm?di: ${f.original_name}\nS?b?b: ${e.message}`, {
          name: `${sanitizeName(subject.name)}/${folder}/_XETA.txt`,
        });
      }
    }
  }

  await archive.finalize();
}

async function streamAllZip(res) {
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
       WHERE sub.subject_id = $1
       ORDER BY st.last_name ASC, st.first_name ASC`,
      [subject.id]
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
          archive.append(`Fayl yukl?n? bilm?di: ${f.original_name}\nS?b?b: ${e.message}`, {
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
    await streamSubjectZip(req.params.id, res);
  } catch (e) {
    console.error('ZIP error:', e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// Admin: download all subjects as ZIP
app.get('/api/admin/download-all-zip', requireAdmin, async (req, res) => {
  try {
    await streamAllZip(res);
  } catch (e) {
    console.error('ZIP error:', e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

// ---------- Multer / general error handler ----------
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'Fayl cox boyukdur. Maksimum olcu: Word sah?si 1 MB, Slayd sah?si 20 MB.' });
  }
  if (err) {
    console.error('Server x?tas?:', err);
    return res.status(500).json({ error: err.message || 'Server x?tas? bas verdi.' });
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
  if (!DATABASE_URL) console.warn('X?B?RDARLIQ: DATABASE_URL t?yin edilm?yib.');
  if (!R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) console.warn('X?B?RDARLIQ: R2 acarlar? t?yin edilm?yib (R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).');
  if (!ADMIN_PASSWORD) console.warn('X?B?RDARLIQ: ADMIN_PASSWORD t?yin edilm?yib.');
  if (!SESSION_SECRET) {
    SESSION_SECRET = crypto.randomBytes(32).toString('hex');
    console.warn('X?B?RDARLIQ: SESSION_SECRET t?yin edilm?yib � muv?qq?ti acar istifad? olunur (restart-d? sessiyalar duballasacaq).');
  }

  // Make sure the star column exists on older databases too (idempotent).
  try {
    await db(`ALTER TABLE students ADD COLUMN IF NOT EXISTS is_starred BOOLEAN NOT NULL DEFAULT FALSE`);
  } catch (e) {
    console.warn('Ulduz sutunu ?lav? edilm?di:', e.message);
  }

  await ensureBucketExists();

  // Bind to 0.0.0.0 so the site is reachable from phone on the same Wi-Fi
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is? dusdu: http://localhost:${PORT}`);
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
    console.error('Server baslaya bilm?di:', e);
    process.exit(1);
  });
}





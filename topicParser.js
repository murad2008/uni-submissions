/**
 * Referat mövzularının çıxarılması: .docx (mammoth), şəkil (tesseract.js OCR)
 * və ya birbaşa yapışdırılmış mətn.
 *
 * Sillabus fayllarında mövzular müxtəlif cür yerləşə bilər:
 *   - "1. Mövzu" / "1.\tMövzu" / bir sətirdə bir neçə mövzu ("11. ... 12. ...")
 *   - cədvəldə nömrə ayrı xana, başlıq sonrakı xana ("1." \n "Mövzu mətni")
 *   - "REFERAT MÖVZULARI" başlığından sonra nömrəsiz sətir-sətir siyahı
 * Əvvəlcə "REFERAT MÖVZULARI" bölməsi ayırılır ki, təqvim planı, ədəbiyyat
 * və qiymətləndirmə cədvəlləri qarışmasın.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mammoth = require('mammoth');
const Tesseract = require('tesseract.js');

const OCR_LANG_PATH = path.join(os.tmpdir(), 'uni-submissions-tessdata');
fs.mkdirSync(OCR_LANG_PATH, { recursive: true });

const MAX_TOPICS = 500;
const MAX_TITLE = 500;

function getExt(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? String(name).slice(i).toLowerCase() : '';
}

// Baş hərflərdəki I/İ fərqini düzəldir: "REFERAT MÖVZULARI" ->
// "referat mövzuları", "TƏRTİB EDİLDİ" -> "tərtib edildi".
// Kiçik i və ı cədvəldə qorunur ki, "tərtib etdi" kimi sözlər pozulmasın.
function azLower(str) {
  return String(str || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'ı')
    .toLowerCase();
}

function cleanTitle(str) {
  return String(str || '').replace(/\s+/g, ' ').replace(/^[\s.;:,\-–—]+/, '').trim().slice(0, MAX_TITLE);
}

const HEADER_RE = /referat\s+mövzular[ıi]/i;
const FOOTER_RE = /^(?:tərtib\s+etdi|tərtib\s+edildi|tərtib\s+edən|tərtib\s+olundu|hazırladı|hazırlanmış)\b/;
const EXAM_HEADER_RE = /imtahanın\s+nəzəri\s+suallar/;
const HEADER_WORD_RE = /^(?:№|no\.?|n\.?|s\/n|mövzu|mövzular|mövzuların\s+ad[ıi]|mövzunun\s+ad[ıi](?:\s+və\s+plan[ıi])?|tələbənin\s+(?:soyad[ıi]\s+və\s+ad[ıi]|ad[ıi]\s+və\s+soyad[ıi])|soyad[ıi]\s+və\s+ad[ıi]|qrup|imza|bal|fəaliyyətlər|mövzu\s+\d{1,3}\.?|\d{1,3}\.?)$/;
const SUBTITLE_RE = /^.{2,90}\s*[-–—]\s*20\d{2}\s*\/\s*20\d{2}\s*$/;

function isNoiseLine(line) {
  const low = azLower(line).trim();
  return !low || FOOTER_RE.test(low) || HEADER_WORD_RE.test(low) || SUBTITLE_RE.test(low) || EXAM_HEADER_RE.test(low);
}

/**
 * Sillabusda "Referat mövzuları" başlığını tapıb yalnız o bölməni qaytarır
 * (sonrakı "Tərtib etdi" imzasına qədər). Başlıq yoxdursa bütün mətni qaytarır.
 */
function extractTopicSection(rawText) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').split('\n');
  const indexes = [];
  lines.forEach((line, i) => {
    if (HEADER_RE.test(azLower(line))) indexes.push(i);
  });
  if (!indexes.length) return { section: rawText || '', hasHeader: false };
  const start = indexes[indexes.length - 1] + 1;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (FOOTER_RE.test(azLower(lines[i]))) {
      end = i;
      break;
    }
  }
  return { section: lines.slice(start, end).join('\n'), hasHeader: true };
}

// "1. Başlıq", "1) Başlıq", "1 - Başlıq", "1:\tBaşlıq", həmçinin bir sətirdə
// bir neçə element: "11.Zeydel ... 12. Rekrusiv alqoritmlər"
const ITEM_START_RE = /(?:^|[\s;])([1-9]\d{0,2}(?:\s*[.):]\s*|\s+-\s+))(?=\p{L})/gu;

function parseInlineEntries(section) {
  const lines = section.split('\n');
  const titles = [];
  let continuations = null; // sonuncu mövzunun davam sətirləri

  for (const rawLine of lines) {
    const line = rawLine.replace(/\u00a0/g, ' ').trim();
    if (EXAM_HEADER_RE.test(azLower(line))) break;
    if (!line || isNoiseLine(line)) continue;

    ITEM_START_RE.lastIndex = 0;
    const matches = [...line.matchAll(ITEM_START_RE)];
    if (matches.length) {
      if (continuations && continuations.length && titles.length) {
        titles[titles.length - 1] = cleanTitle(titles[titles.length - 1] + ' ' + continuations.join(' '));
      }
      // Nömrədən əvvəlki mətn əvvəlki mövzunun davamı ola bilər
      if (titles.length) {
        const prefix = cleanTitle(line.slice(0, matches[0].index));
        if (prefix.length > 3 && !isNoiseLine(prefix)) {
          titles[titles.length - 1] = cleanTitle(titles[titles.length - 1] + ' ' + prefix);
        }
      }
      for (let i = 0; i < matches.length; i++) {
        const start = matches[i].index + matches[i][0].length;
        const end = i + 1 < matches.length ? matches[i + 1].index : line.length;
        const title = cleanTitle(line.slice(start, end));
        if (title) titles.push(title);
      }
      // Bir sətirdə bir neçə mövzu varsa, davam sətirləri sonuncuya aid deyil
      continuations = matches.length === 1 && titles.length ? [] : null;
    } else if (continuations && !/^\d{1,4}$/.test(line)) {
      continuations.push(line.replace(/\s+/g, ' '));
    }
  }
  if (continuations && continuations.length && titles.length) {
    titles[titles.length - 1] = cleanTitle(titles[titles.length - 1] + ' ' + continuations.join(' '));
  }
  return titles.slice(0, MAX_TOPICS).map((t, i) => ({ topic_number: i + 1, topic_title: t }));
}

/**
 * Cədvəldə nömrə ayrı sətirdə, mövzu başlığı sonrakı sətirdə olduqda:
 *   "1."  ->  ""  ->  "Diferensial tənliklərə aid əsas anlayışlar"
 */
function parseSplitEntries(section) {
  const lines = section.split('\n').map((l) => l.replace(/\u00a0/g, ' ').trim());
  const topics = [];
  let pending = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\u00a0/g, ' ').trim();
    if (EXAM_HEADER_RE.test(azLower(line))) break;
    if (!line) continue;
    if (/^\d{1,3}[.)]?$/.test(line)) {
      pending = true;
      continue;
    }
    if (isNoiseLine(line)) continue;
    if (pending) {
      const title = cleanTitle(line);
      if (title && title.length > 2) {
        topics.push(title);
        pending = false;
      }
    }
  }
  return topics.slice(0, MAX_TOPICS).map((t, i) => ({ topic_number: i + 1, topic_title: t }));
}

/**
 * Nömrələnmiş mövzuları mətndən ayırır.
 * Dəstəklənir: "1. Mövzu", "1) Mövzu", "1 - Mövzu", "2: Mövzu",
 * cədvəl tipli ayrılmış nömrə + başlıq və "REFERAT MÖVZULARI" bölməsində
 * nömrəsiz siyahı. Növbəti nömrəyə qədər əlavə sətirlər davam hesab olunur.
 */
function parseNumberedTopics(rawText) {
  const { section, hasHeader } = extractTopicSection(rawText);
  if (!section.trim()) return [];

  const inline = parseInlineEntries(section);
  if (inline.length >= 2) return inline;

  const split = parseSplitEntries(section);
  if (split.length >= 2) return split;

  // MPD kimi fayllarda "REFERAT MÖVZULARI" başlığından sonra nömrə yoxdur
  if (hasHeader) {
    const plain = [];
    for (const rawLine of section.split('\n')) {
      const line = rawLine.replace(/\u00a0/g, ' ').trim();
      if (EXAM_HEADER_RE.test(azLower(line))) break;
      if (line && !isNoiseLine(line)) plain.push(cleanTitle(line));
    }
    const cleanPlain = plain.filter((l) => l.length > 2);
    if (cleanPlain.length >= 2) {
      return cleanPlain.slice(0, MAX_TOPICS).map((t, i) => ({ topic_number: i + 1, topic_title: t }));
    }
  }
  return [];
}

async function extractTextFromTopicFile(file, options = {}) {
  const ext = getExt(file.originalname || '');
  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    return { text: result.value || '', source: 'docx' };
  }
  if (['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext)) {
    const lang = options.ocrLang || process.env.OCR_LANG || 'eng+aze';
    let worker;
    // Download traineddata from CDN, but cache it in os.tmpdir() instead of the repo folder
    const opts = { cachePath: OCR_LANG_PATH, logger: () => {} };
    try {
      worker = await Tesseract.createWorker(lang, 1, opts);
    } catch (_) {
      worker = await Tesseract.createWorker('eng', 1, opts);
    }
    try {
      const { data } = await worker.recognize(file.buffer);
      return { text: data.text || '', source: 'ocr', ocrLang: lang };
    } finally {
      await worker.terminate();
    }
  }
  const err = new Error('Yalnız .docx və ya şəkil (.jpg, .png) faylı yükləyə bilərsiniz.');
  err.status = 400;
  throw err;
}

module.exports = { parseNumberedTopics, extractTextFromTopicFile, extractTopicSection, azLower };

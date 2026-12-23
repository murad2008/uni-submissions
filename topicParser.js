/**
 * Referat mövzularının çıxarılması: .docx (mammoth), şəkil (tesseract.js OCR)
 * və ya birbaşa yapışdırılmış mətn.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mammoth = require('mammoth');
const Tesseract = require('tesseract.js');

const OCR_LANG_PATH = path.join(os.tmpdir(), 'uni-submissions-tessdata');
fs.mkdirSync(OCR_LANG_PATH, { recursive: true });

function getExt(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? String(name).slice(i).toLowerCase() : '';
}

/**
 * Nömrələnmiş mövzuları mətndən ayırır.
 * Dəstəklənir: "1. Mövzu", "1) Mövzu", "1 - Mövzu", "2: Mövzu".
 * Növbəti nömrəyə qədər olan əlavə sətirlər mövzunun davamı hesab olunur.
 */
function parseNumberedTopics(rawText) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  const topics = [];
  let current = null;
  const numRe = /^\s*(\d{1,3})\s*(?:[.)]|[:\-–—])\s+(.+?)\s*$/;
  const skipRe = /^(referat|mövzu|movzu|fənn|fenn|səhifə|sehife|page)\b/i;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\u00a0/g, ' ').trim();
    if (!line) continue;
    const m = line.match(numRe);
    if (m) {
      const title = m[2].replace(/\s+/g, ' ').trim();
      if (title) {
        topics.push({ topic_number: topics.length + 1, topic_title: title.slice(0, 500) });
        current = topics[topics.length - 1];
      }
    } else if (current && line.length <= 200 && !skipRe.test(line)) {
      current.topic_title = (current.topic_title + ' ' + line.replace(/\s+/g, ' ')).trim().slice(0, 500);
    }
  }
  return topics;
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

module.exports = { parseNumberedTopics, extractTextFromTopicFile };

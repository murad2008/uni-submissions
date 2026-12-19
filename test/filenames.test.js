const test = require('node:test');
const assert = require('node:assert/strict');
const { ServerResponse } = require('node:http');
const {
  fixFilenameEncoding,
  safeFileName,
  contentDisposition,
} = require('../server.js');

const AZ_NAMES = [
  'tapşırıq.docx',
  'müasir proqramlaşdırma.pptx',
  'Əsaslar və icmal.pdf',
  'İcra hesabatı.docx',
  'Fənn_Ödev_Ümumi.pptx',
];

// Busboy 0.x (multer 1.x) decodes UTF-8 filename bytes as latin1.
function asMultipartFilename(name) {
  return Buffer.from(name, 'utf8').toString('latin1');
}

test('Azerbaijani filenames are repaired after multipart decoding', () => {
  for (const name of AZ_NAMES) {
    assert.equal(fixFilenameEncoding(asMultipartFilename(name)), name);
  }
});

test('correct UTF-8, ASCII and genuine latin1 names are left untouched', () => {
  for (const name of AZ_NAMES) {
    assert.equal(fixFilenameEncoding(name), name);
  }
  assert.equal(fixFilenameEncoding('report.docx'), 'report.docx');
  assert.equal(fixFilenameEncoding('café.docx'), 'café.docx');
});

test('storage keys are ASCII-only, lowercase and keep the extension', () => {
  for (const name of AZ_NAMES) {
    const key = safeFileName(asMultipartFilename(name));
    assert.match(key, /^[\x20-\x7e]+$/);
    assert.equal(key, key.toLowerCase());
  }
  assert.equal(safeFileName(asMultipartFilename('tapşırıq.docx')), 'tapsiriq.docx');
  assert.equal(safeFileName('Rəqəmsal İqtisadiyyat.PPTX'), 'reqemsal_iqtisadiyyat.pptx');
});

test('Content-Disposition is valid for Azerbaijani subject names', () => {
  const header = contentDisposition('Əsaslar və icmal.zip');
  assert.match(header, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
  assert.match(header, /^[\x20-\x7e]+$/);
  const res = new ServerResponse({ setHeader() {} });
  assert.doesNotThrow(() => res.setHeader('Content-Disposition', header));
});

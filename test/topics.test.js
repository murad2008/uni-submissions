const test = require('node:test');
const assert = require('node:assert/strict');
const { parseNumberedTopics } = require('../topicParser');

test('parses numbered docx/OCR topics and joins continuation lines', () => {
  const text = [
    'Referat mövzuları',
    '1. Azərbaycanın iqtisadi inkişafı',
    '2) Bank sistemində islahatlar',
    '3 - Rəqəmsal iqtisadiyyatın',
    'perspektivləri',
    '4: Beynəlxalq ticarət',
  ].join('\n');
  const topics = parseNumberedTopics(text);
  assert.deepEqual(topics, [
    { topic_number: 1, topic_title: 'Azərbaycanın iqtisadi inkişafı' },
    { topic_number: 2, topic_title: 'Bank sistemində islahatlar' },
    { topic_number: 3, topic_title: 'Rəqəmsal iqtisadiyyatın perspektivləri' },
    { topic_number: 4, topic_title: 'Beynəlxalq ticarət' },
  ]);
});

test('returns empty array for unnumbered text', () => {
  assert.deepEqual(parseNumberedTopics('Mövzu siyahısı yoxdur\nSadəcə mətn'), []);
});

test('ignores years and whitespace-only lines, caps title length', () => {
  const topics = parseNumberedTopics('2024\n\n  1.   Transaction   title   \n  2. ' + 'a'.repeat(600));
  assert.equal(topics.length, 2);
  assert.equal(topics[0].topic_title, 'Transaction title');
  assert.equal(topics[1].topic_title.length, 500);
});

test('isolates uppercase "REFERAT MÖVZULARI" section from syllabus noise', () => {
  const text = [
    'XV. Fənnin təqvim - tematik planı',
    '1. Mühazirə dərslərində fəal iştirak',
    'REFERAT MÖVZULARI.',
    'Dissertasiya mövzuları - 2025/2026',
    'Python haqqında ümumi məlumat. İlk proqram.',
    'Dəyişən anlayışı. Əsas dəyişən tiplər.',
    'Tərtib etdi: a.ü.f.d. Ü.C.Poladova',
  ].join('\n');
  assert.deepEqual(parseNumberedTopics(text), [
    { topic_number: 1, topic_title: 'Python haqqında ümumi məlumat. İlk proqram.' },
    { topic_number: 2, topic_title: 'Dəyişən anlayışı. Əsas dəyişən tiplər.' },
  ]);
});

test('parses table where number and title are separate cells/lines', () => {
  const text = [
    '“Diferensial tənliklər” fənni üzrə Referat mövzuları',
    '№',
    'Mövzuların adı',
    'Tələbənin soyadı və adı',
    '1.',
    '',
    'Diferensial tənliklərə aid əsas anlayışlar.Koşi məsələsi.',
    '2.',
    '',
    'Dəyişənlərinə ayrılan diferensial tənliklər',
    '“Diferensial tənliklər” fənnindən imtahanın nəzəri suallar.',
    'Bernulli tənliyinin tərifi və həll üsulu',
  ].join('\n');
  assert.deepEqual(parseNumberedTopics(text), [
    { topic_number: 1, topic_title: 'Diferensial tənliklərə aid əsas anlayışlar.Koşi məsələsi.' },
    { topic_number: 2, topic_title: 'Dəyişənlərinə ayrılan diferensial tənliklər' },
  ]);
});

test('parses tab-separated and multiple numbered items on one line', () => {
  const text = [
    'REFERAT MÖVZULARI.',
    '1.\tVerilənlərin strukturu və alqoritmlər',
    '2.\tAlqoritm anlayışı',
    '11.Zeydel üsulu       12. Rekrusiv alqoritmlər',
    'Tərtib edildi : Kazımov Ramin Əlyar oğlu',
  ].join('\n');
  assert.deepEqual(parseNumberedTopics(text), [
    { topic_number: 1, topic_title: 'Verilənlərin strukturu və alqoritmlər' },
    { topic_number: 2, topic_title: 'Alqoritm anlayışı' },
    { topic_number: 3, topic_title: 'Zeydel üsulu' },
    { topic_number: 4, topic_title: 'Rekrusiv alqoritmlər' },
  ]);
});

test('parses numbered table with "Mövzu N." group headings', () => {
  const text = [
    'REFERAT MÖVZULARI.',
    'Verilənlər bazası sistemləri - 2025/2026',
    '№',
    'Mövzular',
    'Mövzu 1.',
    '1',
    'Verilənlər bazasının əsas anlayışları və terminologiyası',
    '2',
    'İnformasiya sistemlərinin arxitekturası',
    'Tərtib etdi: S.E.Niyazi',
  ].join('\n');
  assert.deepEqual(parseNumberedTopics(text), [
    { topic_number: 1, topic_title: 'Verilənlər bazasının əsas anlayışları və terminologiyası' },
    { topic_number: 2, topic_title: 'İnformasiya sistemlərinin arxitekturası' },
  ]);
});

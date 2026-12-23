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

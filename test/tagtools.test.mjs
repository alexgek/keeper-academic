// Pure tag logic from public/tagtools.js (the DOM widget is not covered).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/tagtools.js';

const T = globalThis.KeeperTags;

const TAGS = [
  { name: 'research', count: 14 },
  { name: 'reserach', count: 2 },
  { name: 'Research', count: 1 },
  { name: 'social media', count: 6 },
  { name: 'social-media', count: 1 },
  { name: 'platform studies', count: 5 },
  { name: 'maps', count: 9 },
  { name: 'AI', count: 7 },
  { name: 'UI', count: 3 },
  { name: 'orphan', count: 0 }
];

test('splitTags trims, drops blanks and case-insensitive repeats', () => {
  assert.deepEqual(T.splitTags(' a, b ,, A ,  c  d '), ['a', 'b', 'c d']);
  assert.deepEqual(T.splitTags(''), []);
});

test('editDistance counts a transposition as one edit', () => {
  assert.equal(T.editDistance('reserach', 'research'), 1);
  assert.equal(T.editDistance('research', 'research'), 0);
  assert.equal(T.editDistance('media', 'mdia'), 1);
  assert.equal(T.editDistance('kitten', 'sitting'), 3);
  assert.equal(T.editDistance('abc', 'abcdefgh', 2), 3, 'stops early past max');
});

test('short tags are never treated as typos of each other', () => {
  assert.equal(T.closestTag('UI', TAGS.filter(t => t.name !== 'UI')), null);
});

test('closestTag finds the likely intended tag', () => {
  assert.equal(T.closestTag('reasearch', TAGS).name, 'research');
  assert.equal(T.closestTag('platfrom studies', TAGS).name, 'platform studies');
  assert.equal(T.closestTag('social_media', TAGS).name, 'social media', 'separator-only difference');
  assert.equal(T.closestTag('research', TAGS), null, 'existing tag is not a typo');
  assert.equal(T.closestTag('RESEARCH', TAGS), null, 'case variant is handled by findExisting');
  assert.equal(T.closestTag('ethnography', TAGS), null);
});

test('findExisting is case-insensitive and returns the stored spelling', () => {
  assert.equal(T.findExisting('  Maps ', TAGS).name, 'maps');
  assert.equal(T.findExisting('nothing', TAGS), null);
  assert.equal(T.findExisting('research', TAGS).name, 'research', 'exact spelling wins over a case variant');
  assert.equal(T.findExisting('Research', TAGS).name, 'Research');
});

test('suggestTags ranks prefix, then word-start, then fuzzy; hides unused tags', () => {
  const names = q => T.suggestTags(q, TAGS).map(t => t.name);
  assert.equal(names('res')[0], 'research', 'most-used prefix match first');
  assert.ok(names('media').includes('social media'), 'word-start match');
  assert.ok(names('platfrm').includes('platform studies'), 'fuzzy while typing');
  assert.ok(!names('orp').includes('orphan'), 'zero-count tags are not suggested');
  assert.deepEqual(names('').slice(0, 2), ['research', 'maps'], 'empty query = most used');
  assert.ok(!T.suggestTags('res', TAGS, { exclude: ['RESEARCH'] }).some(t => t.name === 'research'),
    'already-chosen tags are excluded case-insensitively');
});

test('findNearDuplicates proposes merging the rarer spelling into the common one', () => {
  const pairs = T.findNearDuplicates(TAGS);
  const find = (from) => pairs.find(p => p.from === from);
  assert.deepEqual(
    { to: find('Research').to, reason: find('Research').reason },
    { to: 'research', reason: 'case' }
  );
  assert.equal(find('reserach').to, 'research');
  assert.equal(find('reserach').reason, 'spelling');
  assert.equal(find('social-media').to, 'social media');
  assert.equal(find('social-media').reason, 'separator');
  assert.ok(!pairs.some(p => p.from === 'UI' || p.to === 'UI'), 'AI/UI not flagged');
  assert.ok(!pairs.some(p => p.from === 'orphan'), 'unused tags ignored');
  assert.equal(pairs[0].reason, 'case', 'case pairs listed first');
  assert.equal(pairs.filter(p => p.from === 'Research').length, 1, 'one suggestion per tag');
});

test('findNearDuplicates never points a cluster at the misspelling on a tie', () => {
  // research + Research together outnumber reserach, even though each single
  // spelling is used once.
  const pairs = T.findNearDuplicates([
    { name: 'Research', count: 1 }, { name: 'reserach', count: 1 }, { name: 'research', count: 1 }
  ]);
  assert.deepEqual(pairs.map(p => [p.from, p.to]).sort(), [['Research', 'research'], ['reserach', 'research']]);
});

test('normalizeTag collapses whitespace and caps length', () => {
  assert.equal(T.normalizeTag('  a   b  '), 'a b');
  assert.equal(T.normalizeTag('x'.repeat(200)).length, T.MAX_TAG_LENGTH);
});

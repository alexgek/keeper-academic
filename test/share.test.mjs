// URL extraction from share-sheet and clipboard text (public/share.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/share.js';

const { extractUrl } = globalThis.KeeperShare;

test('a bare URL comes back normalised', () => {
  assert.equal(extractUrl('https://example.org/a?b=1'), 'https://example.org/a?b=1');
});

test('the URL is found inside shared text', () => {
  assert.equal(extractUrl('Great piece on maps https://example.org/maps via @someone'), 'https://example.org/maps');
  assert.equal(extractUrl('Title\nhttps://example.org/x'), 'https://example.org/x');
});

test('trailing punctuation from prose is dropped', () => {
  assert.equal(extractUrl('Read this (https://example.org/x).'), 'https://example.org/x');
  assert.equal(extractUrl('“https://example.org/x”'), 'https://example.org/x');
});

test('balanced brackets inside a URL are kept', () => {
  assert.equal(extractUrl('https://en.wikipedia.org/wiki/Map_(disambiguation)'),
    'https://en.wikipedia.org/wiki/Map_(disambiguation)');
});

test('the first candidate with a URL wins; empty and junk are skipped', () => {
  assert.equal(extractUrl(null, '', 'no link here', 'see http://example.org/y'), 'http://example.org/y');
  assert.equal(extractUrl('javascript:alert(1)', 'ftp://example.org'), '');
  assert.equal(extractUrl(), '');
});

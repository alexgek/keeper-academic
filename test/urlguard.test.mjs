// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicHttpUrl } from '../src/urlguard.js';

const PUBLIC = [
  'https://example.com/article',
  'http://example.com',
  'https://sub.example.co.uk/x?y=1',
  'http://172.32.0.1/',          // just outside the 172.16/12 private block
  'http://[2606:4700::1]/'
];

const BLOCKED = [
  'http://localhost/',
  'http://127.0.0.1/',
  'http://127.0.0.2/',           // the whole /8, not just .1
  'http://2130706433/',          // decimal form, normalized to 127.0.0.1
  'http://0177.0.0.1/',          // octal form
  'http://127.1/',               // short form
  'http://0.0.0.0/',
  'http://[::]/',
  'http://[::1]/',
  'http://[::ffff:127.0.0.1]/',  // IPv4-mapped IPv6
  'http://[fd00::1]/',           // unique local
  'http://[fe80::1]/',           // link-local
  'http://169.254.169.254/latest/meta-data/',
  'http://10.0.0.5/',
  'http://172.16.0.1/',
  'http://192.168.1.1/',
  'http://100.64.0.1/',          // CGNAT
  'http://box.local/',
  'http://svc.internal/',
  'javascript:alert(1)',
  'file:///etc/passwd',
  'data:text/html,x',
  'not a url',
  ''
];

test('public URLs are allowed', () => {
  for (const url of PUBLIC) assert.equal(isPublicHttpUrl(url), true, url);
});

test('private, loopback, and non-HTTP URLs are blocked', () => {
  for (const url of BLOCKED) assert.equal(isPublicHttpUrl(url), false, url);
});

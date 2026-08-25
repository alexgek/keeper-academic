// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, textToHtml } from '../src/html.js';

test('escapeHtml neutralizes markup characters', () => {
  assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
  assert.equal(escapeHtml('"q" \'s\''), '&quot;q&quot; &#39;s&#39;');
});

test('textToHtml escapes before adding structure', () => {
  const out = textToHtml('Line one\nstill one\n\n<script>alert(1)</script>');
  assert.ok(out.includes('<br>'), 'single newline becomes a break');
  assert.ok(out.includes('</p><p>'), 'blank line becomes a paragraph break');
  assert.ok(!out.includes('<script>'), 'source markup does not survive');
  assert.ok(out.includes('&lt;script&gt;'));
});

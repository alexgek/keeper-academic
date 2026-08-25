// Shared HTML-escaping helpers for content the Worker stores or emits.
//
// Kept in one place so the escaping rules cannot drift between the fallback
// content in fetcher.js and the PDF text in index.js — the same drift that let
// two copies of the SSRF check diverge.

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Wrap extracted plain text as display HTML: blank lines become paragraph
// breaks, single newlines become <br>. Escaped first, so nothing in the source
// text can introduce markup.
export function textToHtml(text) {
  return `<div class="extracted-text"><p>${escapeHtml(text)
    .replace(/\n\n+/g, '</p><p>')
    .replace(/\n/g, '<br>')}</p></div>`;
}

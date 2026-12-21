let currentView = 'unread';
let currentTag = null;
let currentSource = '';
let currentArticle = null;
let allArticles = [];
let allTags = [];
let zoteroPreviewItems = [];
let tagFields = {}; // chip tag fields from tagtools.js, keyed by where they live

const ICONS = {
  star: '<svg class="icon" aria-hidden="true"><use href="#i-star"/></svg>',
  done: '<svg class="icon" aria-hidden="true"><use href="#i-done"/></svg>',
  undo: '<svg class="icon" aria-hidden="true"><use href="#i-undo"/></svg>'
};

// "Done" is a reading status, not a separate flag: read and reviewed articles
// leave My list for the Done view. Mirrors DONE_STATUSES in src/database.js.
const DONE_STATUSES = ['read', 'reviewed'];
const isDone = (article) => DONE_STATUSES.includes(article.reading_status);
const doneLabel = (done) => done ? 'Move back to My list' : 'Mark as done';

// --- Auth helpers ---
function getToken() {
  return localStorage.getItem('keeper_token') || '';
}

function authFetch(url, options = {}) {
  const token = getToken();
  if (token) {
    options.headers = options.headers || {};
    options.headers['Authorization'] = `Bearer ${token}`;
  }
  return fetch(url, options).then(res => {
    if (res.status === 401) {
      localStorage.removeItem('keeper_token');
      showLoginScreen();
      throw new Error('Unauthorized');
    }
    return res;
  });
}

function showLoginScreen() {
  document.getElementById('loginScreen').classList.remove('hidden');
  document.querySelector('.app').style.display = 'none';
}

async function checkAuth() {
  const token = getToken();
  try {
    const res = await fetch('/api/tags', {
      headers: token ? { 'Authorization': `Bearer ${token}` } : {}
    });
    if (res.status === 401) {
      showLoginScreen();
      return false;
    }
    return true;
  } catch {
    return true; // network error, try anyway
  }
}

function initLogin() {
  const loginBtn = document.getElementById('loginBtn');
  const loginInput = document.getElementById('loginToken');
  const loginError = document.getElementById('loginError');

  async function attemptLogin() {
    const token = loginInput.value.trim();
    if (!token) return;

    try {
      const res = await fetch('/api/tags', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) {
        loginError.style.display = 'block';
        return;
      }
      localStorage.setItem('keeper_token', token);
      // A link shared to mobile.html before logging in waits here; take the
      // user straight back to it.
      const pending = localStorage.getItem('keeper_pending_url');
      if (pending) {
        localStorage.removeItem('keeper_pending_url');
        window.location.href = '/mobile.html?url=' + encodeURIComponent(pending);
        return;
      }
      document.getElementById('loginScreen').classList.add('hidden');
      document.querySelector('.app').style.display = 'flex';
      loginError.style.display = 'none';
      initEventListeners();
      loadArticles();
      loadTags();
    } catch {
      loginError.style.display = 'block';
    }
  }

  // The button is the form's submit button, so Enter and tap both land here.
  loginBtn.closest('form').addEventListener('submit', attemptLogin);
}

// Initialize app
document.addEventListener('DOMContentLoaded', async () => {
  initLogin();
  const authed = await checkAuth();
  if (!authed) {
    document.getElementById('loginToken').focus();
    return;
  }

  initEventListeners();
  loadArticles();
  loadTags();
});

let listenersReady = false;

function initEventListeners() {
  if (listenersReady) return;
  listenersReady = true;

  // Tag fields with suggestions and typo checks (public/tagtools.js).
  // The sidebar form submits itself (see index.html); Enter on an empty tag
  // field saves as well.
  const getTags = () => allTags;
  tagFields.add = KeeperTags.attach(document.getElementById('addTagsInput'), {
    getTags, onSubmit: addArticle
  });
  tagFields.sheet = KeeperTags.attach(document.getElementById('sheetTags'), {
    getTags, quickContainer: document.getElementById('sheetQuickTags'),
    onSubmit: () => document.getElementById('saveSheetForm').requestSubmit()
  });
  tagFields.modal = KeeperTags.attach(document.getElementById('tagInput'), {
    getTags, quickContainer: document.getElementById('tagModalQuick'), onSubmit: addTags
  });

  // Navigation: the sidebar list on wide screens, the bottom bar on phones.
  document.querySelectorAll('.nav-item, .bottom-item[data-view]').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      setView(item.dataset.view);
    });
  });
  document.getElementById('bottomMoreBtn').addEventListener('click', toggleSidebar);
  document.getElementById('bottomSaveBtn').addEventListener('click', openSaveSheet);

  // Save sheet
  document.getElementById('saveSheetForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveFromSheet();
  });
  document.getElementById('sheetCancelBtn').addEventListener('click', closeSaveSheet);
  document.getElementById('sheetPasteBtn').addEventListener('click', pasteIntoSheet);

  // Tags: filter and tidy
  document.getElementById('tagFilter').addEventListener('input', renderTagList);
  document.getElementById('tidyTagsBtn').addEventListener('click', openTidyTags);
  document.getElementById('tidyCloseBtn').addEventListener('click', () => {
    document.getElementById('tidyModal').classList.add('hidden');
  });

  // Escape closes the topmost sheet, then the reader, then the drawer.
  // A tap on the dimmed area around a modal closes it too.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    const open = [...document.querySelectorAll('.modal:not(.hidden)')].pop();
    if (open) { open.classList.add('hidden'); return; }
    if (!document.getElementById('readerPanel').classList.contains('hidden')) { closeReader(); return; }
    closeSidebar();
  });
  // Only for the short sheets: a stray tap must not throw away a Range Vibe
  // or a Zotero preview.
  document.querySelectorAll('.modal.sheet, #tidyModal').forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });
  });

  // Search
  let searchTimeout;
  document.getElementById('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      if (e.target.value.trim()) {
        searchArticles(e.target.value);
      } else {
        loadArticles();
      }
    }, 300);
  });

  // View toggle
  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const layout = btn.dataset.layout;
      const list = document.getElementById('articlesList');
      list.className = layout === 'grid' ? 'articles-list grid-view' : 'articles-list list-view';
    });
  });

  // Mobile sidebar toggle
  document.getElementById('hamburgerBtn').addEventListener('click', toggleSidebar);
  document.getElementById('sidebarBackdrop').addEventListener('click', closeSidebar);

  // Reader panel
  document.getElementById('closeReader').addEventListener('click', closeReader);

  // Import modal
  document.getElementById('importBtn').addEventListener('click', () => {
    document.getElementById('modal').classList.remove('hidden');
  });
  document.getElementById('cancelImport').addEventListener('click', () => {
    document.getElementById('modal').classList.add('hidden');
  });
  document.getElementById('confirmImport').addEventListener('click', importFromPocket);

  // Tag modal
  document.getElementById('cancelTag').addEventListener('click', () => {
    document.getElementById('tagModal').classList.add('hidden');
  });
  document.getElementById('confirmTag').addEventListener('click', addTags);

  // Ollama settings modal
  document.getElementById('ollamaSettingsBtn').addEventListener('click', openOllamaSettings);
  document.getElementById('ollamaCancelBtn').addEventListener('click', () => {
    document.getElementById('ollamaModal').classList.add('hidden');
  });
  document.getElementById('ollamaSaveBtn').addEventListener('click', saveOllamaSettings);
  document.getElementById('ollamaTestBtn').addEventListener('click', testOllamaConnection);

  // Insights
  document.getElementById('generateInsightsBtn').addEventListener('click', generateArticleInsights);

  // Your take (notes). Ctrl/Cmd+Enter saves from any note box.
  document.getElementById('noteSaveBtn').addEventListener('click', saveNote);
  document.getElementById('noteCancelBtn').addEventListener('click', cancelNoteEdit);
  const onCtrlEnter = (el, fn) => el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); fn(); }
  });
  onCtrlEnter(document.getElementById('noteInput'), saveNote);
  onCtrlEnter(document.getElementById('addNoteInput'), addArticle);
  onCtrlEnter(document.getElementById('sheetNote'), () => document.getElementById('saveSheetForm').requestSubmit());

  // Range Vibe
  document.getElementById('rangeVibeBtn').addEventListener('click', () => {
    document.getElementById('rangeVibeResult').style.display = 'none';
    document.getElementById('rangeVibeModal').classList.remove('hidden');
  });
  document.getElementById('rangeVibeCloseBtn').addEventListener('click', () => {
    document.getElementById('rangeVibeModal').classList.add('hidden');
  });
  document.querySelectorAll('.range-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      const days = parseInt(btn.dataset.days);
      runRangeVibe(days);
    });
  });
  document.getElementById('rangeVibeCustomBtn').addEventListener('click', () => {
    const start = document.getElementById('rangeStart').value;
    const end = document.getElementById('rangeEnd').value;
    if (!start || !end) { showToast('Select both dates'); return; }
    runRangeVibe(null, new Date(start).getTime(), new Date(end + 'T23:59:59').getTime());
  });

  // Batch insights
  document.getElementById('batchInsightsBtn').addEventListener('click', startBatchInsights);

  // Source filters
  document.querySelectorAll('.source-filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.source-filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentSource = btn.dataset.source;
      closeSidebar();
      loadArticles();
    });
  });

  // Reading status
  document.getElementById('readingStatusSelect').addEventListener('change', async (e) => {
    if (!currentArticle) return;
    try {
      await authFetch(`/api/articles/${currentArticle.id}/reading-status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: e.target.value })
      });
      currentArticle.reading_status = e.target.value;
      renderDoneButton();
      showToast(`Status: ${e.target.value}`);
      loadArticles();
    } catch {
      showToast('Failed to update reading status');
    }
  });

  // Zotero
  document.getElementById('zoteroBtn').addEventListener('click', openZoteroModal);
  document.getElementById('zoteroCloseBtn').addEventListener('click', () => {
    document.getElementById('zoteroModal').classList.add('hidden');
  });
  document.getElementById('zoteroTestBtn').addEventListener('click', testZoteroConnection);
  document.getElementById('zoteroSaveBtn').addEventListener('click', saveZoteroSettings);
  document.getElementById('zoteroDisconnectBtn').addEventListener('click', disconnectZotero);

  // Zotero import tabs
  document.querySelectorAll('.zotero-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.zotero-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.zotero-tab-content').forEach(c => c.style.display = 'none');
      document.getElementById('zoteroTab' + capitalize(tab.dataset.tab)).style.display = 'flex';
    });
  });

  document.getElementById('zoteroPreviewDateBtn').addEventListener('click', previewZoteroByDate);
  document.getElementById('zoteroPreviewCollBtn').addEventListener('click', previewZoteroByCollection);
  document.getElementById('zoteroPreviewSearchBtn').addEventListener('click', previewZoteroBySearch);
  document.getElementById('zoteroImportBtn').addEventListener('click', importSelectedZotero);
  document.getElementById('zoteroSelectAll').addEventListener('change', (e) => {
    document.querySelectorAll('.zotero-preview-item input[type="checkbox"]').forEach(cb => {
      cb.checked = e.target.checked;
    });
  });

  // Check Ollama status on load
  updateOllamaStatus();

  // Research profile
  document.getElementById('profileBtn').addEventListener('click', openProfile);
  document.getElementById('profileCancelBtn').addEventListener('click', () => {
    document.getElementById('profileModal').classList.add('hidden');
  });
  document.getElementById('profileSaveBtn').addEventListener('click', saveProfile);
  document.getElementById('profileInput').addEventListener('input', updateProfileCount);
  loadProfile();
}

async function addArticle() {
  const input = document.getElementById('urlInput');
  const url = KeeperShare.extractUrl(input.value) || input.value.trim();
  if (!url) { input.focus(); return; }

  const noteInput = document.getElementById('addNoteInput');
  if (await saveArticle(url, tagFields.add.getValues(), noteInput.value)) {
    input.value = '';
    noteInput.value = '';
    tagFields.add.clear();
  }
}

// POST a link with tags and (optionally) your take. Returns true when the
// link is in the library afterwards — including when it was already there, in
// which case the tags and note are added to the existing entry rather than
// dropped.
async function saveArticle(url, tags, note = '') {
  note = (note || '').trim();
  try {
    showToast('Saving…');
    const response = await authFetch('/api/articles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, tags, note: note || undefined })
    });

    if (response.status === 409) {
      const { id } = await response.json();
      const added = [];
      if (id && tags.length) {
        for (const tag of tags) {
          await authFetch(`/api/articles/${id}/tags`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tag })
          });
        }
        added.push('tags');
      }
      if (id && note && await appendNote(id, note)) added.push('your take');
      showToast(added.length
        ? `Already in your library. Added ${added.join(' and ')}.`
        : 'Already in your library', { saved: added.length > 0 });
      loadArticles();
      loadTags();
      return true;
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `server answered ${response.status}`);
    }

    showToast('Saved', { saved: true });
    loadArticles();
    loadTags();
    return true;
  } catch (error) {
    showToast('Not saved: ' + error.message);
    return false;
  }
}

// --- Save sheet (phones; the bottom bar's Save button) ---

function openSaveSheet() {
  closeSidebar();
  document.getElementById('sheetUrl').value = '';
  document.getElementById('sheetNote').value = '';
  tagFields.sheet.clear();
  document.getElementById('saveSheet').classList.remove('hidden');
  document.getElementById('sheetUrl').focus();
}

function closeSaveSheet() {
  document.getElementById('saveSheet').classList.add('hidden');
}

// One tap instead of long-press → Paste. Firefox for Android shows its own
// small "Paste" confirmation the first time; that is the browser, not us.
async function pasteIntoSheet() {
  const field = document.getElementById('sheetUrl');
  try {
    const text = await navigator.clipboard.readText();
    const url = KeeperShare.extractUrl(text);
    if (url) {
      field.value = url;
      tagFields.sheet.focus();
    } else {
      showToast('The clipboard has no link in it');
      field.focus();
    }
  } catch {
    showToast('This browser did not allow reading the clipboard. Long-press the field to paste.');
    field.focus();
  }
}

async function saveFromSheet() {
  const field = document.getElementById('sheetUrl');
  const url = KeeperShare.extractUrl(field.value);
  if (!url) {
    showToast('That does not look like a link');
    field.focus();
    return;
  }
  const btn = document.getElementById('sheetSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    if (await saveArticle(url, tagFields.sheet.getValues(), document.getElementById('sheetNote').value)) closeSaveSheet();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save';
  }
}

// --- Views ---

function setView(view) {
  currentView = view;
  currentTag = null;
  document.querySelectorAll('.nav-item, .bottom-item[data-view]').forEach(i => {
    i.classList.toggle('active', i.dataset.view === view);
  });
  closeSidebar();
  closeReader();
  loadArticles();
  renderTagList();
}

const VIEW_NAMES = { unread: 'My list', favorites: 'Favourites', done: 'Done', notes: 'Notes' };

function renderActiveFilter() {
  const bar = document.getElementById('activeFilter');
  if (!currentTag) {
    bar.hidden = true;
    bar.textContent = '';
    return;
  }
  bar.innerHTML = `<span>Tagged</span><span class="tag"><span>${escapeHtml(currentTag)}</span></span>
    <button class="link-btn" type="button" onclick="filterByTag('${escapeJsAttr(currentTag)}')">Show all</button>`;
  bar.hidden = false;
}

async function loadArticles() {
  const list = document.getElementById('articlesList');
  list.innerHTML = '<div class="loading">Loading...</div>';

  try {
    let url = '/api/articles?';

    if (currentView === 'unread') {
      url += 'done=false';
    } else if (currentView === 'favorites') {
      url += 'favorite=true';
    } else if (currentView === 'done') {
      url += 'done=true';
    } else if (currentView === 'notes') {
      url += 'hasNote=true';
    }

    if (currentTag) {
      url += `&tag=${encodeURIComponent(currentTag)}`;
    }

    if (currentSource) {
      url += `&source=${encodeURIComponent(currentSource)}`;
    }

    // Counts first-or-alongside, so an empty My list can tell "nothing saved"
    // apart from "everything is done".
    const [response] = await Promise.all([authFetch(url), updateCounts()]);
    allArticles = await response.json();

    renderArticles(allArticles);
    renderActiveFilter();
  } catch (error) {
    list.innerHTML = '<div class="error">Failed to load articles</div>';
  }
}

async function searchArticles(query) {
  const list = document.getElementById('articlesList');
  list.innerHTML = '<div class="loading">Searching...</div>';

  try {
    const response = await authFetch(`/api/articles/search?q=${encodeURIComponent(query)}`);
    const articles = await response.json();
    renderArticles(articles);
  } catch (error) {
    list.innerHTML = '<div class="error">Search failed</div>';
  }
}

function renderArticles(articles) {
  const list = document.getElementById('articlesList');

  if (articles.length === 0) {
    list.innerHTML = emptyStateHtml();
    return;
  }

  list.innerHTML = articles.map(article => {
    const sourceBadge = article.source === 'zotero'
      ? '<span class="source-badge source-zotero">Zotero</span>'
      : article.source === 'vibe'
      ? '<span class="source-badge source-vibe">Vibe</span>'
      : '';
    const statusBadge = article.reading_status && article.reading_status !== 'unread'
      ? `<span class="reading-status-badge status-${escapeHtml(article.reading_status)}">${escapeHtml(article.reading_status)}</span>`
      : '';
    const fav = article.favorite ? 'Remove from favourites' : 'Add to favourites';
    const done = isDone(article);
    const doneTitle = doneLabel(done);
    return `
    <div class="article-card" data-id="${article.id}">
      <div class="article-header">
        <h3 class="article-title">${escapeHtml(article.title)}</h3>
        <div class="article-actions">
          <button onclick="toggleFavorite(${article.id}, ${article.favorite})" class="${article.favorite ? 'active' : ''}" aria-label="${fav}" title="${fav}" aria-pressed="${article.favorite ? 'true' : 'false'}">${ICONS.star}</button>
          <button onclick="toggleDone(${article.id}, ${done})" aria-label="${doneTitle}" title="${doneTitle}">${done ? ICONS.undo : ICONS.done}</button>
        </div>
      </div>
      <div class="article-meta">
        ${sourceBadge}
        ${article.site_name || article.publication ? `<span>${escapeHtml(article.site_name || article.publication)}</span>` : ''}
        ${article.reading_time ? `<span>${article.reading_time} min</span>` : ''}
        ${statusBadge}
      </div>
      <div class="article-excerpt">${escapeHtml(truncate(article.excerpt || article.abstract || '', 200))}</div>
      ${article.note ? `<div class="article-note"><span class="article-note-label">Your take</span> ${escapeHtml(truncate(article.note, 240))}</div>` : ''}
      ${article.tags ? `
        <div class="article-tags">
          ${article.tags.split(',').map(tag => `<span class="tag"><span onclick="filterByTag('${escapeJsAttr(tag)}')">${escapeHtml(tag)}</span><button class="tag-edit" onclick="event.stopPropagation();renameTag(${article.id},'${escapeJsAttr(tag)}')" title="Rename">✎</button><button class="tag-remove" onclick="event.stopPropagation();removeTag(${article.id},'${escapeJsAttr(tag)}')" title="Remove">×</button></span>`).join('')}
          <button class="add-tag-btn" onclick="openTagModal(${article.id})">+ Tag</button>
        </div>
      ` : `<div class="article-tags"><button class="add-tag-btn" onclick="openTagModal(${article.id})">+ Tag</button></div>`}
    </div>
  `;}).join('');

  // Add click listeners to cards
  document.querySelectorAll('.article-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (!e.target.closest('button') && !e.target.closest('.tag')) {
        openReader(parseInt(card.dataset.id));
      }
    });
  });
}

// An empty list is a prompt to act, and says which filter is emptying it.
function emptyStateHtml() {
  const search = document.getElementById('searchInput').value.trim();
  let title = 'Nothing saved yet';
  let text = 'Save a link and it will appear here, ready to read.';
  let action = '<button class="btn btn-primary" onclick="openSaveSheet()">Save a link</button>';
  if (search) {
    title = 'No matches';
    text = `Nothing in your library mentions “${escapeHtml(search)}”.`;
    action = '';
  } else if (currentTag) {
    title = 'Nothing here';
    text = `No ${currentView === 'done' ? 'finished ' : ''}articles are tagged “${escapeHtml(currentTag)}”${currentSource ? ' from this source' : ''}.`;
    action = `<button class="btn btn-secondary" onclick="filterByTag('${escapeJsAttr(currentTag)}')">Show all articles</button>`;
  } else if (currentView === 'notes') {
    title = 'No notes yet';
    text = 'Write your take when you save a link, or open any article and add one under “Your take”. Annotated articles collect here.';
  } else if (currentView === 'favorites') {
    title = 'No favourites yet';
    text = 'Tap the star on an article to keep it here.';
    action = '';
  } else if (currentView === 'unread' && !currentSource && libraryCounts && libraryCounts.done > 0) {
    title = 'All caught up';
    text = `Nothing left in My list. ${libraryCounts.done === 1 ? 'One article is' : `${libraryCounts.done} articles are`} in Done.`;
  } else if (currentView === 'done') {
    title = 'Nothing finished yet';
    text = 'Mark an article as done — or set it to Read or Reviewed — and it moves here, out of My list.';
    action = '';
  } else if (currentSource) {
    title = 'Nothing from this source';
    text = 'Choose All under Source to see everything.';
    action = '';
  }
  return `<div class="empty-state"><h2>${title}</h2><p>${text}</p>${action}</div>`;
}

async function openReader(id) {
  try {
    const response = await authFetch(`/api/articles/${id}`);
    currentArticle = await response.json();

    document.getElementById('readerTitle').textContent = currentArticle.title;
    document.getElementById('readerAuthor').textContent = currentArticle.author || '';
    document.getElementById('readerSite').textContent = currentArticle.site_name || currentArticle.publication || '';
    document.getElementById('readerTime').textContent = currentArticle.reading_time ? `${currentArticle.reading_time} min read` : '';
    document.getElementById('readerBody').innerHTML = sanitizeHtml(currentArticle.content || (currentArticle.abstract ? `<div class="abstract-display"><h3>Abstract</h3><p>${escapeHtml(currentArticle.abstract)}</p></div>` : '<p>No content available</p>'));
    // Only ever hand the browser an http(s) URL — Pocket/Zotero imports can
    // carry javascript: and data: URLs, which would execute on click.
    document.getElementById('originalLink').href = safeExternalHref(currentArticle.url);

    // Source badge
    const badge = document.getElementById('readerSourceBadge');
    if (currentArticle.source === 'zotero') {
      badge.textContent = 'Zotero';
      badge.className = 'source-badge source-zotero';
      badge.style.display = '';
    } else if (currentArticle.source === 'vibe') {
      badge.textContent = 'Vibe';
      badge.className = 'source-badge source-vibe';
      badge.style.display = '';
    } else {
      badge.style.display = 'none';
    }

    // Hide article-specific features for vibe entries
    const isVibe = currentArticle.source === 'vibe';
    document.getElementById('readingStatusSelect').style.display = isVibe ? 'none' : '';
    document.getElementById('originalLink').style.display = isVibe ? 'none' : '';
    document.getElementById('insightsSection').style.display = isVibe ? 'none' : '';

    // Academic metadata
    const acadMeta = document.getElementById('readerAcademicMeta');
    if (currentArticle.source === 'zotero' && (currentArticle.doi || currentArticle.publication || currentArticle.item_type)) {
      document.getElementById('readerDoi').textContent = currentArticle.doi || '';
      document.getElementById('readerDoi').dataset.label = currentArticle.doi ? 'DOI: ' : '';
      document.getElementById('readerPublication').textContent = currentArticle.publication || '';
      document.getElementById('readerPublication').dataset.label = currentArticle.publication ? 'Publication: ' : '';
      document.getElementById('readerItemType').textContent = currentArticle.item_type || '';
      document.getElementById('readerItemType').dataset.label = currentArticle.item_type ? 'Type: ' : '';
      acadMeta.style.display = '';
    } else {
      acadMeta.style.display = 'none';
    }

    // Fetch full text button for academic papers without content
    const fetchFullTextEl = document.getElementById('fetchFullTextRow');
    const hasMinimalContent = !currentArticle.content || currentArticle.word_count < 100;
    if (currentArticle.source === 'zotero' && hasMinimalContent && (currentArticle.doi || currentArticle.zotero_key)) {
      fetchFullTextEl.style.display = '';
      fetchFullTextEl.innerHTML = `
        <label class="btn btn-primary btn-small upload-pdf-btn">Upload PDF<input type="file" accept=".pdf" onchange="uploadPdf(this)" style="display:none;" /></label>
        <button class="btn btn-secondary btn-small" onclick="fetchFullText()">Auto-fetch</button>`;
    } else {
      fetchFullTextEl.style.display = 'none';
    }

    // Reading status
    document.getElementById('readingStatusSelect').value = currentArticle.reading_status || 'unread';

    // Update action buttons
    const favBtn = document.getElementById('favoriteBtn');
    favBtn.classList.toggle('active', currentArticle.favorite === 1);
    favBtn.setAttribute('aria-pressed', currentArticle.favorite === 1 ? 'true' : 'false');
    favBtn.setAttribute('aria-label', currentArticle.favorite ? 'Remove from favourites' : 'Add to favourites');
    renderDoneButton();
    favBtn.title = favBtn.getAttribute('aria-label');

    // Render tags
    const tagsContainer = document.getElementById('readerTags');
    if (currentArticle.tags) {
      tagsContainer.innerHTML = currentArticle.tags.split(',').map(tag =>
        `<span class="tag"><span>${escapeHtml(tag)}</span><button class="tag-edit" onclick="renameTag(${currentArticle.id},'${escapeJsAttr(tag)}')" title="Rename">✎</button><button class="tag-remove" onclick="removeTag(${currentArticle.id},'${escapeJsAttr(tag)}')" title="Remove">×</button></span>`
      ).join('') + '<button class="add-tag-btn" onclick="openTagModal(' + currentArticle.id + ')">+ Tag</button>';
    } else {
      tagsContainer.innerHTML = '<button class="add-tag-btn" onclick="openTagModal(' + currentArticle.id + ')">+ Tag</button>';
    }

    document.getElementById('readerPanel').classList.remove('hidden');

    renderNote();

    // Load AI insights
    loadInsights(currentArticle.id);
    updateOllamaStatus();

    // Setup action listeners
    document.getElementById('favoriteBtn').onclick = () => toggleFavorite(currentArticle.id, currentArticle.favorite);
    document.getElementById('doneBtn').onclick = () => toggleDone(currentArticle.id, isDone(currentArticle));
    document.getElementById('deleteBtn').onclick = () => deleteArticle(currentArticle.id);
  } catch (error) {
    showToast('Failed to load article');
  }
}

// --- Your take (notes) ---
//
// One note per article, written by you. Shown in the reader and on cards,
// searchable, and passed to the model with the article when generating
// insights, so the AI can respond to what you think.

function formatNoteDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// Plain text with paragraph breaks; no HTML from the note ever reaches the DOM.
function noteHtml(text) {
  return text.split(/\n{2,}/).map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
}

function renderNote() {
  const view = document.getElementById('noteView');
  const edit = document.getElementById('noteEdit');
  const date = document.getElementById('noteDate');
  const note = currentArticle && currentArticle.note;
  edit.hidden = true;
  view.hidden = false;
  if (note) {
    date.textContent = formatNoteDate(currentArticle.note_updated_at);
    view.innerHTML = `<div class="note-text">${noteHtml(note)}</div>
      <div class="note-actions"><button type="button" class="btn btn-secondary btn-small" onclick="editNote()">Edit</button>
      <button type="button" class="link-btn" onclick="deleteNote()">Remove</button></div>`;
  } else {
    date.textContent = '';
    view.innerHTML = '<button type="button" class="btn btn-secondary btn-small" onclick="editNote()">Add your take</button>';
  }
}

function editNote() {
  const input = document.getElementById('noteInput');
  input.value = (currentArticle && currentArticle.note) || '';
  document.getElementById('noteView').hidden = true;
  document.getElementById('noteEdit').hidden = false;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function cancelNoteEdit() {
  renderNote();
}

async function putNote(articleId, note) {
  const res = await authFetch(`/api/articles/${articleId}/note`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note })
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(error.error || `server answered ${res.status}`);
  }
  return res.json();
}

async function saveNote() {
  if (!currentArticle) return;
  const articleId = currentArticle.id;
  const note = document.getElementById('noteInput').value.trim();
  if (note === (currentArticle.note || '')) { renderNote(); return; }
  const btn = document.getElementById('noteSaveBtn');
  btn.disabled = true;
  try {
    const updated = await putNote(articleId, note || null);
    if (currentArticle && currentArticle.id === articleId) {
      currentArticle.note = updated.note;
      currentArticle.note_updated_at = updated.note_updated_at;
      renderNote();
      markInsightsStale();
    }
    showToast(note ? 'Your take is saved' : 'Your take was removed', { saved: !!note });
    loadArticles();
  } catch (error) {
    showToast('Not saved: ' + error.message);
  } finally {
    btn.disabled = false;
  }
}

async function deleteNote() {
  if (!currentArticle || !currentArticle.note) return;
  if (!confirm('Remove your take on this article?')) return;
  document.getElementById('noteInput').value = '';
  await saveNote();
}

// A link saved again with a note: keep what was already written and add the
// new text below it, unless it is the same text.
async function appendNote(articleId, note) {
  try {
    const res = await authFetch(`/api/articles/${articleId}`);
    const existing = res.ok ? (await res.json()).note : null;
    if (existing && existing.includes(note)) return false;
    await putNote(articleId, existing ? `${existing}\n\n${note}` : note);
    return true;
  } catch {
    return false;
  }
}

// --- Mobile sidebar ---

const isMobileQuery = window.matchMedia('(max-width: 768px)');

function toggleSidebar() {
  const sidebar = document.querySelector('.sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  const open = sidebar.classList.toggle('sidebar-open');
  backdrop.classList.toggle('visible', open);
}

function closeSidebar() {
  document.querySelector('.sidebar').classList.remove('sidebar-open');
  document.getElementById('sidebarBackdrop').classList.remove('visible');
}

function closeReader() {
  document.getElementById('readerPanel').classList.add('hidden');
  currentArticle = null;
}

async function toggleFavorite(id, currentState) {
  try {
    await authFetch(`/api/articles/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorite: !currentState })
    });
    loadArticles();
    if (currentArticle && currentArticle.id === id) {
      openReader(id);
    }
  } catch (error) {
    showToast('Failed to update favorite');
  }
}

function renderDoneButton() {
  const btn = document.getElementById('doneBtn');
  const done = isDone(currentArticle);
  btn.innerHTML = done ? ICONS.undo : ICONS.done;
  btn.setAttribute('aria-label', doneLabel(done));
  btn.title = doneLabel(done);
}

// Marking done sets the status to Read; moving back sets it to Unread. Either
// way the article changes view, so the list reloads (and the counts with it).
async function toggleDone(id, currentlyDone) {
  const status = currentlyDone ? 'unread' : 'read';
  try {
    const res = await authFetch(`/api/articles/${id}/reading-status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
    if (!res.ok) throw new Error(String(res.status));
    showToast(currentlyDone ? 'Moved back to My list' : 'Marked as read');
    loadArticles();
    if (currentArticle && currentArticle.id === id) {
      if (currentlyDone) {
        currentArticle.reading_status = status;
        document.getElementById('readingStatusSelect').value = status;
        renderDoneButton();
      } else {
        closeReader();
      }
    }
  } catch (error) {
    showToast('Failed to update reading status');
  }
}

async function removeTag(articleId, tagName) {
  try {
    await authFetch(`/api/articles/${articleId}/tags/${encodeURIComponent(tagName)}`, {
      method: 'DELETE'
    });
    showToast(`Tag "${tagName}" removed`);
    loadArticles();
    loadTags();
    if (currentArticle && currentArticle.id === articleId) {
      openReader(articleId);
    }
  } catch (error) {
    showToast('Failed to remove tag');
  }
}

async function renameTag(articleId, oldName) {
  let newName = prompt(`Rename the tag “${oldName}” on this article to:`, oldName);
  newName = KeeperTags.normalizeTag(newName || '');
  if (!newName || newName === oldName) return;

  // Same typo check as the tag field: reuse an existing spelling, and ask
  // before creating a tag that is one slip away from an existing one.
  const others = allTags.filter(t => t.name !== oldName);
  const existing = KeeperTags.findExisting(newName, others);
  if (existing) {
    newName = existing.name;
  } else {
    const near = KeeperTags.closestTag(newName, others);
    if (near && confirm(`“${newName}” would be a new tag. Use the existing tag “${near.name}” instead?`)) {
      newName = near.name;
    }
  }

  try {
    await authFetch(`/api/articles/${articleId}/tags/${encodeURIComponent(oldName)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newName: newName.trim() })
    });
    showToast(`Tag renamed to "${newName.trim()}"`);
    loadArticles();
    loadTags();
    if (currentArticle && currentArticle.id === articleId) {
      openReader(articleId);
    }
  } catch (error) {
    showToast('Failed to rename tag');
  }
}

async function deleteArticle(id) {
  if (!confirm('Are you sure you want to delete this article?')) return;

  try {
    await authFetch(`/api/articles/${id}`, { method: 'DELETE' });
    showToast('Article deleted');
    closeReader();
    loadArticles();
    loadTags();
  } catch (error) {
    showToast('Failed to delete article');
  }
}

async function loadTags() {
  try {
    const response = await authFetch('/api/tags');
    allTags = await response.json();
    renderTagList();
    Object.values(tagFields).forEach(f => f.refresh());
    updateTidyButton();
  } catch (error) {
    console.error('Failed to load tags');
  }
}

function renderTagList() {
  const list = document.getElementById('tagsList');
  const q = document.getElementById('tagFilter').value;
  const used = allTags.filter(tag => tag.count > 0);
  // The filter uses the same matching as the tag field, so a misspelt
  // search still finds the tag.
  const shown = q.trim()
    ? KeeperTags.suggestTags(q, used, { limit: used.length })
    : used;
  if (!shown.length) {
    list.innerHTML = `<div class="tags-empty">${used.length ? 'No tag matches that.' : 'Tags you add appear here.'}</div>`;
    return;
  }
  list.innerHTML = shown.map(tag => `
      <div class="tag-item ${currentTag === tag.name ? 'active' : ''}" role="button" tabindex="0" onclick="filterByTag('${escapeJsAttr(tag.name)}')" onkeydown="if(event.key==='Enter')this.click()">
        <span>${escapeHtml(tag.name)}</span>
        <span>${tag.count}</span>
      </div>
    `).join('');
}

function filterByTag(tagName) {
  if (currentTag === tagName) {
    currentTag = null;
  } else {
    currentTag = tagName;
  }

  closeSidebar();
  loadArticles();
  renderTagList();
}

function openTagModal(articleId) {
  window.currentTagArticleId = articleId;
  tagFields.modal.clear();
  document.getElementById('tagModal').classList.remove('hidden');
  tagFields.modal.focus();
}

async function addTags() {
  const tags = tagFields.modal.getValues();

  if (tags.length === 0) {
    tagFields.modal.focus();
    return;
  }

  try {
    for (const tag of tags) {
      await authFetch(`/api/articles/${window.currentTagArticleId}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag })
      });
    }

    document.getElementById('tagModal').classList.add('hidden');
    showToast('Tags added');
    loadArticles();
    loadTags();

    if (currentArticle && currentArticle.id === window.currentTagArticleId) {
      openReader(window.currentTagArticleId);
    }
  } catch (error) {
    showToast('Failed to add tags');
  }
}

async function importFromPocket() {
  const textarea = document.getElementById('importText');
  const content = textarea.value.trim();
  const importType = document.querySelector('input[name="importType"]:checked').value;

  if (!content) return;

  try {
    showToast('Importing... This may take a while');
    document.getElementById('modal').classList.add('hidden');

    const endpoint = importType === 'csv' ? '/api/import/pocket-csv' : '/api/import/pocket';
    const body = importType === 'csv' ? { csv: content } : { html: content };

    const response = await authFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const result = await response.json();
    const skipped = result.skipped || 0;
    showToast(`Imported ${result.imported} articles. ${skipped} skipped (already existed). ${result.failed} failed.`);

    textarea.value = '';
    loadArticles();
    loadTags();
  } catch (error) {
    showToast('Import failed: ' + error.message);
  }
}

// Counts come from the server: the list loaded on screen only ever holds one
// view, so counting it gave 0 for every view but the current one.
let libraryCounts = null;

async function updateCounts() {
  try {
    const res = await authFetch('/api/articles/counts');
    if (!res.ok) return;
    const counts = await res.json();
    libraryCounts = counts;
    document.getElementById('unreadCount').textContent = counts.myList;
    document.getElementById('favCount').textContent = counts.favorites;
    document.getElementById('doneCount').textContent = counts.done;
    document.getElementById('notesCount').textContent = counts.notes ?? 0;
  } catch {
    // Counts are decoration; a failure here should not break the list.
  }
}

let toastTimer = null;
function showToast(message, { saved = false } = {}) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  // Re-trigger the highlighter sweep on every save, not just the first.
  toast.classList.remove('toast-saved');
  void toast.offsetWidth;
  toast.classList.toggle('toast-saved', saved);
  toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add('hidden');
  }, saved ? 2200 : 3500);
}

// --- Tidy tags: merge near-duplicate spellings across the library ---

const TIDY_DISMISSED_KEY = 'keeper_tidy_dismissed';

function tidyDismissed() {
  try { return new Set(JSON.parse(localStorage.getItem(TIDY_DISMISSED_KEY) || '[]')); }
  catch { return new Set(); }
}

function tidyPairKey(a, b) {
  return [a, b].sort().join('\u0000');
}

function tidyCandidates() {
  const dismissed = tidyDismissed();
  return KeeperTags.findNearDuplicates(allTags)
    .filter(p => !dismissed.has(tidyPairKey(p.from, p.to)));
}

function updateTidyButton() {
  const btn = document.getElementById('tidyTagsBtn');
  const n = tidyCandidates().length;
  btn.hidden = n === 0;
  btn.textContent = `Tidy (${n})`;
  btn.setAttribute('aria-label', `Tidy tags: ${n} possible duplicate${n === 1 ? '' : 's'}`);
}

function openTidyTags() {
  closeSidebar();
  renderTidyList();
  document.getElementById('tidyModal').classList.remove('hidden');
}

const TIDY_REASONS = {
  case: 'Same word, different capitals',
  separator: 'Same words, different spacing or hyphens',
  spelling: 'One letter apart'
};

function renderTidyList() {
  const list = document.getElementById('tidyList');
  const pairs = tidyCandidates();
  if (!pairs.length) {
    list.innerHTML = '<div class="tidy-empty">No likely duplicates left.</div>';
    return;
  }
  list.innerHTML = pairs.map((p, i) => `
    <div class="tidy-row" data-index="${i}">
      <div class="tidy-pair">
        <span class="tidy-from">${escapeHtml(p.from)}</span> <span class="tidy-count">${p.fromCount}</span>
        <span aria-hidden="true">→</span><span class="visually-hidden">into</span>
        <span class="tag"><span>${escapeHtml(p.to)}</span></span> <span class="tidy-count">${p.toCount}</span>
        <span class="tidy-why">${TIDY_REASONS[p.reason]}</span>
      </div>
      <div class="tidy-actions">
        <button class="btn btn-primary btn-small" onclick="tidyMerge(${i})">Merge</button>
        <button class="btn btn-secondary btn-small" onclick="tidySwap(${i})" title="Keep “${escapeHtml(p.from)}” instead">Swap</button>
        <button class="btn btn-secondary btn-small" onclick="tidyDismiss(${i})">Not the same</button>
      </div>
    </div>`).join('');
  window._tidyPairs = pairs;
}

async function tidyMerge(i) {
  const p = window._tidyPairs && window._tidyPairs[i];
  if (!p) return;
  const n = p.fromCount;
  if (!confirm(`Merge “${p.from}” into “${p.to}”?\n\n${n} article${n === 1 ? '' : 's'} will be retagged and “${p.from}” will be deleted. This cannot be undone.`)) return;
  try {
    const res = await authFetch('/api/tags/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: p.from, to: p.to })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `server answered ${res.status}`);
    }
    if (currentTag === p.from) currentTag = p.to;
    showToast(`Merged “${p.from}” into “${p.to}”`, { saved: true });
    await loadTags();
    renderTidyList();
    loadArticles();
  } catch (error) {
    showToast('Merge failed: ' + error.message);
  }
}

function tidySwap(i) {
  const p = window._tidyPairs && window._tidyPairs[i];
  if (!p) return;
  window._tidyPairs[i] = { ...p, from: p.to, fromCount: p.toCount, to: p.from, toCount: p.fromCount };
  const row = document.querySelector(`.tidy-row[data-index="${i}"] .tidy-pair`);
  const q = window._tidyPairs[i];
  row.innerHTML = `<span class="tidy-from">${escapeHtml(q.from)}</span> <span class="tidy-count">${q.fromCount}</span>
    <span aria-hidden="true">→</span><span class="visually-hidden">into</span>
    <span class="tag"><span>${escapeHtml(q.to)}</span></span> <span class="tidy-count">${q.toCount}</span>
    <span class="tidy-why">${TIDY_REASONS[q.reason]}</span>`;
}

function tidyDismiss(i) {
  const p = window._tidyPairs && window._tidyPairs[i];
  if (!p) return;
  const dismissed = tidyDismissed();
  dismissed.add(tidyPairKey(p.from, p.to));
  localStorage.setItem(TIDY_DISMISSED_KEY, JSON.stringify([...dismissed]));
  renderTidyList();
  updateTidyButton();
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Only http(s) URLs are safe to put in an href the user can click.
// Anything else (javascript:, data:, keeper://) becomes an inert link.
function safeExternalHref(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '#';
  } catch {
    return '#';
  }
}

// Truncate BEFORE escaping — cutting escaped text can slice an entity in half
// and leave "&am" in the output.
function truncate(text, max) {
  const s = String(text);
  return s.length > max ? s.substring(0, max) + '...' : s;
}

// Escape a value for use inside a single-quoted JS string literal that itself
// sits inside a double-quoted HTML attribute (our inline onclick handlers).
//
// Two layers, in order, because the browser applies them in reverse: the HTML
// parser decodes entities in the attribute value first, and only then does the
// JS parser see the result. Escaping for JS alone is NOT enough -- a backslashed
// \" still contains a literal quote, which closes the attribute before JS is
// ever involved and lets the rest of the value become new attributes.
function escapeJsAttr(str) {
  const js = String(str)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/</g, '\\x3c')
    .replace(/>/g, '\\x3e')
    // Raw line terminators end a JS string literal.
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  // Now make it survive the HTML attribute. '&' first, so the entities we
  // introduce below are not themselves re-escaped.
  return js.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

// Sanitize HTML content to prevent stored XSS
function sanitizeHtml(html) {
  if (typeof DOMPurify !== 'undefined') {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ['p', 'br', 'b', 'i', 'em', 'strong', 'a', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'img', 'figure', 'figcaption', 'div', 'span', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'sup', 'sub', 'hr'],
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'target', 'rel', 'width', 'height'],
      ALLOW_DATA_ATTR: false
    });
  }
  // Fallback: strip all tags if DOMPurify not loaded
  const div = document.createElement('div');
  div.textContent = html;
  return div.innerHTML;
}

// --- Ollama Settings ---

async function updateOllamaStatus() {
  const dot = document.getElementById('ollamaStatus');
  if (!dot) return;
  const { connected } = await Ollama.checkConnection();
  dot.className = 'ollama-status ' + (connected ? 'connected' : 'disconnected');
  dot.title = connected ? 'Ollama connected' : 'Ollama not connected';
}

function openOllamaSettings() {
  const s = Ollama.getSettings();
  document.getElementById('ollamaUrl').value = s.url;
  document.getElementById('ollamaCtx').value = s.numCtx;
  const storedPredict = localStorage.getItem('keeper_ollama_num_predict');
  document.getElementById('ollamaNumPredict').value = storedPredict === null
    ? Ollama.DEFAULTS.numPredict
    : parseInt(storedPredict) || 0;
  document.getElementById('ollamaConnectionStatus').textContent = '';
  document.getElementById('ollamaConnectionStatus').className = 'ollama-connection-msg';
  document.getElementById('ollamaModal').classList.remove('hidden');
  testOllamaConnection();
}

async function testOllamaConnection() {
  const urlInput = document.getElementById('ollamaUrl');
  const status = document.getElementById('ollamaConnectionStatus');
  const select = document.getElementById('ollamaModel');
  const tempUrl = urlInput.value.trim();

  status.textContent = 'Connecting...';
  status.className = 'ollama-connection-msg';

  try {
    const res = await fetch(`${tempUrl}/api/tags`);
    if (!res.ok) throw new Error('Bad response');
    const data = await res.json();
    const models = (data.models || []).map(m => m.name);
    const currentModel = Ollama.getSettings().model;

    select.innerHTML = models.map(m =>
      `<option value="${escapeHtml(m)}" ${m === currentModel ? 'selected' : ''}>${escapeHtml(m)}</option>`
    ).join('');

    status.textContent = `Connected. ${models.length} model(s) available.`;
    status.className = 'ollama-connection-msg success';
  } catch {
    select.innerHTML = '<option value="">-- not connected --</option>';
    status.textContent = 'Cannot connect. Is Ollama running? (ollama serve)';
    status.className = 'ollama-connection-msg error';
  }
}

function saveOllamaSettings() {
  Ollama.saveSettings({
    url: document.getElementById('ollamaUrl').value.trim(),
    model: document.getElementById('ollamaModel').value,
    numCtx: parseInt(document.getElementById('ollamaCtx').value) || 8192
  });
  const numPredict = parseInt(document.getElementById('ollamaNumPredict').value) || 0;
  localStorage.setItem('keeper_ollama_num_predict', numPredict.toString());
  document.getElementById('ollamaModal').classList.add('hidden');
  updateOllamaStatus();
  showToast('AI settings saved');
}

// --- Article Insights ---

// Track background generation jobs: articleId -> { active, articleId }
window._insightJobs = {};

async function generateArticleInsights() {
  if (!currentArticle) return;

  const articleId = currentArticle.id;
  const article = { ...currentArticle }; // snapshot so navigation doesn't lose it
  const tagNames = allTags.map(t => t.name);

  const container = document.getElementById('insightsContent');
  const { connected } = await Ollama.checkConnection();
  if (!connected) {
    showToast('Ollama not running. Start it with: ollama serve');
    return;
  }

  // Mark job active
  window._insightJobs[articleId] = { active: true };

  container.innerHTML = '<div class="insights-stream" id="insightsStream">Generating insights...</div><div class="insights-actions"><button class="btn btn-secondary btn-small" onclick="cancelInsights()">Cancel</button></div>';

  // Run generation - this continues even if the user navigates away
  _runInsightJob(articleId, article, tagNames);
}

async function _runInsightJob(articleId, article, tagNames) {
  const job = window._insightJobs[articleId];

  try {
    const isAcademic = article.source === 'zotero';
    const generateFn = isAcademic ? Ollama.generateAcademicInsights : Ollama.generateInsights;
    const insights = await generateFn(article, tagNames, {
      onToken(token, full) {
        if (!job.active) return;
        // Only update UI if we're still viewing this article
        const streamEl = document.getElementById('insightsStream');
        if (streamEl && currentArticle && currentArticle.id === articleId) {
          streamEl.textContent = full;
        }
      },
      onModelFallback(previous, replacement) {
        showToast(`${previous} is no longer installed — using ${replacement}`);
      }
    });

    if (!job.active) return; // cancelled

    const model = Ollama.getSettings().model;
    const insightData = {
      summary: insights.summary || '',
      key_points: JSON.stringify(insights.key_points || insights.key_findings || []),
      suggested_tags: JSON.stringify(insights.suggested_tags || []),
      methodology: insights.methodology || null,
      limitations: insights.limitations ? JSON.stringify(insights.limitations) : null,
      take_response: article.note ? takeResponseText(insights) : null,
      research_angle: researchAngleJson(insights),
      model_used: model,
      updated_at: Date.now()
    };

    // Save to server (always, even if user navigated away)
    await authFetch(`/api/articles/${articleId}/insights`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(insightData)
    });

    // Update UI only if user is still on this article
    if (currentArticle && currentArticle.id === articleId) {
      renderInsights(insightData);
    } else {
      showToast(`Insights ready for "${article.title.substring(0, 40)}..."`);
    }

  } catch (error) {
    if (job.active && currentArticle && currentArticle.id === articleId) {
      const container = document.getElementById('insightsContent');
      container.innerHTML = `<p style="color: var(--accent);">Failed: ${error.message}</p><button class="btn btn-primary btn-small" onclick="generateArticleInsights()">Retry</button>`;
    } else if (job.active) {
      showToast(`Insights failed for "${article.title.substring(0, 40)}..."`);
    }
  } finally {
    delete window._insightJobs[articleId];
  }
}

function cancelInsights() {
  if (currentArticle && window._insightJobs[currentArticle.id]) {
    window._insightJobs[currentArticle.id].active = false;
    delete window._insightJobs[currentArticle.id];
  }
  document.getElementById('insightsContent').innerHTML = '<button class="btn btn-primary btn-small" onclick="generateArticleInsights()">Generate insights</button>';
}

// --- Batch Insight Generation ---

window._batchQueue = null;

async function startBatchInsights() {
  const { connected } = await Ollama.checkConnection();
  if (!connected) {
    showToast('Ollama not running. Start it with: ollama serve');
    return;
  }

  // Find articles without insights
  showToast('Checking which articles need insights...');
  const articlesWithoutInsights = [];

  for (const article of allArticles) {
    try {
      const res = await authFetch(`/api/articles/${article.id}/insights`);
      const data = await res.json();
      if (!data || !data.summary) {
        articlesWithoutInsights.push(article);
      }
    } catch {
      articlesWithoutInsights.push(article);
    }
  }

  if (articlesWithoutInsights.length === 0) {
    showToast('All visible articles already have insights');
    return;
  }

  const abortController = new AbortController();
  window._batchQueue = {
    articles: articlesWithoutInsights,
    current: 0,
    total: articlesWithoutInsights.length,
    active: true,
    abortController
  };

  const progressEl = document.getElementById('batchProgress');
  progressEl.classList.remove('hidden');
  updateBatchProgress();

  const tagNames = allTags.map(t => t.name);

  for (let i = 0; i < articlesWithoutInsights.length; i++) {
    if (!window._batchQueue || !window._batchQueue.active) break;

    window._batchQueue.current = i;
    updateBatchProgress();

    const article = articlesWithoutInsights[i];
    try {
      // Fetch full article content for summarization
      const res = await authFetch(`/api/articles/${article.id}`);
      const fullArticle = await res.json();

      const isAcademic = fullArticle.source === 'zotero';
      const generateFn = isAcademic ? Ollama.generateAcademicInsights : Ollama.generateInsights;
      const insights = await generateFn(fullArticle, tagNames, {
        signal: abortController.signal,
        onModelFallback(previous, replacement) {
          showToast(`${previous} is no longer installed — using ${replacement}`);
        }
      });

      if (!window._batchQueue || !window._batchQueue.active) break;

      const model = Ollama.getSettings().model;
      await authFetch(`/api/articles/${article.id}/insights`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: insights.summary || '',
          key_points: JSON.stringify(insights.key_points || insights.key_findings || []),
          suggested_tags: JSON.stringify(insights.suggested_tags || []),
          methodology: insights.methodology || null,
          limitations: insights.limitations ? JSON.stringify(insights.limitations) : null,
          take_response: fullArticle.note ? takeResponseText(insights) : null,
          research_angle: researchAngleJson(insights),
          model_used: model
        })
      });
    } catch (error) {
      if (error.name === 'AbortError') break;
      // Log but continue with next article
      console.warn(`Batch insight failed for "${article.title}":`, error.message);
    }
  }

  if (window._batchQueue) {
    const completed = window._batchQueue.active ? window._batchQueue.total : window._batchQueue.current;
    showToast(`Batch complete: ${completed}/${window._batchQueue.total} articles summarized`);
  }
  window._batchQueue = null;
  document.getElementById('batchProgress').classList.add('hidden');
}

function cancelBatchInsights() {
  if (window._batchQueue) {
    window._batchQueue.active = false;
    window._batchQueue.abortController.abort();
    showToast('Batch generation cancelled');
  }
}

function updateBatchProgress() {
  if (!window._batchQueue) return;
  const { current, total } = window._batchQueue;
  document.getElementById('batchProgressText').textContent = `Generating insights: ${current + 1}/${total}`;
  document.getElementById('batchProgressFill').style.width = `${((current + 1) / total) * 100}%`;
}

// Models occasionally return the field as a list or under a slightly
// different key; accept those rather than dropping the answer.
function takeResponseText(insights) {
  const value = insights.take_response ?? insights.on_your_take ?? insights.your_take ?? null;
  if (!value) return null;
  return Array.isArray(value) ? value.join(' ') : String(value);
}

// Insights generated before your take was last written don't reflect it.
function insightsAreStale(data) {
  if (!currentArticle || !currentArticle.note_updated_at || !data || !data.updated_at) return false;
  return data.updated_at < currentArticle.note_updated_at;
}

// --- Research profile and research angle ---
//
// The profile is free text in the settings table. When it is set, insight
// prompts include it and ask for a research_angle object; see ollama.js.

let researchProfile = '';
const RESEARCH_ANGLE_PARTS = [
  ['puzzles', 'Puzzles'],
  ['concepts', 'Concepts'],
  ['field_sites', 'Possible field sites'],
  ['questions', 'Research questions']
];

async function loadProfile() {
  try {
    const res = await authFetch('/api/profile');
    if (!res.ok) return;
    researchProfile = (await res.json()).profile || '';
  } catch { /* the profile is optional */ }
  Ollama.setResearchProfile(researchProfile);
}

function updateProfileCount() {
  const n = document.getElementById('profileInput').value.trim().length;
  const words = document.getElementById('profileInput').value.trim().split(/\s+/).filter(Boolean).length;
  const el = document.getElementById('profileCount');
  el.textContent = n ? `${words} words · ${n} / 4000 characters` : 'Empty: insights will not include a research angle';
  el.classList.toggle('over', n > 4000); el.style.color = n > 4000 ? 'var(--danger)' : '';
}

function openProfile() {
  closeSidebar();
  document.getElementById('profileInput').value = researchProfile;
  updateProfileCount();
  document.getElementById('profileModal').classList.remove('hidden');
  document.getElementById('profileInput').focus();
}

async function saveProfile() {
  const btn = document.getElementById('profileSaveBtn');
  btn.disabled = true;
  try {
    const res = await authFetch('/api/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: document.getElementById('profileInput').value })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `server answered ${res.status}`);
    researchProfile = body.profile || '';
    Ollama.setResearchProfile(researchProfile);
    document.getElementById('profileModal').classList.add('hidden');
    showToast(researchProfile ? 'Research profile saved. New insights will include a research angle.' : 'Research profile cleared', { saved: !!researchProfile });
  } catch (error) {
    showToast('Not saved: ' + error.message);
  } finally {
    btn.disabled = false;
  }
}

// Normalise the model's research_angle into { part: [strings] }, or null when
// there is no profile or nothing useful came back.
function researchAngleJson(insights) {
  if (!researchProfile) return null;
  const raw = insights.research_angle;
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const [key] of RESEARCH_ANGLE_PARTS) {
    const value = raw[key];
    const list = (Array.isArray(value) ? value : value ? [value] : [])
      .map(v => typeof v === 'string' ? v : (v && typeof v === 'object') ? Object.values(v).join(' — ') : String(v))
      .map(s => s.trim())
      .filter(Boolean);
    if (list.length) out[key] = list;
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

function researchAngleHtml(stored) {
  if (!stored) return '';
  let angle;
  try { angle = JSON.parse(stored); } catch { return ''; }
  const parts = RESEARCH_ANGLE_PARTS
    .filter(([key]) => Array.isArray(angle[key]) && angle[key].length)
    .map(([key, label]) => `<div class="angle-part"><div class="angle-label">${label}</div><ul>${angle[key].map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>`)
    .join('');
  return parts ? `<div class="insight-angle"><div class="insight-label">Research angle</div>${parts}</div>` : '';
}

function markInsightsStale() {
  if (window._lastInsights && window._lastInsights.articleId === currentArticle.id) {
    renderInsights(window._lastInsights.data);
  }
}

function renderInsights(data) {
  const container = document.getElementById('insightsContent');
  window._lastInsights = currentArticle ? { articleId: currentArticle.id, data } : null;
  let html = '';

  if (insightsAreStale(data)) {
    html += `<div class="insight-stale">Your take has changed since these insights were generated. <button class="link-btn" onclick="generateArticleInsights()">Regenerate</button> to include it.</div>`;
  }

  if (data.summary) {
    html += `<div class="insight-summary"><div class="insight-label">Summary</div><p>${escapeHtml(data.summary)}</p></div>`;
  }

  if (data.take_response) {
    html += `<div class="insight-take"><div class="insight-label">On your take</div><p>${escapeHtml(data.take_response)}</p></div>`;
  }

  html += researchAngleHtml(data.research_angle);

  try {
    const points = JSON.parse(data.key_points || '[]');
    if (points.length) {
      html += `<div class="insight-keypoints"><div class="insight-label">Key Points</div><ul>${points.map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul></div>`;
    }
  } catch { /* ignore parse errors */ }

  try {
    const tags = JSON.parse(data.suggested_tags || '[]');
    if (tags.length) {
      const existingTags = currentArticle.tags ? currentArticle.tags.split(',') : [];
      const newTags = tags.filter(t => !existingTags.includes(t));
      if (newTags.length) {
        html += `<div class="insight-tags"><div class="insight-label">Suggested Tags</div>${newTags.map(t =>
          `<span class="suggested-tag" onclick="applySuggestedTag(${currentArticle.id},'${escapeJsAttr(t)}')">${escapeHtml(t)}</span>`
        ).join('')}</div>`;
      }
    }
  } catch { /* ignore parse errors */ }

  if (data.methodology) {
    html += `<div class="insight-methodology"><div class="insight-label">Methodology</div><p>${escapeHtml(data.methodology)}</p></div>`;
  }

  try {
    const limitations = JSON.parse(data.limitations || '[]');
    if (limitations.length && !(limitations.length === 1 && limitations[0] === 'Not discussed')) {
      html += `<div class="insight-limitations"><div class="insight-label">Limitations</div><ul>${limitations.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul></div>`;
    }
  } catch { /* ignore */ }

  if (data.model_used) {
    html += `<div style="font-size:11px;color:var(--text-secondary);margin-top:8px;">Generated by ${escapeHtml(data.model_used)}</div>`;
  }

  html += '<div class="insights-actions"><button class="btn btn-secondary btn-small" onclick="generateArticleInsights()">Regenerate</button></div>';
  container.innerHTML = html;
}

async function applySuggestedTag(articleId, tagName) {
  try {
    await authFetch(`/api/articles/${articleId}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag: tagName })
    });
    showToast(`Tag "${tagName}" applied`);
    loadArticles();
    loadTags();
    if (currentArticle && currentArticle.id === articleId) {
      openReader(articleId);
    }
  } catch {
    showToast('Failed to apply tag');
  }
}

async function loadInsights(articleId) {
  const container = document.getElementById('insightsContent');

  // If a job is running in background for this article, show streaming UI
  if (window._insightJobs[articleId]) {
    container.innerHTML = '<div class="insights-stream" id="insightsStream">Generating insights (in progress)...</div><div class="insights-actions"><button class="btn btn-secondary btn-small" onclick="cancelInsights()">Cancel</button></div>';
    return;
  }

  try {
    const res = await authFetch(`/api/articles/${articleId}/insights`);
    const data = await res.json();
    if (data && data.summary) {
      renderInsights(data);
    } else {
      container.innerHTML = '<button class="btn btn-primary btn-small" onclick="generateArticleInsights()">Generate insights</button>';
    }
  } catch {
    container.innerHTML = '<button class="btn btn-primary btn-small" onclick="generateArticleInsights()">Generate insights</button>';
  }
}

// --- Range Vibe ---

window._lastVibeResult = null;

async function runRangeVibe(days, startTs, endTs) {
  const resultDiv = document.getElementById('rangeVibeResult');
  const { connected } = await Ollama.checkConnection();
  if (!connected) {
    showToast('Ollama not running. Start it with: ollama serve');
    return;
  }

  const now = Date.now();
  if (days) {
    endTs = now;
    startTs = now - (days * 24 * 60 * 60 * 1000);
  }

  window._lastVibeResult = null;
  resultDiv.style.display = 'block';
  resultDiv.innerHTML = '<div class="vibe-meta">Loading articles...</div>';

  try {
    const res = await authFetch(`/api/articles/range?start=${startTs}&end=${endTs}`);
    const articles = await res.json();

    if (articles.length === 0) {
      resultDiv.innerHTML = '<div class="vibe-meta">No articles saved in this period.</div>';
      return;
    }

    const rangeLabel = days
      ? `in the last ${days} days`
      : `from ${new Date(startTs).toLocaleDateString()} to ${new Date(endTs).toLocaleDateString()}`;

    const dateTitle = days
      ? `Last ${days} days`
      : `${new Date(startTs).toLocaleDateString()} - ${new Date(endTs).toLocaleDateString()}`;

    resultDiv.innerHTML = `<div class="vibe-meta">${articles.length} articles ${rangeLabel}</div><div id="vibeStream" class="insights-stream">Analyzing reading patterns...</div>`;

    let vibeSummary = '';
    await Ollama.generateRangeVibe(articles, rangeLabel, {
      onToken(token, full) {
        document.getElementById('vibeStream').textContent = full;
      },
      onDone(full) {
        vibeSummary = full;
        document.getElementById('vibeStream').textContent = full;
      }
    });

    // Research themes analysis
    resultDiv.innerHTML += '<div id="themeStream" class="insights-stream" style="margin-top:12px;">Analyzing research themes...</div>';
    let themesData = null;
    try {
      themesData = await Ollama.generateResearchThemes(articles, rangeLabel, {
        onToken(token, full) {
          document.getElementById('themeStream').textContent = full;
        }
      });
      renderResearchThemes(themesData, resultDiv);
    } catch {
      // Theme analysis is bonus — don't fail the whole vibe
    }

    // Store result for saving
    window._lastVibeResult = {
      title: `Range Vibe: ${dateTitle}`,
      summary: vibeSummary,
      themes: themesData,
      articleCount: articles.length,
      rangeLabel
    };

    // Add save button
    resultDiv.innerHTML += '<div class="vibe-save-row"><button class="btn btn-primary btn-small" onclick="saveRangeVibe()">Save to Library</button></div>';
  } catch (error) {
    resultDiv.innerHTML = `<div class="vibe-meta" style="color:var(--accent);">Error: ${error.message}</div>`;
  }
}

async function saveRangeVibe() {
  if (!window._lastVibeResult) return;

  const { title, summary, themes, articleCount, rangeLabel } = window._lastVibeResult;

  // Build content with formatted sections
  let content = `<h2>Reading Patterns</h2>\n<p>${escapeHtml(summary)}</p>\n`;
  content += `<p class="vibe-meta">${articleCount} articles ${escapeHtml(rangeLabel)}</p>\n`;

  if (themes) {
    if (themes.themes && themes.themes.length) {
      content += '<h2>Research Themes</h2>\n';
      for (const t of themes.themes) {
        content += `<h3>${escapeHtml(t.name)}</h3>\n<p>${escapeHtml(t.description || '')}</p>\n`;
        if (t.items && t.items.length) {
          content += '<ul>' + t.items.map(i => `<li>${escapeHtml(i)}</li>`).join('') + '</ul>\n';
        }
      }
    }
    if (themes.connections && themes.connections.length) {
      content += '<h2>Connections</h2>\n<ul>' + themes.connections.map(c => `<li>${escapeHtml(c)}</li>`).join('') + '</ul>\n';
    }
    if (themes.gaps && themes.gaps.length) {
      content += '<h2>Gaps</h2>\n<ul>' + themes.gaps.map(g => `<li>${escapeHtml(g)}</li>`).join('') + '</ul>\n';
    }
  }

  try {
    await authFetch('/api/articles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'vibe',
        title,
        content,
        excerpt: summary.substring(0, 200)
      })
    });
    showToast('Range Vibe saved to library');
    window._lastVibeResult = null;
    loadArticles();
  } catch (error) {
    showToast('Failed to save: ' + error.message);
  }
}

function renderResearchThemes(data, container) {
  const themeStream = document.getElementById('themeStream');
  if (!themeStream) return;

  let html = '<div class="research-themes">';

  if (data.themes && data.themes.length) {
    html += '<h4 style="margin-bottom:8px;">Research Themes</h4>';
    html += data.themes.map(t => `
      <div class="theme-cluster">
        <h4>${escapeHtml(t.name)}</h4>
        <p>${escapeHtml(t.description || '')}</p>
        ${t.items && t.items.length ? `<ul>${t.items.map(i => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : ''}
      </div>
    `).join('');
  }

  if (data.connections && data.connections.length) {
    html += `<div class="theme-connections"><h4>Connections</h4><ul>${data.connections.map(c => `<li>${escapeHtml(c)}</li>`).join('')}</ul></div>`;
  }

  if (data.gaps && data.gaps.length) {
    html += `<div class="theme-gaps"><h4>Gaps</h4><ul>${data.gaps.map(g => `<li>${escapeHtml(g)}</li>`).join('')}</ul></div>`;
  }

  html += '</div>';
  themeStream.outerHTML = html;
}

// --- Fetch Full Text ---

async function fetchFullText() {
  if (!currentArticle) return;

  const row = document.getElementById('fetchFullTextRow');
  row.innerHTML = '<span class="fetch-fulltext-status">Fetching full text...</span>';

  try {
    const res = await authFetch(`/api/articles/${currentArticle.id}/fetch-fulltext`, {
      method: 'POST'
    });

    if (!res.ok) {
      const err = await res.json();
      let msg = escapeHtml(err.error);
      if (err.attempts && err.attempts.length) {
        msg += '<br><small style="color:var(--text-secondary);">' + err.attempts.map(a => escapeHtml(a)).join('<br>') + '</small>';
      }
      row.innerHTML = `<span class="fetch-fulltext-status">${msg}</span>
        <button class="btn btn-secondary btn-small" onclick="fetchFullText()">Retry</button>
        <label class="btn btn-primary btn-small upload-pdf-btn">Upload PDF<input type="file" accept=".pdf" onchange="uploadPdf(this)" style="display:none;" /></label>`;
      return;
    }

    const result = await res.json();
    const methodLabels = {
      unpaywall_html: 'Unpaywall (Open Access)',
      unpaywall_pdf: 'Unpaywall PDF (Open Access)',
      semantic_scholar_pdf: 'Semantic Scholar (Open Access)',
      doi_direct: 'Publisher page (DOI)',
      zotero_fulltext: 'Zotero indexed text',
      zotero_pdf: 'Zotero PDF attachment'
    };

    row.innerHTML = `<span class="fetch-fulltext-status" style="color: green;">Full text retrieved via ${methodLabels[result.method] || result.method} (${result.wordCount} words, ${result.readingTime} min read)</span>`;
    showToast('Full text fetched successfully');

    // Reload the article to show the new content
    openReader(currentArticle.id);
  } catch (error) {
    row.innerHTML = `<span class="fetch-fulltext-status" style="color:var(--accent);">Failed: ${escapeHtml(error.message)}</span><button class="btn btn-secondary btn-small" onclick="fetchFullText()" style="margin-left:8px;">Retry</button>`;
  }
}

function cleanPdfText(text) {
  // Conservative line-by-line cleanup: only remove clear artifacts, never cut article content
  let lines = text.split('\n');

  lines = lines.filter(line => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    // Standalone page numbers
    if (/^\d{1,4}$/.test(trimmed)) return false;
    // Running headers/footers: "220 N. KERSSENS" pattern
    if (/^\d{1,4}\s+[A-Z]\.\s+[A-Z]/.test(trimmed) && trimmed.length < 60) return false;
    // DOI / URL-only lines
    if (/^https?:\/\/doi\.org/i.test(trimmed)) return false;
    // Citation metadata (kept — useful for reference)
    if (/^Full Terms\s*(& |and )/i.test(trimmed)) return false;
    if (/^Submit your article/i.test(trimmed)) return false;
    if (/^(Article views|View related|View Crossmark|Citing articles|View citing)/i.test(trimmed)) return false;
    if (/^Published online:/i.test(trimmed)) return false;
    // Contact/copyright footer
    if (/^CONTACT\s+\w/i.test(trimmed)) return false;
    if (/^©\s*\d{4}\s*The Author/i.test(trimmed)) return false;
    if (/^This is an Open Access article distributed/i.test(trimmed)) return false;
    if (/permits non-commercial re-use, distribution/i.test(trimmed)) return false;
    if (/provided the original work is properly cited/i.test(trimmed)) return false;
    return true;
  });

  // Consolidate runs of 3+ blank lines down to 2
  let result = [];
  let blankCount = 0;
  for (const line of lines) {
    if (!line.trim()) {
      blankCount++;
      if (blankCount <= 2) result.push(line);
    } else {
      blankCount = 0;
      result.push(line);
    }
  }

  return result.join('\n').trim();
}

async function uploadPdf(input) {
  if (!currentArticle || !input.files.length) return;

  const file = input.files[0];
  if (!file.name.endsWith('.pdf')) {
    showToast('Please select a PDF file');
    return;
  }

  const row = document.getElementById('fetchFullTextRow');
  row.innerHTML = `<span class="fetch-fulltext-status">Extracting text from ${escapeHtml(file.name)}...</span>`;

  try {
    // Extract text client-side using pdf.js
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    let fullText = '';

    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map(item => item.str).join(' ');
      fullText += pageText + '\n\n';
    }

    fullText = cleanPdfText(fullText);
    if (fullText.length < 100) {
      row.innerHTML = `<span class="fetch-fulltext-status" style="color:var(--accent);">PDF text extraction returned too little text (${fullText.length} chars). Is this a scanned PDF?</span>
        <label class="btn btn-secondary btn-small upload-pdf-btn">Try Another<input type="file" accept=".pdf" onchange="uploadPdf(this)" style="display:none;" /></label>`;
      return;
    }

    row.innerHTML = `<span class="fetch-fulltext-status">Extracted ${fullText.split(/\s+/).length} words from ${pdf.numPages} pages. Saving...</span>`;

    // Send plain text only. The server escapes it and builds the stored HTML
    // itself, so no client-supplied markup is ever persisted.
    const res = await authFetch(`/api/articles/${currentArticle.id}/upload-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: fullText })
    });

    if (!res.ok) {
      const err = await res.json();
      row.innerHTML = `<span class="fetch-fulltext-status" style="color:var(--accent);">${escapeHtml(err.error)}</span>
        <label class="btn btn-secondary btn-small upload-pdf-btn">Retry Upload<input type="file" accept=".pdf" onchange="uploadPdf(this)" style="display:none;" /></label>`;
      return;
    }

    const result = await res.json();
    row.innerHTML = `<span class="fetch-fulltext-status" style="color: green;">Full text extracted from PDF (${result.wordCount} words, ${result.readingTime} min read)</span>`;
    showToast('PDF text extracted successfully');
    openReader(currentArticle.id);
  } catch (error) {
    row.innerHTML = `<span class="fetch-fulltext-status" style="color:var(--accent);">Extraction failed: ${escapeHtml(error.message)}</span>
      <label class="btn btn-secondary btn-small upload-pdf-btn">Retry Upload<input type="file" accept=".pdf" onchange="uploadPdf(this)" style="display:none;" /></label>`;
  }
}

// --- Zotero ---

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function openZoteroModal() {
  const modal = document.getElementById('zoteroModal');
  modal.classList.remove('hidden');

  // Check if already configured
  try {
    const res = await authFetch('/api/zotero/settings');
    const settings = await res.json();
    if (settings.configured) {
      document.getElementById('zoteroUserId').value = settings.userId || '';
      document.getElementById('zoteroApiKey').value = '••••••••';
      document.getElementById('zoteroDisconnectBtn').style.display = '';
      document.getElementById('zoteroImport').style.display = '';
      document.getElementById('zoteroConnectionStatus').textContent = 'Connected';
      document.getElementById('zoteroConnectionStatus').className = 'ollama-connection-msg success';
      loadZoteroCollections();
    } else {
      document.getElementById('zoteroImport').style.display = 'none';
      document.getElementById('zoteroDisconnectBtn').style.display = 'none';
    }
  } catch {
    // first time, show setup
  }
}

async function testZoteroConnection() {
  const status = document.getElementById('zoteroConnectionStatus');
  status.textContent = 'Testing...';
  status.className = 'ollama-connection-msg';

  const userId = document.getElementById('zoteroUserId').value.trim();
  const apiKey = document.getElementById('zoteroApiKey').value.trim();

  if (!userId || !apiKey || apiKey === '••••••••') {
    status.textContent = 'Enter your User ID and API key first.';
    status.className = 'ollama-connection-msg error';
    return;
  }

  // Save temporarily to test
  try {
    await authFetch('/api/zotero/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, userId })
    });

    const res = await authFetch('/api/zotero/test', { method: 'POST' });
    const data = await res.json();

    if (data.connected) {
      status.textContent = 'Connected successfully!';
      status.className = 'ollama-connection-msg success';
    } else {
      status.textContent = 'Connection failed: ' + (data.error || 'Unknown error');
      status.className = 'ollama-connection-msg error';
    }
  } catch (error) {
    status.textContent = 'Connection failed: ' + error.message;
    status.className = 'ollama-connection-msg error';
  }
}

async function saveZoteroSettings() {
  const userId = document.getElementById('zoteroUserId').value.trim();
  const apiKey = document.getElementById('zoteroApiKey').value.trim();

  if (!userId || !apiKey || apiKey === '••••••••') {
    showToast('Enter User ID and API key');
    return;
  }

  try {
    await authFetch('/api/zotero/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, userId })
    });
    showToast('Zotero settings saved');
    document.getElementById('zoteroImport').style.display = '';
    document.getElementById('zoteroDisconnectBtn').style.display = '';
    loadZoteroCollections();
  } catch (error) {
    showToast('Failed to save: ' + error.message);
  }
}

async function disconnectZotero() {
  if (!confirm('Disconnect Zotero? Imported articles will remain.')) return;
  try {
    await authFetch('/api/zotero/settings', { method: 'DELETE' });
    document.getElementById('zoteroUserId').value = '';
    document.getElementById('zoteroApiKey').value = '';
    document.getElementById('zoteroImport').style.display = 'none';
    document.getElementById('zoteroDisconnectBtn').style.display = 'none';
    document.getElementById('zoteroConnectionStatus').textContent = '';
    showToast('Zotero disconnected');
  } catch (error) {
    showToast('Failed: ' + error.message);
  }
}

async function loadZoteroCollections() {
  const select = document.getElementById('zoteroCollectionSelect');
  select.innerHTML = '<option value="">Loading...</option>';
  try {
    const res = await authFetch('/api/zotero/collections');
    const collections = await res.json();
    select.innerHTML = '<option value="">Select a collection...</option>' +
      collections.map(c => `<option value="${escapeHtml(c.key)}">${escapeHtml(c.name)} (${escapeHtml(c.numItems)})</option>`).join('');
  } catch {
    select.innerHTML = '<option value="">Failed to load collections</option>';
  }
}

async function previewZoteroByDate() {
  const start = document.getElementById('zoteroStartDate').value;
  const end = document.getElementById('zoteroEndDate').value;
  if (!start || !end) { showToast('Select both dates'); return; }
  await previewZoteroItems('/api/zotero/preview/daterange', { startDate: start, endDate: end });
}

async function previewZoteroByCollection() {
  const key = document.getElementById('zoteroCollectionSelect').value;
  if (!key) { showToast('Select a collection'); return; }
  await previewZoteroItems('/api/zotero/preview/collection', { collectionKey: key });
}

async function previewZoteroBySearch() {
  const query = document.getElementById('zoteroSearchInput').value.trim();
  if (!query) { showToast('Enter a search query'); return; }
  await previewZoteroItems('/api/zotero/preview/search', { query });
}

async function previewZoteroItems(endpoint, body) {
  const resultsDiv = document.getElementById('zoteroPreviewResults');
  const listDiv = document.getElementById('zoteroPreviewList');
  const countSpan = document.getElementById('zoteroPreviewCount');

  resultsDiv.style.display = '';
  listDiv.innerHTML = '<div style="padding:12px;color:var(--text-secondary);">Loading from Zotero...</div>';

  try {
    const res = await authFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const items = await res.json();

    if (items.error) throw new Error(items.error);

    zoteroPreviewItems = items;
    countSpan.textContent = `${items.length} item(s) found`;
    document.getElementById('zoteroSelectAll').checked = true;

    if (items.length === 0) {
      listDiv.innerHTML = '<div style="padding:12px;color:var(--text-secondary);">No items found.</div>';
      return;
    }

    listDiv.innerHTML = items.map((item, i) => {
      const authors = (item.creators || [])
        .filter(c => c.creatorType === 'author')
        .map(c => `${c.firstName || ''} ${c.lastName || ''}`.trim())
        .join(', ');
      return `
        <div class="zotero-preview-item">
          <input type="checkbox" checked data-index="${i}" />
          <div class="zotero-item-info">
            <div class="zotero-item-title">${escapeHtml(item.title || 'Untitled')}</div>
            <div class="zotero-item-meta">${escapeHtml(authors)}${item.date ? ` (${escapeHtml(item.date)})` : ''}${item.publicationTitle ? ` — ${escapeHtml(item.publicationTitle)}` : ''}</div>
          </div>
          <span class="zotero-item-type">${escapeHtml(item.itemType || '')}</span>
        </div>
      `;
    }).join('');
  } catch (error) {
    listDiv.innerHTML = `<div style="padding:12px;color:var(--accent);">Error: ${error.message}</div>`;
  }
}

async function importSelectedZotero() {
  const checkboxes = document.querySelectorAll('.zotero-preview-item input[type="checkbox"]:checked');
  const selectedKeys = Array.from(checkboxes).map(cb => zoteroPreviewItems[parseInt(cb.dataset.index)].key);

  if (selectedKeys.length === 0) {
    showToast('No items selected');
    return;
  }

  const statusDiv = document.getElementById('zoteroImportStatus');
  const importBtn = document.getElementById('zoteroImportBtn');
  statusDiv.style.display = '';
  statusDiv.textContent = `Importing ${selectedKeys.length} item(s)...`;
  importBtn.disabled = true;
  importBtn.textContent = 'Importing...';

  try {
    const res = await authFetch('/api/zotero/import/selected', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: selectedKeys })
    });
    const result = await res.json();

    if (result.error) throw new Error(result.error);

    let parts = [];
    if (result.imported.length) parts.push(`${result.imported.length} imported`);
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
    if (result.failed.length) parts.push(`${result.failed.length} failed`);
    const status = parts.join(' · ');
    statusDiv.textContent = status;

    // Show details for failures
    if (result.failed.length) {
      statusDiv.innerHTML += '<ul class="zotero-fail-list">' +
        result.failed.map(f => `<li>"${escapeHtml(f.title)}": ${escapeHtml(f.error)}</li>`).join('') +
        '</ul>';
    }

    showToast(status);
    loadArticles();
    loadTags();
  } catch (error) {
    statusDiv.textContent = 'Import failed: ' + error.message;
    showToast('Import failed: ' + error.message);
  } finally {
    importBtn.disabled = false;
    importBtn.textContent = 'Import Selected';
  }
}

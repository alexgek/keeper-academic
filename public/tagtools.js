// Tag suggestion, typo detection and the chip-style tag field.
//
// Plain script, no build step: it attaches `KeeperTags` to globalThis so that
// index.html and mobile.html can load it with a <script> tag, and the Node tests
// can import it and read the same global. The pure functions at the top need no
// DOM; only attach() does.
//
// Tags are stored case-sensitively in D1, so "Research" and "research" are two
// different tags. Everything here compares case-insensitively and hands back the
// spelling that already exists, so the field never creates a case-variant.
(function (root) {
  'use strict';

  const MAX_TAG_LENGTH = 64;

  function normalizeTag(value) {
    return String(value == null ? '' : value)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_TAG_LENGTH);
  }

  function key(name) {
    return normalizeTag(name).toLowerCase();
  }

  // Split "a, b ,, c" into ["a", "b", "c"], dropping blanks and
  // case-insensitive repeats (the first spelling wins).
  function splitTags(text) {
    const seen = new Set();
    const out = [];
    for (const part of String(text == null ? '' : text).split(',')) {
      const tag = normalizeTag(part);
      if (tag && !seen.has(tag.toLowerCase())) {
        seen.add(tag.toLowerCase());
        out.push(tag);
      }
    }
    return out;
  }

  // Optimal string alignment distance: Levenshtein plus adjacent transposition,
  // so "reserach" -> "research" is one edit, not two. Returns `max + 1` as soon
  // as the answer is known to exceed `max`, which keeps the pairwise scan over a
  // whole tag list cheap.
  function editDistance(a, b, max = Infinity) {
    a = String(a);
    b = String(b);
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > max) return max + 1;
    if (!a.length) return b.length;
    if (!b.length) return a.length;

    let prevPrev = null;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (prevPrev && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          v = Math.min(v, prevPrev[j - 2] + 1);
        }
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      prevPrev = prev;
      prev = cur;
    }
    return prev[b.length];
  }

  // How many edits still count as "probably the same tag". Short tags get none:
  // "AI" and "UI" are both real tags and one edit apart.
  function typoThreshold(a, b) {
    const len = Math.max(String(a).length, String(b).length);
    if (len <= 3) return 0;
    if (len <= 7) return 1;
    return 2;
  }

  // "social media", "social-media" and "social_media" collapse to one form.
  function squash(name) {
    return key(name).replace(/[\s\-_./]+/g, '');
  }

  function findExisting(name, tags) {
    const k = key(name);
    if (!k) return null;
    const exact = normalizeTag(name);
    return tags.find(t => t.name === exact) || tags.find(t => key(t.name) === k) || null;
  }

  // The closest existing tag that is NOT just a different capitalisation of
  // `name` (that case is handled by findExisting). Null when nothing is close.
  function closestTag(name, tags) {
    const k = key(name);
    if (!k) return null;
    let best = null;
    for (const t of tags) {
      const tk = key(t.name);
      if (tk === k) return null; // it exists; not a typo
      let d;
      if (squash(t.name) === squash(name)) {
        d = 0.5; // only separators differ
      } else {
        const limit = typoThreshold(k, tk);
        if (!limit) continue;
        d = editDistance(k, tk, limit);
        if (d > limit) continue;
      }
      if (!best || d < best.distance || (d === best.distance && (t.count || 0) > (best.count || 0))) {
        best = { name: t.name, count: t.count || 0, distance: d };
      }
    }
    return best;
  }

  // Ranked suggestions for what the user has typed so far. An empty query
  // returns the most-used tags, which doubles as the quick-pick row on mobile.
  function suggestTags(query, tags, { exclude = [], limit = 8 } = {}) {
    const q = key(query);
    const excluded = new Set(exclude.map(key));
    const pool = tags.filter(t => (t.count || 0) > 0 && !excluded.has(key(t.name)));
    const byCount = (a, b) => (b.count || 0) - (a.count || 0) || a.name.localeCompare(b.name);

    if (!q) return pool.slice().sort(byCount).slice(0, limit);

    const scored = [];
    for (const t of pool) {
      const tk = key(t.name);
      let rank;
      if (tk === q) rank = 0;
      else if (tk.startsWith(q)) rank = 1;
      else if (tk.split(/[\s\-_/]+/).some(word => word.startsWith(q))) rank = 2;
      else if (q.length >= 3 && tk.includes(q)) rank = 3;
      else {
        // Fuzzy: compare against the tag's opening stretch, so a typo in a
        // long tag still finds it mid-word. Try one character either side of
        // the typed length, because a dropped or doubled letter shifts it.
        let hit = false;
        for (const len of [q.length, q.length + 1, q.length - 1]) {
          if (len < 1 || len > tk.length) continue;
          const head = tk.slice(0, len);
          const limit = typoThreshold(q, head);
          if (limit && editDistance(q, head, limit) <= limit) { hit = true; break; }
        }
        if (!hit) continue;
        rank = 4;
      }
      scored.push({ t, rank });
    }
    scored.sort((a, b) => a.rank - b.rank || byCount(a.t, b.t));
    return scored.slice(0, limit).map(s => ({ ...s.t, fuzzy: s.rank === 4 }));
  }

  function relation(a, b) {
    const ka = key(a);
    const kb = key(b);
    if (ka === kb) return 'case';
    if (squash(a) === squash(b)) return 'separator';
    const limit = typoThreshold(ka, kb);
    if (limit && editDistance(ka, kb, limit) <= limit) return 'spelling';
    return null;
  }

  // Groups of existing tags that look like one tag spelled several ways, as a
  // list of { from, to } merges. Tags are clustered first (research / Research /
  // reserach are one cluster), then every other member is pointed at one
  // canonical spelling: the case-insensitive form with the most uses in total,
  // and within it the most-used spelling (ties: lowercase, then shortest).
  // Comparing pairs independently would happily suggest folding "Research"
  // into "reserach" just because both are used once.
  function findNearDuplicates(tags) {
    const live = tags.filter(t => (t.count || 0) > 0);
    const parent = live.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        if (relation(live[i].name, live[j].name)) parent[find(i)] = find(j);
      }
    }

    const clusters = new Map();
    live.forEach((t, i) => {
      const root = find(i);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(t);
    });

    const pairs = [];
    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      const keyTotals = new Map();
      for (const m of members) keyTotals.set(key(m.name), (keyTotals.get(key(m.name)) || 0) + (m.count || 0));
      const canonical = members.slice().sort((a, b) =>
        keyTotals.get(key(b.name)) - keyTotals.get(key(a.name)) ||
        (b.count || 0) - (a.count || 0) ||
        Number(b.name === key(b.name)) - Number(a.name === key(a.name)) ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name)
      )[0];
      for (const m of members) {
        if (m === canonical) continue;
        // Only suggest direct look-alikes; a tag that only joined the cluster
        // through a chain (game ~ gaze ~ gale) surfaces once the first
        // merge is done, or not at all.
        const reason = relation(m.name, canonical.name);
        if (!reason) continue;
        pairs.push({ from: m.name, fromCount: m.count || 0, to: canonical.name, toCount: canonical.count || 0, reason });
      }
    }
    const order = { case: 0, separator: 1, spelling: 2 };
    return pairs.sort((x, y) => order[x.reason] - order[y.reason] || y.toCount - x.toCount || x.from.localeCompare(y.from));
  }

  // --- The chip field ------------------------------------------------------
  //
  // attach(input, { getTags, quickContainer, onChange, onSubmit, placeholder })
  //   input           an <input type="text"> already in the page
  //   getTags()       returns the current [{ name, count }] list
  //   quickContainer  optional element that gets one-tap chips of popular tags
  //   onChange(vals)  called whenever the chosen tags change
  //   onSubmit()      Enter on an empty field
  //
  // Returns { getValues, setValues, clear, focus, refresh }.
  // getValues() includes whatever is still typed but not yet committed, so a
  // form can be submitted without the user having pressed comma first.
  function attach(input, opts = {}) {
    const doc = input.ownerDocument;
    const getTags = opts.getTags || (() => []);
    const values = [];
    let active = -1;
    let items = [];

    const field = doc.createElement('div');
    field.className = 'tag-field';
    const chips = doc.createElement('span');
    chips.className = 'tag-field-chips';
    input.parentNode.insertBefore(field, input);
    field.appendChild(chips);
    field.appendChild(input);
    input.classList.add('tag-field-input');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('enterkeyhint', 'done');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');

    const listId = (input.id || 'tags') + '-suggestions';
    const list = doc.createElement('ul');
    list.className = 'tag-suggest';
    list.id = listId;
    list.setAttribute('role', 'listbox');
    list.hidden = true;
    input.setAttribute('aria-controls', listId);
    field.after(list);

    const hint = doc.createElement('div');
    hint.className = 'tag-hint';
    hint.setAttribute('role', 'status');
    hint.hidden = true;
    list.after(hint);

    field.addEventListener('click', e => {
      if (e.target === field || e.target === chips) input.focus();
    });

    function changed() {
      renderChips();
      renderQuick();
      if (opts.onChange) opts.onChange(values.slice());
    }

    function renderChips() {
      chips.textContent = '';
      const known = getTags();
      values.forEach((name, i) => {
        const chip = doc.createElement('span');
        const isNew = !findExisting(name, known);
        chip.className = 'chip' + (isNew ? ' chip-new' : '');
        chip.title = isNew ? 'New tag' : '';
        const label = doc.createElement('span');
        label.textContent = name;
        const x = doc.createElement('button');
        x.type = 'button';
        x.className = 'chip-x';
        x.setAttribute('aria-label', `Remove ${name}`);
        x.textContent = '×';
        x.addEventListener('click', e => {
          e.stopPropagation();
          values.splice(i, 1);
          hideHint();
          changed();
          input.focus();
        });
        chip.append(label, x);
        chips.appendChild(chip);
      });
    }

    function renderQuick() {
      const box = opts.quickContainer;
      if (!box) return;
      box.textContent = '';
      for (const t of suggestTags('', getTags(), { exclude: values, limit: opts.quickLimit || 8 })) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'quick-chip';
        b.textContent = t.name;
        b.addEventListener('click', () => commit(t.name));
        box.appendChild(b);
      }
    }

    function hideHint() {
      hint.hidden = true;
      hint.textContent = '';
    }

    // Offer a correction for a tag that does not exist but is close to one that
    // does. Non-blocking: the typed tag stays unless the user taps the fix.
    function offerFix(typed, near) {
      hint.textContent = '';
      const msg = doc.createElement('span');
      msg.textContent = `“${typed}” is a new tag. Did you mean `;
      const use = doc.createElement('button');
      use.type = 'button';
      use.className = 'tag-hint-fix';
      use.textContent = near.name;
      use.addEventListener('click', () => {
        const i = values.indexOf(typed);
        if (i !== -1 && !values.some(v => key(v) === key(near.name))) values[i] = near.name;
        else if (i !== -1) values.splice(i, 1);
        hideHint();
        changed();
      });
      const tail = doc.createElement('span');
      tail.textContent = '?';
      const keep = doc.createElement('button');
      keep.type = 'button';
      keep.className = 'tag-hint-keep';
      keep.textContent = 'Keep new tag';
      keep.addEventListener('click', hideHint);
      hint.append(msg, use, tail, keep);
      hint.hidden = false;
    }

    function commit(raw) {
      const typed = normalizeTag(raw);
      if (!typed) return;
      const known = getTags();
      const existing = findExisting(typed, known);
      const name = existing ? existing.name : typed;
      if (!values.some(v => key(v) === key(name))) values.push(name);
      input.value = '';
      closeList();
      if (!existing) {
        const near = closestTag(typed, known);
        if (near) offerFix(name, near);
        else hideHint();
      } else {
        hideHint();
      }
      changed();
    }

    function closeList() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      active = -1;
    }

    function setActive(i) {
      active = i;
      [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
      if (i >= 0 && list.children[i]) input.setAttribute('aria-activedescendant', list.children[i].id);
      else input.removeAttribute('aria-activedescendant');
    }

    function openList() {
      const q = input.value;
      // With a quick-pick row on screen, an empty field shows no dropdown:
      // it would only repeat the chips and cover the "did you mean" hint.
      if (!q.trim() && opts.quickContainer) { closeList(); return; }
      items = suggestTags(q, getTags(), { exclude: values, limit: 8 });
      list.textContent = '';
      if (!items.length) { closeList(); return; }
      items.forEach((t, i) => {
        const li = doc.createElement('li');
        li.id = `${listId}-${i}`;
        li.setAttribute('role', 'option');
        li.className = t.fuzzy ? 'is-fuzzy' : '';
        const name = doc.createElement('span');
        name.className = 'tag-suggest-name';
        name.textContent = t.name;
        const count = doc.createElement('span');
        count.className = 'tag-suggest-count';
        count.textContent = String(t.count || 0);
        li.append(name, count);
        // pointerdown keeps focus in the input (so the keyboard stays up on
        // phones); the actual pick happens on click.
        li.addEventListener('pointerdown', e => e.preventDefault());
        li.addEventListener('click', () => { commit(t.name); input.focus(); });
        list.appendChild(li);
      });
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      setActive(q.trim() ? 0 : -1);
    }

    input.addEventListener('input', () => {
      // Android keyboards report most keys as keyCode 229, so commas are
      // handled here rather than in keydown.
      if (input.value.includes(',')) {
        const parts = input.value.split(',');
        const rest = parts.pop();
        parts.forEach(commit);
        input.value = rest.replace(/^\s+/, '');
      }
      openList();
    });
    input.addEventListener('focus', openList);
    input.addEventListener('blur', () => {
      // Let a tap on a suggestion land before the list goes away, then keep
      // anything typed but uncommitted as a tag.
      setTimeout(() => {
        if (doc.activeElement === input) return;
        closeList();
        if (input.value.trim()) commit(input.value);
      }, 150);
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && !list.hidden) {
        e.preventDefault();
        setActive(Math.min(active + 1, items.length - 1));
      } else if (e.key === 'ArrowUp' && !list.hidden) {
        e.preventDefault();
        setActive(Math.max(active - 1, -1));
      } else if (e.key === 'Enter' || (e.key === 'Tab' && active >= 0 && !list.hidden)) {
        if (active >= 0 && items[active]) {
          e.preventDefault();
          commit(items[active].name);
        } else if (input.value.trim()) {
          e.preventDefault();
          commit(input.value);
        } else if (e.key === 'Enter' && opts.onSubmit) {
          e.preventDefault();
          closeList();
          opts.onSubmit();
        }
      } else if (e.key === 'Escape' && !list.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeList();
      } else if (e.key === 'Backspace' && !input.value && values.length) {
        values.pop();
        hideHint();
        changed();
      }
    });

    if (opts.placeholder) input.placeholder = opts.placeholder;
    changed();

    return {
      getValues() {
        const pending = normalizeTag(input.value);
        const all = values.slice();
        if (pending) {
          const existing = findExisting(pending, getTags());
          const name = existing ? existing.name : pending;
          if (!all.some(v => key(v) === key(name))) all.push(name);
        }
        return all;
      },
      setValues(list) {
        values.length = 0;
        for (const v of list || []) {
          const t = normalizeTag(v);
          if (t && !values.some(x => key(x) === key(t))) values.push(t);
        }
        input.value = '';
        hideHint();
        changed();
      },
      clear() { this.setValues([]); },
      focus() { input.focus(); },
      refresh() { renderChips(); renderQuick(); }
    };
  }

  root.KeeperTags = {
    MAX_TAG_LENGTH,
    normalizeTag,
    splitTags,
    editDistance,
    typoThreshold,
    findExisting,
    closestTag,
    suggestTags,
    findNearDuplicates,
    attach
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

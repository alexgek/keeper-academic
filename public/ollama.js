// Ollama client for local LLM processing
// All calls go to localhost Ollama instance from the browser

const OLLAMA_DEFAULTS = {
  url: 'http://localhost:11434',
  model: 'qwen2.5:7b',
  numCtx: 8192,
  // Cap output by default. Unbounded generation (0) lets a chatty or
  // reasoning-capable model grow the KV cache until memory runs out.
  numPredict: 1024
};

function getSettings() {
  return {
    url: localStorage.getItem('keeper_ollama_url') || OLLAMA_DEFAULTS.url,
    model: localStorage.getItem('keeper_ollama_model') || OLLAMA_DEFAULTS.model,
    numCtx: parseInt(localStorage.getItem('keeper_ollama_ctx')) || OLLAMA_DEFAULTS.numCtx
  };
}

function saveSettings(settings) {
  localStorage.setItem('keeper_ollama_url', settings.url);
  localStorage.setItem('keeper_ollama_model', settings.model);
  localStorage.setItem('keeper_ollama_ctx', settings.numCtx.toString());
}

// Check if Ollama is running and list available models
async function checkConnection() {
  const { url } = getSettings();
  try {
    const res = await fetch(`${url}/api/tags`);
    if (!res.ok) return { connected: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map(m => m.name);
    return { connected: true, models };
  } catch {
    return { connected: false, models: [] };
  }
}

// Resolve the configured model against what Ollama actually has installed.
// getSettings() falls back to the default only when the key is absent — a model
// deleted from Ollama leaves a live key holding a dead name, which every call
// would otherwise send verbatim and fail on.
async function resolveModel(url, configured, signal) {
  const res = await fetch(`${url}/api/tags`, { signal });
  if (!res.ok) throw new Error('Cannot reach Ollama to list models');
  const available = ((await res.json()).models || []).map(m => m.name);

  if (available.length === 0) {
    throw new Error(`Ollama has no models installed. Run: ollama pull ${OLLAMA_DEFAULTS.model}`);
  }
  if (available.includes(configured)) return { model: configured, fellBack: false };

  // Prefer another tag of the same family, then the built-in default, then anything.
  const base = (configured || '').split(':')[0];
  const replacement =
    available.find(m => m.split(':')[0] === base) ||
    available.find(m => m === OLLAMA_DEFAULTS.model) ||
    available[0];

  return { model: replacement, fellBack: true, previous: configured };
}

// Strip HTML to plain text.
//
// DOMParser, not `div.innerHTML = html`. Article content is untrusted (it comes
// from whatever page was saved) and this is the one path that does not go
// through sanitizeHtml(). A detached div will not run <script>, but browsers
// still load <img src> from detached subtrees, so an onerror= payload fires.
// A DOMParser document is inert by spec: no resource loads, no handlers.
function htmlToText(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return doc.body.textContent || '';
}

// Room left for the article itself once the rest of the prompt and the
// answer are accounted for. Ollama drops the START of an over-long prompt —
// the instructions — so the article has to give way, not the other way round.
function textBudget(otherPromptChars) {
  const { numCtx } = getSettings();
  const stored = parseInt(localStorage.getItem('keeper_ollama_num_predict'), 10);
  const numPredict = Number.isFinite(stored) && stored > 0 ? stored : OLLAMA_DEFAULTS.numPredict;
  const ctx = numCtx || OLLAMA_DEFAULTS.numCtx;
  const budget = ctx - numPredict - Math.ceil(otherPromptChars / 4) - 200;
  return Math.max(1000, Math.min(6000, budget));
}

// --- Research profile ---
//
// Free text the user writes about their own research (stored server-side,
// loaded by app.js). When set, insight prompts ask for a research_angle: what
// the item could mean for that research. Empty means no research angle.
let promptProfile = '';
const PROFILE_PROMPT_LIMIT = 4000;

function setResearchProfile(text) {
  promptProfile = String(text || '').trim().slice(0, PROFILE_PROMPT_LIMIT);
}

function anglePrompt(kind) {
  if (!promptProfile) return { field: '', rule: '', block: '' };
  return {
    field: `, "research_angle": {"puzzles": ["..."], "concepts": ["..."], "field_sites": ["..."], "questions": ["..."]}`,
    rule: `
- research_angle: what this ${kind} could mean for MY RESEARCH (profile below). Be specific to this ${kind}; no generic advice. Every list may be empty if the ${kind} offers nothing real — an empty list is better than a forced one:
  - puzzles: 1-3 things in the ${kind} that are surprising, contradictory or unexplained from the perspective of my frameworks — anomalies worth explaining, not confirmations
  - concepts: 1-4 concepts (from my own work or my fields) the ${kind} bears on. Name the concept, then say in a few words whether the ${kind} illustrates, extends or challenges it
  - field_sites: 1-3 concrete sites, actors, communities, organisations, events or controversies in or implied by the ${kind} that could be studied with my methods. Say who or where, and what one would observe or ask
  - questions: 1-2 research questions this ${kind} raises, phrased as I might pose them`,
    block: `

MY RESEARCH PROFILE (who I am and what I study — use only for research_angle):
"""
${promptProfile}
"""`
  };
}

// Prepare article text, truncating if needed
function prepareText(content, maxTokens = 6000) {
  let text = htmlToText(content);
  const estimatedTokens = text.length / 4;
  if (estimatedTokens > maxTokens) {
    text = text.substring(0, maxTokens * 4) + '\n\n[Article truncated for processing]';
  }
  return text;
}

// Stream a generation from Ollama, calling onToken for each chunk
async function generate(prompt, { onToken, onThinking, onDone, onError, onModelFallback, signal } = {}) {
  const { url, model: configuredModel, numCtx } = getSettings();
  const stored = localStorage.getItem('keeper_ollama_num_predict');
  const numPredict = stored === null
    ? OLLAMA_DEFAULTS.numPredict
    : parseInt(stored) || 0;
  try {
    const resolved = await resolveModel(url, configuredModel, signal);
    if (resolved.fellBack) {
      // Persist so the correction sticks and AI Settings reflects reality.
      localStorage.setItem('keeper_ollama_model', resolved.model);
      if (onModelFallback) onModelFallback(resolved.previous, resolved.model);
    }
    const model = resolved.model;

    const options = { num_ctx: numCtx };
    if (numPredict > 0) options.num_predict = numPredict;

    const res = await fetch(`${url}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: true,
        // Reasoning-capable models (gemma4, qwen3, deepseek-r1) otherwise emit a
        // long thinking trace we never render and then discard. We only want the JSON.
        think: false,
        options
      }),
      signal
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Ollama error: ${err}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullResponse = '';
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep incomplete line

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const chunk = JSON.parse(line);
          // If a model ignores think:false, surface it as progress instead of
          // streaming nothing — otherwise the UI looks hung during reasoning.
          if (chunk.thinking && onThinking) onThinking(chunk.thinking);
          if (chunk.response) {
            fullResponse += chunk.response;
            if (onToken) onToken(chunk.response, fullResponse);
          }
        } catch { /* skip malformed lines */ }
      }
    }

    if (onDone) onDone(fullResponse);
    return fullResponse;
  } catch (error) {
    if (onError) onError(error);
    throw error;
  }
}

// The reader's own take on an item ("notes"), as prompt pieces. The summary
// must stay an account of the article; the take gets its own output field so
// the model engages with it instead of blending the reader's opinion into
// what the article is said to claim.
const NOTE_PROMPT_LIMIT = 2000;

function takePrompt(article, jsonLabel) {
  const note = (article.note || '').trim();
  if (!note) return { field: '', rule: '', block: '' };
  return {
    field: `, "take_response": "2-3 sentences responding to my take"`,
    rule: `
- take_response: 2-3 sentences engaging with MY TAKE below: where the ${jsonLabel} supports it, where it challenges or complicates it, and anything I may have missed. Address me as "you". Base this on the ${jsonLabel}'s content, not general knowledge
- Keep the summary and other fields about the ${jsonLabel} itself; do not attribute my take to the author`,
    block: `

MY TAKE (my own notes on this ${jsonLabel}, written by me, not the author):
"""
${note.slice(0, NOTE_PROMPT_LIMIT)}
"""`
  };
}

// Generate article insights (summary + key points + suggested tags)
async function generateInsights(article, existingTags, callbacks = {}) {
  const tagList = existingTags.length > 0
    ? `\nExisting tags in the library: ${existingTags.join(', ')}`
    : '';
  const take = takePrompt(article, 'article');
  const angle = anglePrompt('article');

  const head = `Analyze this article and provide a JSON response with exactly this format:
{"summary": "3-5 sentence summary of the article", "key_points": ["point 1", "point 2", "point 3"], "suggested_tags": ["tag1", "tag2", "tag3"]${take.field}${angle.field}}

Rules:
- summary: 3-5 concise sentences covering the main argument and conclusions
- key_points: 3-7 key takeaways, each one sentence
- suggested_tags: 3-5 lowercase tags. Prefer from existing tags when relevant.${tagList}${take.rule}${angle.rule}

Respond with ONLY valid JSON, no other text.${angle.block}${take.block}

Title: ${article.title}
Author: ${article.author || 'Unknown'}
Source: ${article.site_name || ''}

`;
  const prompt = head + prepareText(article.content, textBudget(head.length));

  const raw = await generate(prompt, callbacks);
  return parseJsonResponse(raw);
}

// Generate academic paper insights (methodology, findings, limitations)
async function generateAcademicInsights(article, existingTags, callbacks = {}) {
  // Prefer abstract for academic papers, fall back to content
  const text = article.abstract || prepareText(article.content || '');
  const tagList = existingTags.length > 0
    ? `\nExisting tags in the library: ${existingTags.join(', ')}`
    : '';
  const take = takePrompt(article, 'paper');
  const angle = anglePrompt('paper');

  const prompt = `Analyze this academic paper and provide a JSON response with exactly this format:
{"summary": "3-5 sentence summary", "methodology": "1-2 sentences on research method", "key_findings": ["finding 1", "finding 2"], "limitations": ["limitation 1"], "relevance": "1-2 sentences on broader significance", "suggested_tags": ["tag1", "tag2"]${take.field}${angle.field}}

Rules:
- summary: 3-5 sentences on the research question, approach, and conclusions
- methodology: 1-2 sentences on the research method/design (write "Not available" if insufficient information)
- key_findings: 3-5 main results or contributions
- limitations: 1-3 noted limitations or gaps (write ["Not discussed"] if none apparent)
- relevance: 1-2 sentences on why this paper matters or how it connects to broader themes
- suggested_tags: 3-5 lowercase tags. Prefer from existing tags when relevant.${tagList}${take.rule}${angle.rule}

Respond with ONLY valid JSON, no other text.${angle.block}${take.block}

Title: ${article.title}
Authors: ${article.author || 'Unknown'}
Publication: ${article.publication || article.site_name || ''}
Type: ${article.item_type || 'article'}
DOI: ${article.doi || ''}

${text}`;

  const raw = await generate(prompt, callbacks);
  return parseJsonResponse(raw);
}

// Generate Range Vibe summary
async function generateRangeVibe(articles, rangeLabel, callbacks = {}) {
  const articleSummaries = articles.map(a => {
    const tags = a.tags ? ` [${a.tags}]` : '';
    const summary = a.insight_summary ? `\n  Summary: ${a.insight_summary.substring(0, 200)}` : '';
    return `- "${a.title}" (${a.site_name || 'unknown'})${tags}${summary}${rangeNoteLine(a)}`;
  }).join('\n');

  const hasSummaries = articles.some(a => a.insight_summary);
  const hasNotes = articles.some(a => a.note);
  const contextNote = (hasSummaries
    ? ' Some articles include AI-generated summaries — use them for deeper insight into what I actually read, not just titles.'
    : '') + (hasNotes
    ? ' Lines marked "My take" are my own notes — use them to describe what I think about these topics, not only what I read, and point out where my views seem to be forming or shifting.'
    : '');

  const prompt = `I saved ${articles.length} articles ${rangeLabel}. Based on the titles, sources, tags, and summaries below, write 3-4 sentences describing my reading interests and patterns during this period. Be specific about themes, not generic. If there are clear topic clusters, mention them.${contextNote}

Articles saved:
${articleSummaries}

Provide ONLY the 3-4 sentence insight, no preamble:`;

  return await generate(prompt, callbacks);
}

// The reader's note on an item, trimmed for multi-article prompts.
function rangeNoteLine(a) {
  if (!a.note) return '';
  const note = a.note.replace(/\s+/g, ' ').trim();
  return `\n  My take: ${note.length > 300 ? note.substring(0, 300) + '…' : note}`;
}

// Generate research theme analysis across articles
async function generateResearchThemes(articles, rangeLabel, callbacks = {}) {
  const articleSummaries = articles.map(a => {
    const authors = a.author ? ` by ${a.author}` : '';
    const tags = a.tags ? ` [${a.tags}]` : '';
    const type = a.item_type ? ` (${a.item_type})` : '';
    const summary = a.insight_summary ? `\n  Summary: ${a.insight_summary.substring(0, 200)}` : '';
    return `- "${a.title}"${authors}${type}${tags}${summary}${rangeNoteLine(a)}`;
  }).join('\n');
  const notesRule = articles.some(a => a.note)
    ? '\n- Lines marked "My take" are my own notes; use them when naming themes and connections, and reflect my positions where relevant'
    : '';
  const profileBlock = promptProfile
    ? `\n- gaps and connections: judge them against my research profile below, so they point toward research I could do\n\nMY RESEARCH PROFILE:\n"""\n${promptProfile.slice(0, 1500)}\n"""`
    : '';

  const prompt = `I have ${articles.length} saved articles/papers ${rangeLabel}. Analyze them and respond in JSON:
{"themes": [{"name": "theme name", "description": "1 sentence", "items": ["title1", "title2"]}, ...], "gaps": ["gap1"], "connections": ["connection1"]}

Rules:
- themes: 2-5 topic clusters, each with a name, 1-sentence description, and list of item titles that belong
- gaps: 1-3 topics that seem underrepresented given the apparent research interests
- connections: 2-3 non-obvious connections between items across different themes${notesRule}${profileBlock}

Articles:
${articleSummaries}

Respond with ONLY valid JSON, no other text.`;

  const raw = await generate(prompt, callbacks);
  return parseJsonResponse(raw);
}

// Try to extract JSON from LLM response (handles markdown fences, extra text)
function parseJsonResponse(raw) {
  let cleaned = raw.trim();
  // Remove markdown code fences
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  // Try to find JSON object
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      return JSON.parse(match[0]);
    } catch { /* fall through */ }
  }
  return { summary: raw, key_points: [], suggested_tags: [] };
}

window.Ollama = {
  getSettings,
  saveSettings,
  checkConnection,
  resolveModel,
  generate,
  generateInsights,
  generateAcademicInsights,
  generateRangeVibe,
  generateResearchThemes,
  setResearchProfile,
  DEFAULTS: OLLAMA_DEFAULTS
};

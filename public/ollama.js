// Ollama client for local LLM processing
// All calls go to localhost Ollama instance from the browser

const OLLAMA_DEFAULTS = {
  url: 'http://localhost:11434',
  model: 'qwen2.5:7b',
  numCtx: 8192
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

// Strip HTML to plain text
function htmlToText(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.textContent || div.innerText || '';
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
async function generate(prompt, { onToken, onDone, onError, signal } = {}) {
  const { url, model, numCtx } = getSettings();
  const numPredict = parseInt(localStorage.getItem('keeper_ollama_num_predict')) || 0;
  try {
    const options = { num_ctx: numCtx };
    if (numPredict > 0) options.num_predict = numPredict;

    const res = await fetch(`${url}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: true,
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

// Generate article insights (summary + key points + suggested tags)
async function generateInsights(article, existingTags, callbacks = {}) {
  const text = prepareText(article.content);
  const tagList = existingTags.length > 0
    ? `\nExisting tags in the library: ${existingTags.join(', ')}`
    : '';

  const prompt = `Analyze this article and provide a JSON response with exactly this format:
{"summary": "3-5 sentence summary of the article", "key_points": ["point 1", "point 2", "point 3"], "suggested_tags": ["tag1", "tag2", "tag3"]}

Rules:
- summary: 3-5 concise sentences covering the main argument and conclusions
- key_points: 3-7 key takeaways, each one sentence
- suggested_tags: 3-5 lowercase tags. Prefer from existing tags when relevant.${tagList}

Respond with ONLY valid JSON, no other text.

Title: ${article.title}
Author: ${article.author || 'Unknown'}
Source: ${article.site_name || ''}

${text}`;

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

  const prompt = `Analyze this academic paper and provide a JSON response with exactly this format:
{"summary": "3-5 sentence summary", "methodology": "1-2 sentences on research method", "key_findings": ["finding 1", "finding 2"], "limitations": ["limitation 1"], "relevance": "1-2 sentences on broader significance", "suggested_tags": ["tag1", "tag2"]}

Rules:
- summary: 3-5 sentences on the research question, approach, and conclusions
- methodology: 1-2 sentences on the research method/design (write "Not available" if insufficient information)
- key_findings: 3-5 main results or contributions
- limitations: 1-3 noted limitations or gaps (write ["Not discussed"] if none apparent)
- relevance: 1-2 sentences on why this paper matters or how it connects to broader themes
- suggested_tags: 3-5 lowercase tags. Prefer from existing tags when relevant.${tagList}

Respond with ONLY valid JSON, no other text.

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
    return `- "${a.title}" (${a.site_name || 'unknown'})${tags}${summary}`;
  }).join('\n');

  const hasSummaries = articles.some(a => a.insight_summary);
  const contextNote = hasSummaries
    ? ' Some articles include AI-generated summaries — use them for deeper insight into what I actually read, not just titles.'
    : '';

  const prompt = `I saved ${articles.length} articles ${rangeLabel}. Based on the titles, sources, tags, and summaries below, write 3-4 sentences describing my reading interests and patterns during this period. Be specific about themes, not generic. If there are clear topic clusters, mention them.${contextNote}

Articles saved:
${articleSummaries}

Provide ONLY the 3-4 sentence insight, no preamble:`;

  return await generate(prompt, callbacks);
}

// Generate research theme analysis across articles
async function generateResearchThemes(articles, rangeLabel, callbacks = {}) {
  const articleSummaries = articles.map(a => {
    const authors = a.author ? ` by ${a.author}` : '';
    const tags = a.tags ? ` [${a.tags}]` : '';
    const type = a.item_type ? ` (${a.item_type})` : '';
    const summary = a.insight_summary ? `\n  Summary: ${a.insight_summary.substring(0, 200)}` : '';
    return `- "${a.title}"${authors}${type}${tags}${summary}`;
  }).join('\n');

  const prompt = `I have ${articles.length} saved articles/papers ${rangeLabel}. Analyze them and respond in JSON:
{"themes": [{"name": "theme name", "description": "1 sentence", "items": ["title1", "title2"]}, ...], "gaps": ["gap1"], "connections": ["connection1"]}

Rules:
- themes: 2-5 topic clusters, each with a name, 1-sentence description, and list of item titles that belong
- gaps: 1-3 topics that seem underrepresented given the apparent research interests
- connections: 2-3 non-obvious connections between items across different themes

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
  generate,
  generateInsights,
  generateAcademicInsights,
  generateRangeVibe,
  generateResearchThemes,
  DEFAULTS: OLLAMA_DEFAULTS
};

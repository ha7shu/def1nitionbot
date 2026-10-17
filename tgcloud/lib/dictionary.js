import { fetch } from 'sdk';
import { withTimeout, sleep } from './util.js';

const MAX_RETRIES = 2;
const RETRY_BACKOFF_MS = 500;
const RETRYABLE = new Set([502, 503, 504]);

const MAX_MEANINGS = 3;
const MAX_DEFS_PER_MEANING = 2;
const MAX_SYNONYMS = 4;
const MAX_ANTONYMS = 4;

const HINDI_TOTAL_TIMEOUT_MS = 3000;    // how long a reply will wait for Hindi
const HINDI_PROVIDER_TIMEOUT_MS = 2500;
const HEDGE_DELAY_MS = 1500;            // start the 2nd dictionary provider if the 1st is this slow
const REQUEST_TIMEOUT_MS = 5000;

const LINGVA_INSTANCES = ['https://lingva.ml', 'https://lingva.lunar.icu'];
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; WordWiseDefinitionBot/1.0)' };

export class DictionaryServiceUnavailable extends Error {}

// Legacy Telegram Markdown special characters
export function escapeMd(text) {
  return String(text).replace(/([_*`\[])/g, '\\$1');
}

// sdk fetch has no documented timeout option, so timeouts are enforced with withTimeout().

async function getWithRetries(url) {
  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    let res = null;
    try {
      res = await withTimeout(fetch(url), REQUEST_TIMEOUT_MS);
    } catch (e) {
      lastErr = e;
      console.warn(`Request to ${url} failed (attempt ${attempt}/${MAX_RETRIES}): ${e}`);
    }
    if (res) {
      if (!RETRYABLE.has(res.status)) return res;
      lastErr = new Error(`${res.status} from ${url}`);
      console.warn(`Request to ${url} returned ${res.status} (attempt ${attempt}/${MAX_RETRIES})`);
    }
    if (attempt < MAX_RETRIES) await sleep(RETRY_BACKOFF_MS * attempt);
  }
  throw new DictionaryServiceUnavailable(`${url} unavailable after retries: ${lastErr}`);
}

const uniq = (arr) => [...new Set(arr)];

// --- Provider: dictionaryapi.dev --------------------------------------------
async function fetchDictionaryApiDev(word) {
  const res = await getWithRetries(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`dictionaryapi.dev ${res.status}`);

  const entry = (await res.json())[0];
  const phonetic = entry.phonetic ||
    (entry.phonetics || []).find((p) => p.text)?.text || null;

  const meanings = (entry.meanings || []).map((m) => ({
    partOfSpeech: m.partOfSpeech || '',
    definitions: (m.definitions || []).map((d) => ({
      definition: d.definition || '', example: d.example || null,
    })),
    synonyms: m.synonyms || [],
    antonyms: m.antonyms || [],
  }));
  return { word: entry.word || word, phonetic, meanings };
}

// --- Provider: freedictionaryapi.com ----------------------------------------
async function fetchFreeDictionaryApi(word) {
  const res = await getWithRetries(
    `https://freedictionaryapi.com/api/v1/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`freedictionaryapi ${res.status}`);

  const data = await res.json();
  const entries = data.entries || [];
  if (!entries.length) return null;

  let phonetic = null;
  for (const e of entries) {
    const p = (e.pronunciations || [])[0]?.text;
    if (p) { phonetic = p; break; }
  }

  const meanings = [];
  for (const e of entries) {
    const definitions = [];
    const synonyms = [];
    const antonyms = [];
    for (const s of e.senses || []) {
      if (s.definition) {
        definitions.push({ definition: s.definition, example: (s.examples || [])[0] || null });
      }
      synonyms.push(...(s.synonyms || []));
      antonyms.push(...(s.antonyms || []));
    }
    synonyms.push(...(e.synonyms || []));
    antonyms.push(...(e.antonyms || []));
    if (!definitions.length) continue;
    meanings.push({
      partOfSpeech: e.partOfSpeech || '',
      definitions,
      synonyms: uniq(synonyms),
      antonyms: uniq(antonyms),
    });
  }
  if (!meanings.length) return null;
  return { word: data.word || word, phonetic, meanings };
}

const PROVIDERS = [
  ['freedictionaryapi.com', fetchFreeDictionaryApi],
  ['dictionaryapi.dev', fetchDictionaryApiDev],
];

// --- Hindi translation (best effort) ----------------------------------------
// NOTE: no env vars on this platform, so the optional MyMemory email boost is
// a constant here. Put a real address in to raise the anonymous quota.
const MYMEMORY_EMAIL = '';

async function fetchMyMemory(word) {
  let url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en%7Chi`;
  if (MYMEMORY_EMAIL) url += `&de=${encodeURIComponent(MYMEMORY_EMAIL)}`;
  try {
    const res = await withTimeout(fetch(url, { headers: HEADERS }), HINDI_PROVIDER_TIMEOUT_MS);
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    if (data.responseStatus !== 200) return null;
    const t = (data.responseData?.translatedText || '').trim();
    if (!t || t.toUpperCase().includes('MYMEMORY WARNING')) return null;
    if (t.toLowerCase() === word.trim().toLowerCase()) return null;
    return t;
  } catch (e) {
    console.warn(`MyMemory failed for ${word}: ${e}`);
    return null;
  }
}

async function fetchLingva(word) {
  for (const base of LINGVA_INSTANCES) {
    try {
      const res = await withTimeout(
        fetch(`${base}/api/v1/en/hi/${encodeURIComponent(word)}`, { headers: HEADERS }),
        HINDI_PROVIDER_TIMEOUT_MS);
      if (!res.ok) throw new Error(`status ${res.status}`);
      const t = ((await res.json()).translation || '').trim();
      if (t && t.toLowerCase() !== word.trim().toLowerCase()) return t;
    } catch (e) {
      console.warn(`Lingva ${base} failed for ${word}: ${e}`);
    }
  }
  return null;
}

async function fetchHindi(word) {
  return (await fetchMyMemory(word)) || (await fetchLingva(word));
}

// Never rejects: resolves to null on timeout or failure.
export async function fetchHindiWithTimeout(word) {
  try {
    return await withTimeout(fetchHindi(word), HINDI_TOTAL_TIMEOUT_MS);
  } catch (_) {
    return null;
  }
}

export function composeText(body, hindi) {
  return hindi ? `${body}\n\nHindi: *${escapeMd(hindi)}*` : body;
}

// --- Formatting + orchestration ---------------------------------------------
function formatEntry(entry) {
  const lines = [`*${escapeMd(entry.word)}*`];
  if (entry.phonetic) lines.push(`_${entry.phonetic}_`);

  let firstDefinition = null;
  const allSyn = [];
  const allAnt = [];

  for (const m of entry.meanings.slice(0, MAX_MEANINGS)) {
    lines.push(`\n*${m.partOfSpeech}*`);
    m.definitions.slice(0, MAX_DEFS_PER_MEANING).forEach((d, i) => {
      lines.push(`${i + 1}. ${escapeMd(d.definition)}`);
      if (d.example) lines.push(`   e.g. "${escapeMd(d.example)}"`);
      if (firstDefinition === null) firstDefinition = d.definition;
    });
    if (m.synonyms.length) {
      lines.push(`Synonyms: ${m.synonyms.slice(0, MAX_SYNONYMS).map((s) => `*${escapeMd(s)}*`).join(', ')}`);
      allSyn.push(...m.synonyms);
    }
    if (m.antonyms.length) {
      lines.push(`Antonyms: ${m.antonyms.slice(0, MAX_ANTONYMS).map((a) => `*${escapeMd(a)}*`).join(', ')}`);
      allAnt.push(...m.antonyms);
    }
  }

  return {
    text: lines.join('\n'),
    word: entry.word,
    definition: firstDefinition,
    synonyms: uniq(allSyn),
    antonyms: uniq(allAnt),
  };
}

// Hedged provider lookup. Provider 1 starts immediately; provider 2 starts as
// soon as provider 1 fails / says "not found", or after HEDGE_DELAY_MS if
// provider 1 is just slow. The first provider to return an entry wins.
function hedgedLookup(word) {
  return new Promise((resolve) => {
    const total = PROVIDERS.length;
    let started = 0, settled = 0, done = false;
    let definitive = false, lastError = null, timer = null;

    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const onSettled = () => {
      settled++;
      if (settled === total) finish({ entry: null, definitive, lastError });
      else if (started < total) startNext(); // don't wait for the hedge timer
    };

    const startNext = () => {
      if (done || started >= total) return;
      if (timer) { clearTimeout(timer); timer = null; }
      const [name, fetchFn] = PROVIDERS[started++];
      if (started < total && typeof setTimeout === 'function') {
        timer = setTimeout(startNext, HEDGE_DELAY_MS);
      }
      Promise.resolve().then(() => fetchFn(word)).then(
        (entry) => {
          definitive = true;
          if (entry) finish({ entry, definitive, lastError });
          else onSettled(); // confirmed "not found" here; others may still know it
        },
        (err) => {
          console.warn(`Provider ${name} failed for ${word}: ${err}`);
          lastError = err;
          onSettled();
        },
      );
    };

    startNext();
  });
}

// Network lookup. Returns the BASE message in `text` plus `hindi` separately so
// the cache can store them independently. Use composeText() to join them.
export async function getWordInfo(word) {
  const hindiPromise = fetchHindiWithTimeout(word); // runs in parallel, never rejects

  const { entry, definitive, lastError } = await hedgedLookup(word);

  if (entry) {
    const info = formatEntry(entry);
    info.hindi = await hindiPromise;
    return info;
  }

  if (definitive) {
    return { text: `Sorry, I couldn't find a definition for *${escapeMd(word)}*.`,
             word: null, definition: null, synonyms: [], antonyms: [], hindi: null };
  }
  throw new DictionaryServiceUnavailable(`All dictionary providers unavailable: ${lastError}`);
}

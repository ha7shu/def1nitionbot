import { fetch } from 'sdk';
import { withTimeout, sleep, shorten } from './util.js';

// --- Tunables ---------------------------------------------------------------
const MAX_RETRIES = 2;                  // total attempts per provider URL
const RETRY_BACKOFF_MS = 500;
const RETRYABLE = new Set([502, 503, 504]);
const REQUEST_TIMEOUT_MS = 5000;
const HEDGE_DELAY_MS = 1500;            // start the 2nd dictionary provider if the 1st is this slow

const MAX_MEANINGS = 3;                 // parts of speech shown
const MAX_DEFS_PER_MEANING = 2;
const MAX_SYNONYMS = 4;
const MAX_ANTONYMS = 4;
const MAX_DEFINITION_CHARS = 400;
const MAX_EXAMPLE_CHARS = 250;
const MAX_MESSAGE_CHARS = 3800;         // Telegram's hard limit is 4096

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; WordWiseDefinitionBot/1.0)' };

export class DictionaryServiceUnavailable extends Error {}

// Escape the special characters of Telegram's legacy "Markdown" parse mode.
export function escapeMd(text) {
  return String(text).replace(/([_*`\[])/g, '\\$1');
}

const uniq = (arr) => [...new Set(arr)];
const wordList = (arr) =>
  uniq((arr || []).filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()));

// --- HTTP -------------------------------------------------------------------
// The sdk's fetch has no documented timeout option, so timeouts use withTimeout().
async function getWithRetries(url) {
  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    let res = null;
    try {
      res = await withTimeout(fetch(url, { headers: HEADERS }), REQUEST_TIMEOUT_MS);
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

// --- Provider: freedictionaryapi.com ----------------------------------------
// Every provider resolves to null ("not found") or { word, phonetic, meanings }
// where meanings = [{ partOfSpeech, definitions: [{definition, example}], synonyms, antonyms }].
async function fetchFreeDictionaryApi(word) {
  const res = await getWithRetries(
    `https://freedictionaryapi.com/api/v1/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`freedictionaryapi ${res.status}`);

  const data = await res.json();
  const entries = data.entries || [];

  const phonetic = entries.map((e) => (e.pronunciations || [])[0]?.text).find(Boolean) || null;

  const meanings = [];
  for (const e of entries) {
    const senses = e.senses || [];
    const definitions = senses
      .filter((s) => s.definition)
      .map((s) => ({ definition: s.definition, example: (s.examples || [])[0] || null }));
    if (!definitions.length) continue;
    meanings.push({
      partOfSpeech: e.partOfSpeech || '',
      definitions,
      synonyms: wordList([...senses.flatMap((s) => s.synonyms || []), ...(e.synonyms || [])]),
      antonyms: wordList([...senses.flatMap((s) => s.antonyms || []), ...(e.antonyms || [])]),
    });
  }
  if (!meanings.length) return null;
  return { word: data.word || word, phonetic, meanings };
}

// --- Provider: dictionaryapi.dev --------------------------------------------
async function fetchDictionaryApiDev(word) {
  const res = await getWithRetries(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`dictionaryapi.dev ${res.status}`);

  const entries = await res.json();
  if (!Array.isArray(entries) || !entries.length) return null;

  const phonetic = entries
    .map((e) => e.phonetic || (e.phonetics || []).find((p) => p.text)?.text)
    .find(Boolean) || null;

  const meanings = entries.flatMap((e) => (e.meanings || []).map((m) => {
    const defs = (m.definitions || []).filter((d) => d.definition);
    return {
      partOfSpeech: m.partOfSpeech || '',
      definitions: defs.map((d) => ({ definition: d.definition, example: d.example || null })),
      synonyms: wordList([...(m.synonyms || []), ...defs.flatMap((d) => d.synonyms || [])]),
      antonyms: wordList([...(m.antonyms || []), ...defs.flatMap((d) => d.antonyms || [])]),
    };
  })).filter((m) => m.definitions.length);

  if (!meanings.length) return null;
  return { word: entries[0].word || word, phonetic, meanings };
}

const PROVIDERS = [
  ['freedictionaryapi.com', fetchFreeDictionaryApi],
  ['dictionaryapi.dev', fetchDictionaryApiDev],
];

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

// --- Formatting -------------------------------------------------------------
// Providers often list the same part of speech several times (one per
// etymology); show each part of speech once.
function mergeByPartOfSpeech(meanings) {
  const byPos = new Map();
  for (const m of meanings) {
    const key = (m.partOfSpeech || '').toLowerCase();
    const cur = byPos.get(key);
    if (!cur) {
      byPos.set(key, {
        partOfSpeech: m.partOfSpeech || '',
        definitions: [...m.definitions],
        synonyms: [...m.synonyms],
        antonyms: [...m.antonyms],
      });
    } else {
      cur.definitions.push(...m.definitions);
      cur.synonyms.push(...m.synonyms);
      cur.antonyms.push(...m.antonyms);
    }
  }
  return [...byPos.values()].map((m) => ({
    ...m, synonyms: uniq(m.synonyms), antonyms: uniq(m.antonyms),
  }));
}

function formatMeaning(m) {
  const lines = [];
  if (m.partOfSpeech) lines.push(`*${escapeMd(m.partOfSpeech)}*`);

  const shown = [];
  m.definitions.slice(0, MAX_DEFS_PER_MEANING).forEach((d, i) => {
    const definition = shorten(d.definition, MAX_DEFINITION_CHARS);
    shown.push(definition);
    lines.push(`${i + 1}. ${escapeMd(definition)}`);
    if (d.example) lines.push(`   e.g. "${escapeMd(shorten(d.example, MAX_EXAMPLE_CHARS))}"`);
  });

  const bold = (list, max) => list.slice(0, max).map((s) => `*${escapeMd(s)}*`).join(', ');
  if (m.synonyms.length) lines.push(`Synonyms: ${bold(m.synonyms, MAX_SYNONYMS)}`);
  if (m.antonyms.length) lines.push(`Antonyms: ${bold(m.antonyms, MAX_ANTONYMS)}`);

  return { text: lines.join('\n'), firstDefinition: shown[0] ?? null, synonyms: m.synonyms, antonyms: m.antonyms };
}

function formatEntry(entry) {
  const head = [`*${escapeMd(entry.word)}*`];
  if (entry.phonetic) head.push(`_${escapeMd(entry.phonetic)}_`);

  let text = head.join('\n');
  const used = [];
  for (const m of mergeByPartOfSpeech(entry.meanings).slice(0, MAX_MEANINGS)) {
    const block = formatMeaning(m);
    // Always show the first block; drop later ones that would overflow the message.
    if (used.length && text.length + 2 + block.text.length > MAX_MESSAGE_CHARS) break;
    text += `\n\n${block.text}`;
    used.push(block);
  }

  return {
    text,
    word: entry.word,
    definition: used[0]?.firstDefinition ?? null,
    synonyms: uniq(used.flatMap((b) => b.synonyms)),
    antonyms: uniq(used.flatMap((b) => b.antonyms)),
  };
}

// --- Orchestration ----------------------------------------------------------
// Network lookup. Throws DictionaryServiceUnavailable if no provider answered.
export async function getWordInfo(word) {
  const { entry, definitive, lastError } = await hedgedLookup(word);

  if (entry) return formatEntry(entry);

  if (definitive) {
    return { text: `Sorry, I couldn't find a definition for *${escapeMd(word)}*.`,
             word: null, definition: null, synonyms: [], antonyms: [] };
  }
  throw new DictionaryServiceUnavailable(`All dictionary providers unavailable: ${lastError}`);
}

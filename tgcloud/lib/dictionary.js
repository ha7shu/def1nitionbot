import { fetch } from 'sdk';
import {
  withTimeout, sleep, briefDefinition, escapeHtml,
  MAX_DEFINITION_CHARS, MAX_SYNONYMS, MAX_ANTONYMS,
} from './util.js';

// --- Tunables ---------------------------------------------------------------
const MAX_RETRIES = 2;                  // total attempts per provider URL
const RETRY_BACKOFF_MS = 500;
const RETRYABLE = new Set([502, 503, 504]);
const REQUEST_TIMEOUT_MS = 3500;        // fail fast; the hedge covers a slow provider
const HEDGE_DELAY_MS = 1000;            // start the 2nd provider if the 1st is this slow

const MAX_MEANINGS = 2;                 // parts of speech shown (one short definition each)
const MAX_EXAMPLE_CHARS = 120;          // longer examples are skipped rather than cut mid-sentence

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; WordWiseDefinitionBot/1.0)' };

export class DictionaryServiceUnavailable extends Error { }

// Deduplicate case-insensitively (preserving first-seen casing) and optionally drop the headword.
function uniqCi(arr, exclude = '') {
  const seen = new Set();
  if (exclude) seen.add(exclude.toLowerCase());
  const out = [];
  for (const item of arr || []) {
    if (typeof item !== 'string') continue;
    const s = item.trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

// --- HTTP -------------------------------------------------------------------
// The sdk's fetch has no documented timeout option, so timeouts use withTimeout().
// Only 502/503/504 are retried; a 404 or other status is returned to the caller.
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

// --- Providers --------------------------------------------------------------
// Every provider resolves to null ("not found") or { word, phonetic, meanings }
// where meanings = [{ partOfSpeech, definitions: [{definition, example}], synonyms, antonyms }].

// freedictionaryapi.com
async function fetchFreeDictionaryApi(word) {
  const res = await getWithRetries(
    `https://freedictionaryapi.com/api/v1/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`freedictionaryapi ${res.status}`);

  const data = await withTimeout(res.json(), REQUEST_TIMEOUT_MS);
  const entries = Array.isArray(data?.entries) ? data.entries : [];

  const phonetic = entries.map((e) => (e.pronunciations || [])[0]?.text).find(Boolean) || null;

  const meanings = [];
  for (const e of entries) {
    const senses = e.senses || [];
    const definitions = senses
      .filter((s) => typeof s?.definition === 'string' && s.definition.trim())
      .map((s) => ({ definition: s.definition, example: (s.examples || [])[0] || null }));
    if (!definitions.length) continue;
    meanings.push({
      partOfSpeech: e.partOfSpeech || '',
      definitions,
      synonyms: uniqCi([...senses.flatMap((s) => s.synonyms || []), ...(e.synonyms || [])]),
      antonyms: uniqCi([...senses.flatMap((s) => s.antonyms || []), ...(e.antonyms || [])]),
    });
  }
  if (!meanings.length) return null;
  return { word: data.word || word, phonetic, meanings };
}

// dictionaryapi.dev
async function fetchDictionaryApiDev(word) {
  const res = await getWithRetries(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`dictionaryapi.dev ${res.status}`);

  const entries = await withTimeout(res.json(), REQUEST_TIMEOUT_MS);
  if (!Array.isArray(entries) || !entries.length) return null;

  const phonetic = entries
    .map((e) => e.phonetic || (e.phonetics || []).find((p) => p.text)?.text)
    .find(Boolean) || null;

  const meanings = entries.flatMap((e) => (e.meanings || []).map((m) => {
    const defs = (m.definitions || []).filter((d) => typeof d?.definition === 'string' && d.definition.trim());
    return {
      partOfSpeech: m.partOfSpeech || '',
      definitions: defs.map((d) => ({ definition: d.definition, example: d.example || null })),
      synonyms: uniqCi([...(m.synonyms || []), ...defs.flatMap((d) => d.synonyms || [])]),
      antonyms: uniqCi([...(m.antonyms || []), ...defs.flatMap((d) => d.antonyms || [])]),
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
    let lastError = null, timer = null;

    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const onSettled = () => {
      settled++;
      // Only treat "not found" as definitive when every provider answered cleanly
      // (a 404 from one provider plus an error/timeout from another may still exist).
      if (settled === total) finish({ entry: null, definitive: lastError === null, lastError });
      else if (started < total) startNext(); // don't wait for the hedge timer
    };

    const startNext = () => {
      if (done || started >= total) return;
      if (timer) { clearTimeout(timer); timer = null; }
      const [name, fetchFn] = PROVIDERS[started++];
      if (started < total && typeof setTimeout === 'function') {
        timer = setTimeout(startNext, HEDGE_DELAY_MS);
      }

      const t0 = Date.now();
      Promise.resolve().then(() => fetchFn(word)).then(
        (entry) => {
          console.log(`${name}: ${Date.now() - t0}ms (${entry ? 'hit' : 'miss'}) for "${word}"`);
          if (entry) finish({ entry, definitive: true, lastError });
          else onSettled(); // confirmed "not found" here; others may still know it
        },
        (err) => {
          console.warn(`${name}: failed after ${Date.now() - t0}ms for "${word}": ${err}`);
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
    ...m, synonyms: uniqCi(m.synonyms), antonyms: uniqCi(m.antonyms),
  }));
}

function formatMeaning(m) {
  const d = m.definitions[0];
  const definition = briefDefinition(d.definition, MAX_DEFINITION_CHARS);
  const lines = [m.partOfSpeech
    ? `<b>${escapeHtml(m.partOfSpeech)}</b> \u2014 ${escapeHtml(definition)}`
    : escapeHtml(definition)];

  const example = typeof d.example === 'string' ? d.example.replace(/\s+/g, ' ').trim() : '';
  if (example && example.length <= MAX_EXAMPLE_CHARS) lines.push(`e.g. "${escapeHtml(example)}"`);

  return { text: lines.join('\n'), definition, synonyms: m.synonyms, antonyms: m.antonyms };
}

// Compact card: headword + pronunciation, one short definition per part of
// speech, then a single merged synonyms / antonyms line (collecting across all
// merged parts of speech so extras from a 3rd POS are still surfaced).
function formatEntry(entry) {
  const word = String(entry.word ?? '').trim();
  const phonetic = typeof entry.phonetic === 'string' ? entry.phonetic.trim() : '';
  const merged = mergeByPartOfSpeech(entry.meanings);
  const blocks = merged.slice(0, MAX_MEANINGS).map(formatMeaning);
  const synonyms = uniqCi(merged.flatMap((m) => m.synonyms), word).slice(0, MAX_SYNONYMS);
  const antonyms = uniqCi(merged.flatMap((m) => m.antonyms), word).slice(0, MAX_ANTONYMS);

  const bold = (list) => list.map((s) => `<b>${escapeHtml(s)}</b>`).join(', ');
  const head = phonetic
    ? `<b>${escapeHtml(word)}</b> <i>${escapeHtml(phonetic)}</i>`
    : `<b>${escapeHtml(word)}</b>`;

  const sections = [head, blocks.map((b) => b.text).join('\n')];
  const extras = [];
  if (synonyms.length) extras.push(`Synonyms: ${bold(synonyms)}`);
  if (antonyms.length) extras.push(`Antonyms: ${bold(antonyms)}`);
  if (extras.length) sections.push(extras.join('\n'));

  return {
    text: sections.join('\n\n'),
    word,
    definition: blocks[0]?.definition ?? null,
    synonyms,
    antonyms,
  };
}

// --- Orchestration ----------------------------------------------------------
// Network lookup. Throws DictionaryServiceUnavailable if no provider answered.
export async function getWordInfo(word) {
  const t0 = Date.now();
  const { entry, definitive, lastError } = await hedgedLookup(word);
  console.log(`lookup "${word}": ${Date.now() - t0}ms, ` +
    `${entry ? 'found' : definitive ? 'not found' : 'providers down'}`);

  if (entry) return formatEntry(entry);

  if (definitive) {
    return {
      text: `Sorry, I couldn't find a definition for <b>${escapeHtml(word)}</b>.`,
      word: null, definition: null, synonyms: [], antonyms: []
    };
  }
  throw new DictionaryServiceUnavailable(`All dictionary providers unavailable: ${lastError}`);
}
import { fetch } from 'sdk';
import {
  withTimeout, sleep, briefDefinition, escapeHtml, normalizeInput,
  MAX_DEFINITION_CHARS, MAX_SYNONYMS, MAX_ANTONYMS,
} from './util.js';
import { isValidHindi } from './hindi.js';

// --- Tunables ---------------------------------------------------------------
const MAX_RETRIES = 2;                  // total attempts per provider URL
const RETRY_BACKOFF_MS = 500;
const RETRYABLE = new Set([502, 503, 504]);
const REQUEST_TIMEOUT_MS = 4500;        // slightly higher for ?translations=true payloads
const HEDGE_DELAY_MS = 1000;            // start the 2nd provider if the 1st is this slow

const MAX_MEANINGS = 3;                 // parts of speech shown
const MAX_DEFS_PRIMARY = 2;             // senses shown for the first part of speech
const MAX_EXAMPLE_CHARS = 180;          // pick the first example fitting under this cap
const MAX_HINDI_TERMS = 3;              // Devanagari terms shown on the bottom Hindi line

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; WordWiseDefinitionBot/1.0)' };

// Matches stub / cross-reference glosses like "Alternative spelling of bona fide".
const REDIRECT_RE = /^(?:(?:an?\s+)?(?:alternative|alt\.?|variant|non-?standard|obsolete|archaic|dated|rare|dialectal|regional|colloquial|informal|slang|eye dialect|phonetic|british|uk|u\.k\.|american|us|u\.s\.|australian|canadian|commonwealth|oxford|short|clipped|abbreviated|contracted|plural|singular|simple\s+past(?:\s+and\s+past\s+participle)?|past\s+tense|past\s+participle|present\s+participle|third[- ]person\s+singular(?:\s+simple\s+present(?:\s+indicative)?)?|comparative|superlative|inflected|inflectional?|gerund)\s+(?:(?:spelling|form|term|name|capitali[sz]ation|version|tense|participle|indicative)\s+)?of|misspelling\s+of|contraction\s+of|abbreviation\s+of|initialism\s+of|acronym\s+of|clipping\s+of|synonym\s+of|inflection\s+of|see(?:\s+also)?)\s+(.+)$/i;
const BAD_REDIRECT_TARGETS = new Set(['above', 'below', 'here', 'there', 'also']);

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
// Every provider resolves to null ("not found") or { word, meanings, hindi }
// where meanings = [{ partOfSpeech, definitions: [{definition, examples}], synonyms, antonyms }].

// freedictionaryapi.com (with Wiktionary per-sense translations)
async function fetchFreeDictionaryApi(word) {
  const res = await getWithRetries(
    `https://freedictionaryapi.com/api/v1/entries/en/${encodeURIComponent(word.toLowerCase())}?translations=true`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`freedictionaryapi ${res.status}`);

  const data = await withTimeout(res.json(), REQUEST_TIMEOUT_MS);
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  const headword = String(data?.word || word).trim();

  const meanings = [];
  const hindiRaw = [];
  for (const e of entries) {
    const senses = e.senses || [];
    const definitions = senses
      .filter((s) => typeof s?.definition === 'string' && s.definition.trim())
      .map((s) => ({
        definition: s.definition,
        examples: (Array.isArray(s.examples) ? s.examples : [])
          .filter((x) => typeof x === 'string' && x.trim()),
      }));
    if (!definitions.length) continue;
    for (const tr of [...senses.flatMap((s) => s.translations || []), ...(e.translations || [])]) {
      const code = String(tr?.language?.code || '').toLowerCase();
      if (code === 'hi' && isValidHindi(tr?.word, headword)) hindiRaw.push(tr.word);
    }
    meanings.push({
      partOfSpeech: e.partOfSpeech || '',
      definitions,
      synonyms: uniqCi([...senses.flatMap((s) => s.synonyms || []), ...(e.synonyms || [])]),
      antonyms: uniqCi([...senses.flatMap((s) => s.antonyms || []), ...(e.antonyms || [])]),
    });
  }
  if (!meanings.length) return null;
  return { word: headword, meanings, hindi: uniqCi(hindiRaw) };
}

// dictionaryapi.dev
async function fetchDictionaryApiDev(word) {
  const res = await getWithRetries(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`dictionaryapi.dev ${res.status}`);

  const entries = await withTimeout(res.json(), REQUEST_TIMEOUT_MS);
  if (!Array.isArray(entries) || !entries.length) return null;

  const meanings = entries.flatMap((e) => (e.meanings || []).map((m) => {
    const defs = (m.definitions || []).filter((d) => typeof d?.definition === 'string' && d.definition.trim());
    return {
      partOfSpeech: m.partOfSpeech || '',
      definitions: defs.map((d) => ({
        definition: d.definition,
        examples: typeof d.example === 'string' && d.example.trim() ? [d.example] : [],
      })),
      synonyms: uniqCi([...(m.synonyms || []), ...defs.flatMap((d) => d.synonyms || [])]),
      antonyms: uniqCi([...(m.antonyms || []), ...defs.flatMap((d) => d.antonyms || [])]),
    };
  })).filter((m) => m.definitions.length);

  if (!meanings.length) return null;
  return { word: entries[0].word || word, meanings, hindi: [] };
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

// --- Redirects & Formatting -------------------------------------------------
// Parse stub definitions like "Alternative spelling of bona fide." into { label, target }.
function parseRedirect(defText) {
  const text = String(defText ?? '').replace(/\s+/g, ' ').trim();
  const m = REDIRECT_RE.exec(text);
  if (!m) return null;
  const raw = m[1]
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s*[;,:].*$/, '')
    .split(/\s+or\s+/i)[0]
    .trim();
  const parsed = normalizeInput(raw);
  if (!parsed.ok || BAD_REDIRECT_TARGETS.has(parsed.word.toLowerCase())) return null;
  return {
    label: text.replace(/[\s.,;:]+$/, '').replace(/^(.)/, (c) => c.toLowerCase()),
    target: parsed.word,
  };
}

function hasRealDefinition(entry) {
  return entry.meanings.some((m) => m.definitions.some((d) => !parseRedirect(d.definition)));
}

function findFirstRedirect(entry) {
  const self = String(entry.word ?? '').trim().toLowerCase();
  for (const m of entry.meanings) {
    for (const d of m.definitions) {
      const r = parseRedirect(d.definition);
      if (r && r.target.toLowerCase() !== self) return r;
    }
  }
  return null;
}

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

function pickExample(examples) {
  for (const raw of examples || []) {
    if (typeof raw !== 'string') continue;
    const ex = raw.replace(/\s+/g, ' ').trim();
    if (ex && ex.length <= MAX_EXAMPLE_CHARS) return ex;
  }
  return '';
}

function formatMeaning(m, maxDefs) {
  const realDefs = m.definitions.filter((d) => !parseRedirect(d.definition));
  const pool = realDefs.length ? realDefs : m.definitions;

  const seen = new Set();
  const chosen = [];
  for (const d of pool) {
    const brief = briefDefinition(d.definition, MAX_DEFINITION_CHARS);
    const key = brief.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!brief || seen.has(key)) continue;
    seen.add(key);
    chosen.push({ definition: brief, example: pickExample(d.examples) });
    if (chosen.length >= maxDefs) break;
  }
  if (!chosen.length) return null;

  const lines = [];
  if (m.partOfSpeech) lines.push(`<b>${escapeHtml(m.partOfSpeech)}</b>`);
  chosen.forEach((item, i) => {
    const prefix = chosen.length > 1 ? `${i + 1}. ` : '';
    lines.push(`${prefix}${escapeHtml(item.definition)}`);
    if (item.example) lines.push(`\u25B8 <i>"${escapeHtml(item.example)}"</i>`);
  });

  return { text: lines.join('\n'), definition: chosen[0].definition };
}

// Clean HTML card (English only; lookup.js appends Hindi at the bottom).
function formatEntry(entry, redirectNote = null) {
  const word = String(entry.word ?? '').trim();
  const allMerged = mergeByPartOfSpeech(entry.meanings);
  const realOnly = allMerged.filter((m) => m.definitions.some((d) => !parseRedirect(d.definition)));
  const displayMeanings = (realOnly.length ? realOnly : allMerged).slice(0, MAX_MEANINGS);

  const blocks = displayMeanings
    .map((m, i) => formatMeaning(m, i === 0 ? MAX_DEFS_PRIMARY : 1))
    .filter(Boolean);
  const synonyms = uniqCi(allMerged.flatMap((m) => m.synonyms), word).slice(0, MAX_SYNONYMS);
  const antonyms = uniqCi(allMerged.flatMap((m) => m.antonyms), word).slice(0, MAX_ANTONYMS);

  const headLines = [`<b>${escapeHtml(word)}</b>`];
  if (redirectNote) {
    headLines.push(`<i>(from ${escapeHtml(redirectNote.from)} \u2014 ${escapeHtml(redirectNote.label)})</i>`);
  }

  const sections = [headLines.join('\n'), ...blocks.map((b) => b.text)];
  const extras = [];
  if (synonyms.length) extras.push(`<b>Synonyms:</b> ${synonyms.map(escapeHtml).join(', ')}`);
  if (antonyms.length) extras.push(`<b>Antonyms:</b> ${antonyms.map(escapeHtml).join(', ')}`);
  if (extras.length) sections.push(extras.join('\n'));

  const hindiList = uniqCi(entry.hindi || [], word).slice(0, MAX_HINDI_TERMS);
  return {
    text: sections.join('\n\n'),
    word,
    definition: blocks[0]?.definition ?? null,
    synonyms,
    antonyms,
    hindi: hindiList.length ? hindiList.join(', ') : null,
  };
}

// --- Orchestration ----------------------------------------------------------
// Try the queried term; for multi-word misses (e.g. "self aware"), try hyphenated once.
async function lookupRaw(word) {
  let result = await hedgedLookup(word);
  if (!result.entry && result.definitive && word.includes(' ')) {
    const hyphenated = word.replace(/\s+/g, '-');
    const retry = await hedgedLookup(hyphenated);
    if (retry.entry) result = retry;
  }
  return result;
}

// Network lookup. Throws DictionaryServiceUnavailable if no provider answered.
// Automatically follows stub cross-references (e.g. bonafide -> bona fide) up to 1 hop.
export async function getWordInfo(word) {
  const t0 = Date.now();
  const { entry, definitive, lastError } = await lookupRaw(word);
  console.log(`lookup "${word}": ${Date.now() - t0}ms, ` +
    `${entry ? 'found' : definitive ? 'not found' : 'providers down'}`);

  if (entry) {
    if (!hasRealDefinition(entry)) {
      const redirect = findFirstRedirect(entry);
      if (redirect) {
        try {
          const hopped = await lookupRaw(redirect.target);
          if (hopped.entry && hasRealDefinition(hopped.entry)) {
            console.log(`followed "${entry.word}" -> "${hopped.entry.word}"`);
            return formatEntry(hopped.entry, { from: entry.word, label: redirect.label });
          }
        } catch (e) {
          console.warn(`Redirect lookup failed for "${redirect.target}": ${e}`);
        }
      }
    }
    return formatEntry(entry);
  }

  if (definitive) {
    return {
      text: `Sorry, I couldn't find a definition for <b>${escapeHtml(word)}</b>.`,
      word: null, definition: null, synonyms: [], antonyms: [], hindi: null,
    };
  }
  throw new DictionaryServiceUnavailable(`All dictionary providers unavailable: ${lastError}`);
}
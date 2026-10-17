import { getWordInfo, fetchHindiWithTimeout, composeText } from './dictionary.js';
import { readCache, writeCache, writeHindi, HINDI_RETRY_S } from './cache.js';

// Cache-first lookup. `onMiss` fires right before network calls start
// (used to show the typing indicator only when the user will actually wait).
export async function lookupWord(word, { onMiss } = {}) {
  const key = word.toLowerCase();

  let cached = null;
  try {
    cached = await readCache(key);
  } catch (e) {
    console.warn('Cache read failed; falling back to network', e);
  }

  if (cached) {
    let hindi = cached.hindi;
    const stale = Math.floor(Date.now() / 1000) - cached.hindiTriedAt > HINDI_RETRY_S;
    if (!hindi && stale) {
      hindi = await fetchHindiWithTimeout(word);
      try { await writeHindi(key, hindi); } catch (e) { console.warn('Cache hindi update failed', e); }
    }
    return {
      text: composeText(cached.body, hindi),
      word: cached.word,
      definition: cached.definition,
      synonyms: cached.synonyms,
      antonyms: cached.antonyms,
      cached: true,
    };
  }

  if (onMiss) onMiss();
  const info = await getWordInfo(word);

  if (info.word && info.definition) {
    try { await writeCache(key, info); } catch (e) { console.warn('Cache write failed', e); }
  }
  return { ...info, text: composeText(info.text, info.hindi), cached: false };
}

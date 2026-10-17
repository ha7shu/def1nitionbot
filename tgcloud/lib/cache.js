import { db } from 'sdk';
import { eq } from 'sdk/db';
import { cache } from '../schema.js';

const TTL_S = 30 * 24 * 3600; // definitions are refetched after 30 days

const nowS = () => Math.floor(Date.now() / 1000);

export async function readCache(key) {
  const row = await db.select().from(cache).where(eq(cache.key, key)).get();
  if (!row) return null;
  if (nowS() - row.cachedAt > TTL_S) return null; // expired: treat as a miss and overwrite
  return row;
}

export async function writeCache(key, info) {
  const fields = {
    word: info.word,
    body: info.text,
    definition: info.definition,
    synonyms: info.synonyms,
    antonyms: info.antonyms,
    cachedAt: nowS(),
  };
  await db.insert(cache)
    .values({ key, ...fields })
    .onConflictDoUpdate({ target: cache.key, set: fields })
    .run();
}

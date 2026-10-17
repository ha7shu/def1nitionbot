import { db } from 'sdk';
import { eq } from 'sdk/db';
import { cache } from '../schema.js';

const TTL_S = 30 * 24 * 3600;        // definitions are refetched after 30 days
export const HINDI_RETRY_S = 6 * 3600; // missing Hindi is retried after 6 hours

const nowS = () => Math.floor(Date.now() / 1000);

export async function readCache(key) {
  const row = await db.select().from(cache).where(eq(cache.key, key)).get();
  if (!row) return null;
  if (nowS() - row.cachedAt > TTL_S) return null; // expired: treat as a miss and overwrite
  return row;
}

export async function writeCache(key, info) {
  const t = nowS();
  const fields = {
    word: info.word,
    body: info.text,
    definition: info.definition,
    synonyms: info.synonyms,
    antonyms: info.antonyms,
    hindi: info.hindi ?? null,
    hindiTriedAt: t,
    cachedAt: t,
  };
  await db.insert(cache)
    .values({ key, ...fields })
    .onConflictDoUpdate({ target: cache.key, set: fields })
    .run();
}

export async function writeHindi(key, hindi) {
  await db.update(cache)
    .set({ hindi: hindi ?? null, hindiTriedAt: nowS() })
    .where(eq(cache.key, key))
    .run();
}

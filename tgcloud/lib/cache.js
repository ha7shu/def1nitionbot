import { db } from 'sdk';
import { eq, lt } from 'sdk/db';
import { cache } from '../schema.js';

const TTL_S = 30 * 24 * 3600; // definitions are refetched after 30 days
const PRUNE_INTERVAL_S = 3600; // prune expired rows at most once per hour per isolate

let lastPruneAt = 0;

const nowS = () => Math.floor(Date.now() / 1000);

export async function readCache(key) {
  const row = await db.select().from(cache).where(eq(cache.key, key)).get();
  if (!row) return null;
  if (nowS() - row.cachedAt > TTL_S) return null; // expired: treat as a miss and overwrite
  return row;
}

export async function writeCache(key, info) {
  const now = nowS();
  const fields = {
    word: info.word,
    body: info.text,
    definition: info.definition,
    synonyms: info.synonyms,
    antonyms: info.antonyms,
    hindi: info.hindi ?? null,
    hindiTriedAt: info.hindiTriedAt ?? now,
    cachedAt: now,
  };
  await db.insert(cache)
    .values({ key, ...fields })
    .onConflictDoUpdate({ target: cache.key, set: fields })
    .run();

  if (now - lastPruneAt >= PRUNE_INTERVAL_S) {
    lastPruneAt = now;
    try {
      await db.delete(cache).where(lt(cache.cachedAt, now - TTL_S)).run();
    } catch (e) {
      console.warn('Cache prune failed', e);
    }
  }
}

export async function updateCacheHindi(key, hindi, triedAt = nowS()) {
  await db.update(cache)
    .set({ hindi: hindi ?? null, hindiTriedAt: triedAt })
    .where(eq(cache.key, key))
    .run();
}

import { db } from 'sdk';
import { eq, asc, desc } from 'sdk/db';
import { history } from '../schema.js';
import { MAX_SYNONYMS, MAX_ANTONYMS } from './util.js';

export async function recordLookup(chatId, { word, definition, synonyms, antonyms }) {
  if (!word || !definition) return;
  const syn = (synonyms || []).slice(0, MAX_SYNONYMS);
  const ant = (antonyms || []).slice(0, MAX_ANTONYMS);

  // On conflict we refresh everything except first_seen and key,
  // so the PDF stays a chronological journal.
  await db.insert(history)
    .values({
      key: `${chatId}:${word.toLowerCase()}`,
      chatId, word, definition,
      synonyms: syn, antonyms: ant,
      firstSeen: Math.floor(Date.now() / 1000),
    })
    .onConflictDoUpdate({
      target: history.key,
      set: { word, definition, synonyms: syn, antonyms: ant },
    })
    .run();
}

export async function getEntries(chatId) {
  return await db.select().from(history)
    .where(eq(history.chatId, chatId))
    .orderBy(asc(history.firstSeen), asc(history.key)) // key breaks same-second ties
    .all();
}

// Newest first (by when each word was first looked up).
export async function getRecent(chatId, limit = 10) {
  return await db.select().from(history)
    .where(eq(history.chatId, chatId))
    .orderBy(desc(history.firstSeen), desc(history.key))
    .limit(limit)
    .all();
}

export async function countEntries(chatId) {
  return await db.$count(history, eq(history.chatId, chatId));
}

// Unix seconds of this chat's very first lookup, or null if there are none.
export async function getFirstSeen(chatId) {
  const row = await db.select().from(history)
    .where(eq(history.chatId, chatId))
    .orderBy(asc(history.firstSeen))
    .limit(1)
    .get();
  return row ? row.firstSeen : null;
}

// Deletes this chat's whole history; returns how many words were removed.
// (The shared lookup cache is not per-user and is left alone.)
export async function clearHistory(chatId) {
  const n = await countEntries(chatId);
  if (n) await db.delete(history).where(eq(history.chatId, chatId)).run();
  return n;
}
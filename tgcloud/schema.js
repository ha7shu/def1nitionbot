import { table, integer, text, json, index } from 'sdk/db';

// One row per (chat, word) lookup history.
// `key` is "<chatId>:<lowercased word>", so the single-column primary key gives
// upsert behaviour: looking a word up again refreshes it but keeps first_seen.
// No foreign keys on this platform, and none are needed here.
export const history = table('history', {
  key: text('key').primaryKey(),
  chatId: integer('chat_id').notNull(),
  word: text('word').notNull(),
  definition: text('definition').notNull(),
  synonyms: json('synonyms').notNull().default([]),
  antonyms: json('antonyms').notNull().default([]),
  firstSeen: integer('first_seen').notNull(), // unix seconds
}, (t) => ({
  chatIdx: index('idx_history_chat').on(t.chatId, t.firstSeen),
}));

// Cache of successful lookups, keyed by "<CACHE_VERSION>:<lowercased word>".
// Repeat lookups skip the dictionary APIs entirely.
export const cache = table('cache', {
  key: text('key').primaryKey(),
  word: text('word').notNull(),       // headword as returned by the provider
  body: text('body').notNull(),       // formatted HTML message (English only; Hindi appended on read)
  definition: text('definition').notNull(), // first definition (used for history)
  synonyms: json('synonyms').notNull().default([]),
  antonyms: json('antonyms').notNull().default([]),
  hindi: text('hindi'),               // Hindi translation (nullable)
  hindiTriedAt: integer('hindi_tried_at'), // unix s of last Hindi attempt (retry cooldown)
  cachedAt: integer('cached_at').notNull(), // unix s; entries expire after 30 days
});
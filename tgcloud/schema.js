import { table, integer, text, json, index } from 'sdk/db';

// One row per (chat, word). Replaces the Upstash Redis hash `word_history:<chat_id>`.
// `key` is "<chatId>:<lowercased word>", so a single-column primary key gives us
// the same "look it up again -> upsert, keep first_seen" behaviour as HSET.
// No foreign keys on this platform, and none are needed here.
export const history = table('history', {
  key:       text('key').primaryKey(),
  chatId:    integer('chat_id').notNull(),
  word:      text('word').notNull(),
  definition: text('definition').notNull(),
  synonyms:  json('synonyms').notNull().default([]),
  antonyms:  json('antonyms').notNull().default([]),
  firstSeen: integer('first_seen').notNull(), // unix seconds
}, (t) => ({
  chatIdx: index('idx_history_chat').on(t.chatId, t.firstSeen),
}));

// Cache of successful lookups, keyed by the lowercased word the user typed.
// Lets repeat lookups skip the dictionary + Hindi APIs entirely.
export const cache = table('cache', {
  key:          text('key').primaryKey(),
  word:         text('word').notNull(),       // headword as returned by the provider
  body:         text('body').notNull(),       // formatted Markdown message, WITHOUT the Hindi line
  definition:   text('definition').notNull(), // first definition (for history)
  synonyms:     json('synonyms').notNull().default([]),
  antonyms:     json('antonyms').notNull().default([]),
  hindi:        text('hindi'),                // null when no translation was available
  hindiTriedAt: integer('hindi_tried_at').notNull(), // unix s; Hindi is retried after a while if null
  cachedAt:     integer('cached_at').notNull(),      // unix s; entries expire after 30 days
});

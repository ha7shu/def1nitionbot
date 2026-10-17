import { lookupWord } from '../lib/lookup.js';
import { recordLookup } from '../lib/history.js';
import { normalizeInput } from '../lib/util.js';

// Fires only when someone actually SENDS an inline result (not on every
// keystroke), so history isn't polluted by half-typed words.
// Needs @BotFather -> /setinlinefeedback (set to 100%). Delete this file if
// you don't want inline lookups in /pdf, /recent and /stats.
//
// Inline mode has no chat id, so words are stored under the user's id, which
// equals the private-chat id: they show up in /pdf when talking to the bot 1:1.
export default async function (chosen) {
  const parsed = normalizeInput(chosen.query);
  if (!parsed.ok) return;

  try {
    const info = await lookupWord(parsed.word); // cache hit: it was just looked up
    if (info.word && info.definition) await recordLookup(chosen.from.id, info);
  } catch (e) {
    console.warn('Failed to record inline lookup', e); // never matters to the user
  }
}

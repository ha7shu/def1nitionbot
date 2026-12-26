# Word Wise Definition Bot

A Telegram bot that looks up English words and short phrases you send it (or
mention inline) and replies with structured definitions grouped by part of
speech, example sentences, synonyms, antonyms, and a Hindi meaning.
Send `/pdf` to export every word you've looked up as a PDF table.

Runs on [Telegram Serverless](https://core.telegram.org/bots/serverless):
no server to host, no webhook to configure, and a built-in SQLite database
for each chat's word history and lookup cache.

## Data sources

- Definitions: `freedictionaryapi.com` (`?translations=true`), with `dictionaryapi.dev` as fallback
- Hindi: Wiktionary translations from `freedictionaryapi.com`, with Google Translate `gtx` as fallback when missing

## Commands

| Command | What it does |
| ------- | ------------ |
| `/start`, `/help` | Show usage (`/start help` opens `/help`) |
| `/pdf` | Export your lookup history as a PDF table |
| `/recent` | Your 10 newest words with short definitions |
| `/stats` | How many words you've looked up, and since when |
| `/clear` | Delete your whole history (asks for confirmation first) |
| word or short phrase | Look it up (1–4 words; in groups mention `@YourBot <query>`) |
| `@YourBot <query>` (inline) | Look up a word or phrase from any chat (enable `/setinline` in @BotFather) |

History is kept per chat. In a group it is the group's shared history, and
only the person who sent `/clear` (or any group admin, if sent anonymously)
can confirm it. Inline lookups are saved under the sender's user id when
`/setinlinefeedback` is set to 100%, so they appear in private-chat `/pdf` exports.

## Project layout

```
tgcloud/                       everything the platform runs
  schema.js                    database schema (history, cache)
  handlers/
    message.js                 routes commands and word lookups
    callback_query.js          button presses: /clear confirm, "Try again"
    inline_query.js            inline mode lookups
    chosen_inline_result.js    records sent inline lookups into history
  lib/
    respond.js                 look up a word and reply (shared by messages and buttons)
    lookup.js                  cache-first lookup (versioned keys, v7, Hindi retry)
    cache.js                   lookup cache (30-day TTL, throttled expiry pruning)
    dictionary.js              hedged providers, 1-hop redirects, HTML formatting
    hindi.js                   Devanagari validation, Google Translate gtx fallback
    history.js                 per-chat history (database access)
    telegram.js                send helpers: HTML fallback, 429 retry, length clip
    pdf.js                     dependency-free PDF table writer
    util.js                    input normalisation, HTML escaping, and pure helpers
.github/workflows/ci.yml       checks and optional auto-deploy
tgcloud.jsonc                  project config
AGENTS.md, docs/               platform notes from the Serverless scaffold
```

## How lookups work

- Single words and short phrases (1–4 words, up to 60 characters) such as
  `bona fide`, `status quo`, or `"what does ephemeral mean?"` are normalised
  before any API call. Longer sentences, URLs, emails, and slash-commands are
  rejected. In groups, ordinary chatter is ignored silently.
- Stub cross-reference definitions (e.g. `bonafide` → `Alternative spelling of bona fide`)
  are followed automatically (1 hop, loop-safe), saving the real definition to
  `cache` and `history`. Multi-word misses also retry hyphenated once.
- Results are cached in the database (`v7` prefix, 30-day TTL, opportunistically
  pruned). Hindi is stored in separate `hindi` / `hindi_tried_at` columns and
  appended at the bottom of the message, so transient translation failures retry
  after 10 minutes without re-fetching English.
- Two dictionary providers are hedged: if the first takes longer than 1.0s (or
  fails / misses), the second starts in parallel and the first hit wins. A "not
  found" reply is only returned when every provider answers cleanly without error.
- Repeated parts of speech are merged, up to 3 parts of speech are shown (up to
  2 deduplicated senses for the primary POS and 1 for others), the first fitting
  example (<= 180 chars) is kept, and up to 5 synonyms/antonyms are collected
  across all merged parts of speech (deduplicated case-insensitively, excluding
  the headword).
- If a lookup fails, the error message has a "Try again" button.
- If Telegram rejects formatted HTML (in chat or inline mode), the reply is
  resent as plain text. HTTP 429s are retried once when `retry_after <= 5`.

## Develop

```bash
npm install
```

Try a handler on the platform without deploying:

```bash
npx tgcloud run handlers/message '{ chat: { id: YOUR_CHAT_ID, type: "private" }, text: "bona fide" }'
```

## Deploy

Requires Node.js 18+ and a bot from [@BotFather](https://t.me/BotFather)
with **Serverless** switched on.

```bash
npm install
npx tgcloud login      # CLI access token: BotFather -> your bot -> Serverless -> CLI Access
npx tgcloud push       # deploy the code
npx tgcloud migrate    # create/update database tables
```

Updating from `v6` adds two nullable `cache` columns (`hindi`, `hindi_tried_at`),
so run `npx tgcloud migrate` after pushing (CI applies it automatically).

### Auto-deploy from GitHub

Every push to `main` is deployed by GitHub Actions. One-time
setup: add a repository secret named `TGCLOUD_TOKEN` (CLI access token from
@BotFather -> your bot -> Serverless -> CLI Access) under Settings -> Secrets
and variables -> Actions. The repo is the source of truth: the deploy overwrites
whatever is in the cloud, and schema changes are applied automatically
(`migrate --yes`; drops only happen for things marked `.deprecated()`). For
column type changes, run `npx tgcloud migrate` yourself.

In @BotFather, configure:
- Command menu: `start`, `help`, `pdf`, `recent`, `stats`, `clear`
- Inline mode: `/setinline` (and `/setinlinefeedback` at 100% if you want sent
  inline lookups recorded in `/pdf`)

## Known limits

- The PDF uses built-in Helvetica, so non-Latin characters show as `?` (Hindi is
  kept out of `/pdf`).
- No durable per-user rate limiting; the cache absorbs repeat lookups.

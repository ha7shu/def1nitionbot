# Word Wise Definition Bot

A Telegram bot that looks up any English word you send it (or mention inline)
and replies with compact definitions grouped by part of speech, phonetics,
example sentences, synonyms and antonyms. Send `/pdf` to export every word
you've looked up as a PDF table.

Runs on [Telegram Serverless](https://core.telegram.org/bots/serverless):
no server to host, no webhook to configure, and a built-in SQLite database
for each chat's word history and lookup cache.

## Data sources

- Definitions: freedictionaryapi.com, with dictionaryapi.dev as fallback

## Commands

| Command | What it does |
| ------- | ------------ |
| `/start`, `/help` | Show usage (`/start help` opens `/help`) |
| `/pdf` | Export your lookup history as a PDF table |
| `/recent` | Your 10 newest words with short definitions |
| `/stats` | How many words you've looked up, and since when |
| `/clear` | Delete your whole history (asks for confirmation first) |
| any single word | Look it up (private chats; in groups mention `@YourBot <word>`) |
| `@YourBot <word>` (inline) | Look up a word from any chat (enable `/setinline` in @BotFather) |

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
    lookup.js                  cache-first lookup (versioned keys, v6)
    cache.js                   lookup cache (30-day TTL, throttled expiry pruning)
    dictionary.js              hedged providers, retries, HTML formatting
    history.js                 per-chat history (database access)
    telegram.js                send helpers: HTML fallback, 429 retry, length clip
    pdf.js                     dependency-free PDF table writer
    util.js                    input normalisation, HTML escaping, and pure helpers
.github/workflows/ci.yml       checks and optional auto-deploy
tgcloud.jsonc                  project config
AGENTS.md, docs/               platform notes from the Serverless scaffold
```

## How lookups work

- Input like `"define ephemeral"?` is normalised to `ephemeral`; sentences,
  URLs, emails, slash-commands, and anything over 45 characters are rejected
  before any API call. In groups, ordinary chatter is ignored silently.
- Results are cached in the database (`v6` prefix, 30-day TTL, opportunistically
  pruned), so repeat lookups are instant and don't count against upstream rate
  limits.
- Two dictionary providers are hedged: if the first takes longer than 1.0s (or
  fails / misses), the second starts in parallel and the first hit wins. A "not
  found" reply is only returned when every provider answers cleanly without error.
- Repeated parts of speech are merged, synonyms/antonyms are collected across all
  merged parts of speech (deduplicated case-insensitively, excluding the
  headword), and up to 2 short definitions are rendered in Telegram HTML.
- If a lookup fails, the error message has a "Try again" button.
- If Telegram rejects formatted HTML (in chat or inline mode), the reply is
  resent as plain text. HTTP 429s are retried once when `retry_after <= 5`.

## Develop

```bash
npm install
```

Try a handler on the platform without deploying:

```bash
npx tgcloud run handlers/message '{ chat: { id: YOUR_CHAT_ID, type: "private" }, text: "ephemeral" }'
```

## Deploy

Requires Node.js 18+ and a bot from [@BotFather](https://t.me/BotFather)
with **Serverless** switched on.

```bash
npm install
npx tgcloud login      # CLI access token: BotFather -> your bot -> Serverless -> CLI Access
npx tgcloud push       # deploy the code
npx tgcloud migrate    # create the database tables (first deploy only)
```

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

- The PDF uses built-in Helvetica, so non-Latin characters show as `?`.
- No durable per-user rate limiting; the cache absorbs repeat lookups.

# Word Wise Definition Bot

A Telegram bot that looks up any English word you send it and replies with
definitions grouped by part of speech, phonetics, example sentences,
synonyms and antonyms, plus a Hindi translation. Send `/pdf` to get every
word you've looked up as a PDF table.

Runs on [Telegram Serverless](https://core.telegram.org/bots/serverless):
no server to host, no webhook to configure, and a built-in SQLite database
for each chat's word history.

## Data sources

- Definitions: freedictionaryapi.com, with dictionaryapi.dev as fallback
- Hindi: MyMemory, with Lingva as fallback

## Commands

| Command | What it does |
| ------- | ------------ |
| `/start`, `/help` | Show usage |
| `/define <word>` | Look up a word (handy in groups) |
| `/pdf` | Export your lookup history as a PDF table |
| `/recent` | Your 10 newest words with short definitions |
| `/stats` | How many words you've looked up, and since when |
| `/clear` | Delete your whole history (asks for confirmation first) |
| any single word | Look it up (private chats; in groups reply to the bot or mention it) |

History is kept per chat. In a group it is the group's shared history, and
only the person who sent `/clear` can confirm it.

## Project layout

```
tgcloud/                       everything the platform runs
  schema.js                    database schema (history, cache)
  handlers/
    message.js                 routes commands and word lookups
    callback_query.js          button presses: /clear confirm, "Try again"
  lib/
    respond.js                 look up a word and reply (shared by messages and buttons)
    lookup.js                  cache-first lookup
    cache.js                   lookup cache (30-day TTL) in the database
    dictionary.js              hedged providers, retries, Hindi translation, formatting
    history.js                 per-chat history (database access)
    telegram.js                send helpers: Markdown fallback, 429 retry, length clip
    pdf.js                     dependency-free PDF table writer
    util.js                    input normalisation and small helpers
test/                          local tests (mock sdk, in-memory db)
.github/workflows/ci.yml       tests, then optional auto-deploy
tgcloud.jsonc                  project config
AGENTS.md, docs/               platform notes from the Serverless scaffold
```

## How lookups work

- Input like `define ephemeral?` is normalised to `ephemeral`; sentences and
  anything over 45 characters are rejected before any API call. In groups,
  ordinary chatter is ignored silently.
- Results are cached in the database, so repeat lookups are instant and don't
  count against the upstream APIs' rate limits.
- Two dictionary providers are hedged: if the first takes longer than 1.5s,
  the second starts in parallel and the first answer wins.
- Repeated parts of speech are merged, and the reply is capped well below
  Telegram's 4096-character limit.
- The Hindi translation never delays a reply by more than 3s. If it is missing
  it is retried after 6 hours.
- If a lookup fails, the error message has a "Try again" button.
- If Telegram rejects the Markdown, the reply is resent as plain text. HTTP 429s
  are retried once.

## Develop and test

```bash
npm install
npm test          # needs Node 20.6+; no network, no bot token
```

The tests run the real handlers against a mock `sdk` (in-memory database, fake
Telegram API, fake HTTP). `test/platform.test.js` also enforces the Serverless
module rules (relative imports end in `.js`, no foreign keys, no npm imports,
every db call awaited).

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

This version has no schema changes, so updating an existing bot only needs
`npx tgcloud push`.

### Auto-deploy from GitHub

Every push to `main` is tested and then deployed by GitHub Actions. One-time
setup: add a repository secret named `TGCLOUD_TOKEN` (CLI access token from
@BotFather -> your bot -> Serverless -> CLI Access) under Settings -> Secrets
and variables -> Actions. The repo is the source of truth: the deploy overwrites
whatever is in the cloud, and schema changes are applied automatically
(`migrate --yes`; drops only happen for things marked `.deprecated()`). For
column type changes, run `npx tgcloud migrate` yourself.

Set the "/" command menu (`start`, `help`, `define`, `pdf`, `recent`, `stats`,
`clear`) once in @BotFather.

## Known limits

- The PDF uses built-in Helvetica, so non-Latin characters show as `?`.
  Hindi translations are therefore shown in chat but not in the PDF.
- No rate limiting per user; the cache absorbs repeat lookups.

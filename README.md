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
| `/pdf` | Export your lookup history as a PDF table |
| `/recent` | Your 10 newest words with short definitions |
| `/stats` | How many words you've looked up, and since when |
| `/clear` | Delete your whole history (asks for confirmation first) |
| any single word | Look it up |

## Project layout

```
tgcloud/
  handlers/message.js   routes commands and word lookups
  handlers/callback_query.js   button presses: /clear confirm, "Try again"
  lib/respond.js        look up a word and reply (shared by messages and buttons)
  lib/lookup.js         cache-first lookup
  lib/cache.js          lookup cache (30-day TTL) in the database
  lib/dictionary.js     hedged providers, retries, Hindi translation, formatting
  lib/history.js        per-chat history (database access)
  lib/telegram.js       send helpers: Markdown fallback, 429 retry
  lib/pdf.js            dependency-free PDF table writer
  lib/util.js           input normalisation and small helpers
  schema.js             database schema (history, cache)
.github/workflows/ci.yml   syntax checks, optional auto-deploy
```

## How lookups work

- Input like `define ephemeral?` is normalised to `ephemeral`; sentences and
  anything over 45 characters are rejected before any API call.
- Results are cached in the database, so repeat lookups are instant and don't
  count against the upstream APIs' rate limits.
- Two dictionary providers are hedged: if the first takes longer than 1.5s,
  the second starts in parallel and the first answer wins.
- The Hindi translation never delays a reply by more than 3s.
- If a lookup fails, the error message has a "Try again" button.
- If Telegram rejects the Markdown, the reply is resent as plain text. HTTP 429s
  are retried once.

`AGENTS.md` and `docs/tgcloud-sdk.md` come from the Telegram Serverless
scaffold. They document the platform rules for developers and AI coding tools.

## Deploy

Requires Node.js 18+ and a bot from [@BotFather](https://t.me/BotFather)
with **Serverless** switched on.

```bash
npm install
npx tgcloud login      # CLI access token: BotFather -> your bot -> Serverless -> CLI Access
npx tgcloud push       # deploy the code
npx tgcloud migrate    # create the database table
```

Try a handler without deploying:

```bash
npx tgcloud run handlers/message '{ chat: { id: YOUR_CHAT_ID }, text: "ephemeral" }'
```

### Auto-deploy from GitHub

Every push to `main` is checked and then deployed by GitHub Actions. One-time
setup: add a repository secret named `TGCLOUD_TOKEN` (CLI access token from
@BotFather -> your bot -> Serverless -> CLI Access) under Settings -> Secrets
and variables -> Actions. The repo is the source of truth: the deploy overwrites
whatever is in the cloud, and schema changes are applied automatically
(`migrate --yes`; drops only happen for things marked `.deprecated()`). For
column type changes, run `npx tgcloud migrate` yourself.

Set the "/" command menu (`start`, `help`, `pdf`, `recent`, `stats`, `clear`) once in @BotFather.

// Static conformance with the Telegram Serverless rules (see AGENTS.md):
// every module loads, relative imports end in .js and stay inside tgcloud/,
// only `sdk` is imported by bare name, no foreign keys, handlers export a function.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tgcloud');

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = walk(ROOT);
const rel = (f) => relative(ROOT, f).split(sep).join('/');

test('only schema.js, lib/, handlers/ and endpoints/ contain code', () => {
  for (const f of files) {
    const r = rel(f);
    assert.ok(r.endsWith('.js'), `${r}: only .js files belong in tgcloud/`);
    assert.ok(r === 'schema.js' || /^(lib|handlers|endpoints)\//.test(r), `${r} would not be deployed`);
  }
});

test('handlers/ is flat and named after Telegram update types', () => {
  const allowed = new Set(['message', 'callback_query', 'inline_query', 'edited_message', 'channel_post', 'my_chat_member', 'chat_member']);
  for (const f of files.filter((f) => rel(f).startsWith('handlers/'))) {
    const r = rel(f);
    assert.equal(r.split('/').length, 2, `${r} must be one level deep`);
    assert.ok(allowed.has(r.slice(9, -3)), `${r} is not an update type`);
  }
});

test('imports follow the platform module rules', () => {
  const importRe = /(?:^|\n)\s*(?:import|export)\b[^'"\n]*?from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(importRe)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('.')) {
        assert.ok(spec.endsWith('.js'), `${rel(f)}: "${spec}" needs a .js extension`);
        const target = resolve(dirname(f), spec);
        assert.ok(target.startsWith(ROOT + sep), `${rel(f)}: "${spec}" escapes tgcloud/`);
        assert.ok(existsSync(target), `${rel(f)}: "${spec}" does not exist`);
      } else {
        assert.ok(spec === 'sdk' || spec.startsWith('sdk/'), `${rel(f)}: bare import "${spec}" is not available at runtime`);
      }
    }
  }
});

test('no foreign keys and no browser/node-only APIs', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\.references\s*\(|foreignKey\s*\(/, `${rel(f)} uses foreign keys`);
    assert.doesNotMatch(src, /\brequire\s*\(|\bprocess\.env\b|from\s+['"]node:/, `${rel(f)} uses node-only APIs`);
  }
});

test('every database call is awaited', () => {
  for (const f of files.filter((f) => rel(f).startsWith('lib/'))) {
    const src = readFileSync(f, 'utf8');
    for (const line of src.split('\n')) {
      if (/\bdb\.(select|insert|update|delete|\$count|run|all|get)\b/.test(line) && !/^\s*\/\//.test(line)) {
        assert.match(line, /await|return/, `${rel(f)}: un-awaited db call: ${line.trim()}`);
      }
    }
  }
});

test('all modules load; handlers export a default function; schema exports tables', async () => {
  for (const f of files) {
    const mod = await import(pathToFileURL(f).href);
    if (rel(f).startsWith('handlers/')) assert.equal(typeof mod.default, 'function', rel(f));
  }
  const schema = await import(pathToFileURL(join(ROOT, 'schema.js')).href);
  assert.deepEqual(Object.keys(schema).sort(), ['cache', 'history']);
});

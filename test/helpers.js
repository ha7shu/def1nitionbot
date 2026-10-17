import { net, tg } from './mocks/sdk.js';
import { resetDb } from './mocks/db.js';

export const freeEntry = (word = 'ephemeral') => ({
  word,
  entries: [
    { partOfSpeech: 'adjective',
      pronunciations: [{ type: 'ipa', text: '/ɪˈfɛm.ə.ɹəl/' }],
      senses: [
        { definition: 'Lasting for a short time.', examples: ['Fame is ephemeral.'],
          synonyms: ['fleeting', 'transient'], antonyms: ['permanent'] },
        { definition: 'Living only a day.' },
        { definition: 'A third sense that should be cut off.' },
      ], synonyms: [], antonyms: [] },
    { partOfSpeech: 'noun', senses: [{ definition: 'Something short-lived.' }] },
    // Same part of speech again (second etymology): must be merged into one block.
    { partOfSpeech: 'adjective', senses: [{ definition: 'Of a second etymology.' }] },
  ],
});

export const devEntry = (word = 'ephemeral') => ([{
  word, phonetic: '/ɪˈfɛm(ə)ɹəl/',
  meanings: [{ partOfSpeech: 'adjective', definitions: [{ definition: 'Short-lived.' }], synonyms: ['brief'], antonyms: [] }],
}]);

const ok = (body) => ({ status: 200, body });
const missing = { status: 404, body: {} };
const down = { status: 503, body: {} };

// Route outbound HTTP by host. Each route may be an object/array (200), a status object or a function.
export function routeNet({ free, dev, mymemory, lingva } = {}) {
  const pick = (r, url, dflt) => {
    if (r === undefined) return dflt;
    return typeof r === 'function' ? r(url) : r;
  };
  net.handler = async (url) => {
    if (url.includes('freedictionaryapi.com')) return pick(free, url, missing);
    if (url.includes('dictionaryapi.dev')) return pick(dev, url, missing);
    if (url.includes('mymemory')) return pick(mymemory, url, ok({ responseStatus: 200, responseData: { translatedText: 'क्षणभंगुर' } }));
    if (url.includes('lingva')) return pick(lingva, url, missing);
    throw new Error(`unexpected URL ${url}`);
  };
}
export { ok, missing, down };

export function fresh() {
  net.reset();
  tg.reset();
  resetDb();
}

export const priv = (text, id = 100) => ({
  chat: { id, type: 'private' }, from: { id }, text,
});
export const group = (text, from = 7, id = -1001) => ({
  chat: { id, type: 'supergroup' }, from: { id: from }, text,
});

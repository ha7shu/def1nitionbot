// Mock of the platform SDK. Tests steer it through `tg` (Telegram) and `net` (HTTP).
export { db } from './db.js';

export class BotApiError extends Error {
  constructor(method, code, description, parameters = {}) {
    super(description);
    Object.assign(this, { method, code, description, parameters });
  }
}

export class InputFile {
  constructor(bytes, filename, opts = {}) { Object.assign(this, { bytes, filename, ...opts }); }
}

export const tg = {
  calls: [],
  username: 'WordWiseBot',
  failNext: [], // queue of (method, params) => BotApiError | undefined
  reset() { this.calls = []; this.failNext = []; },
  sent: () => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => c.params),
};

export const api = new Proxy({}, {
  get: (_, method) => async (params = {}) => {
    tg.calls.push({ method, params });
    if (method === 'getMe') return { id: 1, username: tg.username, is_bot: true };
    // Queue entries are predicates; the first one that returns an error is consumed and thrown.
    for (let i = 0; i < tg.failNext.length; i++) {
      const err = tg.failNext[i](method, params);
      if (err) { tg.failNext.splice(i, 1); throw err; }
    }
    return { message_id: tg.calls.length, chat: { id: params.chat_id } };
  },
});

export const net = {
  calls: [],
  handler: async () => ({ status: 404, body: {} }),
  reset() { this.calls = []; this.handler = async () => ({ status: 404, body: {} }); },
};

export async function fetch(url) {
  net.calls.push(String(url));
  const { status, body } = await net.handler(String(url));
  return {
    status, ok: status >= 200 && status < 300, statusText: String(status),
    json: async () => structuredClone(body),
    text: async () => JSON.stringify(body),
  };
}

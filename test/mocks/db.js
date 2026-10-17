// Tiny in-memory stand-in for `sdk/db`: just enough of the query builder for this bot.
// Rows are stored by JS property name (no column-name mapping, no type conversion).

const chain = () => new Proxy(function () {}, {
  get: (_, p) => (p === 'then' ? undefined : chain),
  apply: () => chain(),
});

export const integer = chain, text = chain, json = chain, real = chain, boolean = chain, blob = chain;
export const index = chain, uniqueIndex = chain, sql = chain;

export function table(name, cols, extras) {
  const t = { __table: name };
  for (const k of Object.keys(cols)) t[k] = { __col: k };
  if (extras) extras(t); // make sure the extras callback runs like on the platform
  return t;
}

export const eq = (col, val) => (row) => row[col.__col] === val;
export const asc = (col) => ({ col: col.__col, dir: 1 });
export const desc = (col) => ({ col: col.__col, dir: -1 });

const store = new Map();
const rowsOf = (t) => {
  if (!store.has(t.__table)) store.set(t.__table, []);
  return store.get(t.__table);
};
export const resetDb = () => store.clear();
export const dump = (t) => structuredClone(rowsOf(t));

function selectBuilder(t) {
  let pred = () => true, orders = [], max = Infinity;
  const run = () => {
    let rows = rowsOf(t).filter(pred);
    rows = [...rows].sort((a, b) => {
      for (const { col, dir } of orders) {
        if (a[col] < b[col]) return -dir;
        if (a[col] > b[col]) return dir;
      }
      return 0;
    });
    return structuredClone(rows.slice(0, max));
  };
  const q = {
    where: (p) => { pred = p; return q; },
    orderBy: (...o) => { orders = o; return q; },
    limit: (n) => { max = n; return q; },
    all: async () => run(),
    get: async () => run()[0] ?? null,
    then: (res, rej) => q.all().then(res, rej),
  };
  return q;
}

export const db = {
  select: () => ({ from: (t) => selectBuilder(t) }),
  $count: async (t, p = () => true) => rowsOf(t).filter(p).length,
  insert: (t) => ({
    values(v) {
      let conflict = null;
      const b = {
        onConflictDoUpdate: (c) => { conflict = c; return b; },
        async run() {
          const rows = rowsOf(t);
          if (conflict) {
            const k = conflict.target.__col;
            const existing = rows.find((r) => r[k] === v[k]);
            if (existing) { Object.assign(existing, structuredClone(conflict.set)); return { rowsAffected: 1 }; }
          }
          rows.push(structuredClone(v));
          return { rowsAffected: 1 };
        },
      };
      return b;
    },
  }),
  update: (t) => ({
    set: (s) => ({
      where: (p) => ({
        async run() {
          const hit = rowsOf(t).filter(p);
          hit.forEach((r) => Object.assign(r, s));
          return { rowsAffected: hit.length };
        },
      }),
    }),
  }),
  delete: (t) => ({
    where: (p) => ({
      async run() {
        const rows = rowsOf(t);
        const keep = rows.filter((r) => !p(r));
        const n = rows.length - keep.length;
        store.set(t.__table, keep);
        return { rowsAffected: n };
      },
    }),
  }),
};

export default db;

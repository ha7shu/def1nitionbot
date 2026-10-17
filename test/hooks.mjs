const MAP = {
  sdk: new URL('./mocks/sdk.js', import.meta.url).href,
  'sdk/db': new URL('./mocks/db.js', import.meta.url).href,
};

export async function resolve(specifier, context, nextResolve) {
  if (MAP[specifier]) return { url: MAP[specifier], shortCircuit: true };
  return nextResolve(specifier, context);
}

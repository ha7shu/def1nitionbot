// Node >= 20.6: redirect `sdk` / `sdk/db` imports to local mocks so the
// tgcloud modules can run under plain Node (the real SDK only exists on the platform).
import { register } from 'node:module';
register('./hooks.mjs', import.meta.url);

import { Client } from './client.js';
import { checks } from './suite.js';

/**
 * Runs the suite. Returns one `{ name, status, reason? }` per check, with the
 * status `passed`, `failed` or `skipped`.
 */
export async function run({ url, token, slow = false, only, onResult = () => {} }) {
  const client = new Client(url, token);
  const { store, capabilities } = await client.info();
  const results = [];
  for (const check of checks) {
    if (only && !check.name.includes(only)) continue;
    const missing = check.needs.filter((capability) => !capabilities[capability]);
    let result;
    if (missing.length > 0) result = { status: 'skipped', reason: `the server does not support ${missing.join(', ')}` };
    else if (check.slow && !slow) result = { status: 'skipped', reason: 'slow, use --slow' };
    else if (check.token && !token) result = { status: 'skipped', reason: 'no token given' };
    else {
      try {
        await check.run({ client, capabilities });
        result = { status: 'passed' };
      } catch (error) {
        result = { status: 'failed', reason: error.cause ? `${error.message}: ${error.cause.message}` : error.message };
      }
    }
    results.push({ name: check.name, ...result });
    onResult(results.at(-1));
  }
  return { store, results };
}

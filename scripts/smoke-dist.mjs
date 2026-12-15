// Smoke check of the BUILT package (dist/), with plain Node and no dev tooling.
//
// The unit suite runs under vitest, which needs Node >= 20; the package itself promises
// Node >= 18 (`engines`). CI runs this on every Node in the matrix, Node 18 included, so the
// artifact users install is exercised on the oldest Node we support: both entry points
// load, a request goes out with the right headers, an error maps to its typed class, and a
// webhook signature verifies.
//
// Run after `npm run build`:  npm run smoke
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const require = createRequire(import.meta.url);

const builds = {
  esm: await import('../dist/index.js'),
  cjs: require('../dist/index.cjs'),
};

for (const [format, sdk] of Object.entries(builds)) {
  assert.equal(sdk.SDK_VERSION, version, `${format}: SDK_VERSION matches package.json`);

  // A request through the real fetch wrapper (default timeout on), answered by a stub.
  const calls = [];
  const fetchStub = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(
      JSON.stringify({ error: { code: 'card_declined', displayMessage: 'Recusado', reversible: false } }),
      { status: 402, headers: { 'content-type': 'application/json' } },
    );
  };
  const sw = new sdk.Selectwin('sk_test_smoke', { fetch: fetchStub, maxRetries: 0 });
  const err = await sw.transactions.retrieve('tra_smoke').catch((e) => e);

  assert.equal(calls.length, 1, `${format}: one request`);
  assert.match(calls[0].url, /\/v1\/transactions\/tra_smoke$/, `${format}: request URL`);
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get('selectkey'), 'sk_test_smoke', `${format}: selectkey header`);
  assert.equal(headers.get('user-agent'), `selectwin-node/${version}`, `${format}: User-Agent`);
  assert.ok(err instanceof sdk.CardError, `${format}: a 402 maps to CardError`);
  assert.equal(err.displayMessage, 'Recusado', `${format}: displayMessage`);

  // Webhook signature verification.
  const secret = 'whsec_smoke';
  const payload = JSON.stringify({ id: 'wbh_smoke', type: 'transaction.approved', payload: { object: {} } });
  const signature = 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
  assert.equal(sdk.constructEvent(payload, signature, secret).id, 'wbh_smoke', `${format}: valid signature`);
  assert.throws(
    () => sdk.constructEvent(payload + ' ', signature, secret),
    sdk.SignatureVerificationError,
    `${format}: tampered body is rejected`,
  );
}

console.log(`dist smoke OK on Node ${process.versions.node} (esm + cjs, @selectwin/sdk ${version})`);

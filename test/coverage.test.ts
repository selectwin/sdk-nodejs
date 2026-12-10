/**
 * The SDK covers the WHOLE public API, as the key's own account and as a sub-account.
 *
 *  - every generated API is a namespace on the client (a new tag in the spec can never be left unreachable);
 *  - every generated operation has an alias in its namespace;
 *  - the bound sub-account (`withAccount`) goes exactly to the operations whose spec declares `X-Selectwin-Account`,
 *    and to no other (the server switches the tenant on ANY route that carries the header).
 */
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { describe, it, expect, vi } from 'vitest';
import * as apis from '../src/generated/apis';
import { Selectwin } from '../src';
import { NAMESPACE_MANIFEST, type ManifestOp } from '../src/namespaces.manifest';

const ACCOUNT = 'bus_test1';
type AnyFn = (...args: unknown[]) => unknown;
type Bag = Record<string, unknown>;

function offlineClient(account?: string): Selectwin {
  const fetchImpl = async () => {
    throw new Error('no network in this test');
  };
  return new Selectwin('sk_test_abc', { fetch: fetchImpl as never, maxRetries: 0, timeoutMs: 0, account });
}

/** The generated API classes (`TransactionsApi`, …). */
const apiClasses = Object.entries(apis).filter(
  ([name, value]) => name.endsWith('Api') && typeof value === 'function',
) as [string, { prototype: object }][];

/** The public operations of a generated API class — every method but the `…Raw` twin of each. */
function operationsOf(cls: { prototype: object }): string[] {
  const proto = cls.prototype as Bag;
  return Object.getOwnPropertyNames(proto).filter(
    (n) => n !== 'constructor' && typeof proto[n] === 'function' && !n.endsWith('Raw'),
  );
}

/** True when the generated `…Raw` method of `op` sets the `X-Selectwin-Account` header. */
function sendsAccountHeader(apiName: string, op: string): boolean {
  const src = readFileSync(new URL(`../src/generated/apis/${apiName}.ts`, import.meta.url), 'utf8');
  const start = src.indexOf(`async ${op}Raw(`);
  if (start === -1) throw new Error(`${apiName}.${op}Raw not found`);
  const end = src.indexOf('\n    async ', start + 1);
  return src.slice(start, end === -1 ? undefined : end).includes("'X-Selectwin-Account'");
}

/** Calls an alias with throwaway arguments for its shape (the generated method is stubbed, nothing is validated). */
async function callAlias(ns: Bag, [alias, , shape]: ManifestOp): Promise<void> {
  const fn = (ns[alias] as AnyFn).bind(ns);
  switch (shape) {
    case 'list':
    case 'passthrough':
      await (shape === 'list' ? fn() : fn({}));
      return;
    case 'id':
      await fn('x_1');
      return;
    case 'body':
      await fn({});
      return;
    case 'idBody':
      await fn('x_1', {});
      return;
  }
}

/** For every operation: the request object the namespace handed to the generated method. */
async function requestsSentBy(client: Selectwin): Promise<{ where: string; op: ManifestOp; req: Bag | undefined }[]> {
  const out: { where: string; op: ManifestOp; req: Bag | undefined }[] = [];
  for (const [prop, { ops }] of Object.entries(NAMESPACE_MANIFEST)) {
    const ns = (client as unknown as Record<string, Bag>)[prop];
    const raw = ns.raw as Record<string, AnyFn>;
    for (const op of ops) {
      const spy = vi.spyOn(raw, op[1]).mockResolvedValue({ data: [], hasMore: false });
      await callAlias(ns, op);
      expect(spy, `${prop}.${op[0]} did not call ${op[1]}`).toHaveBeenCalledTimes(1);
      const first = spy.mock.calls[0]?.[0];
      out.push({ where: `${prop}.${op[0]}`, op, req: typeof first === 'object' && first ? (first as Bag) : undefined });
      spy.mockRestore();
    }
  }
  return out;
}

describe('the client covers the whole public API', () => {
  it('every generated API is a namespace on the client', () => {
    const sw = offlineClient() as unknown as Record<string, { raw?: unknown }>;
    const props = Object.keys(NAMESPACE_MANIFEST);
    const missing = apiClasses
      .filter(([, cls]) => !props.some((p) => sw[p]?.raw instanceof (cls as unknown as new () => object)))
      .map(([name]) => name);
    expect(missing).toEqual([]);
    expect(props).toHaveLength(apiClasses.length);
    for (const [prop, { api }] of Object.entries(NAMESPACE_MANIFEST)) {
      const cls = (apis as unknown as Record<string, new () => object>)[api];
      expect(sw[prop]?.raw, `${prop} is not a ${api}`).toBeInstanceOf(cls);
    }
  });

  it('includes the marketplace, pricing, tokenization and the account fees', () => {
    const sw = offlineClient();
    expect(sw.marketplace.listSubAccounts).toBeTypeOf('function');
    expect(sw.pricing).toBeDefined();
    expect(sw.tokenization).toBeDefined();
    expect(sw.companies.retrieveFees).toBeTypeOf('function');
  });

  it('every generated operation has an alias in its namespace', () => {
    const sw = offlineClient() as unknown as Record<string, Bag>;
    const problems: string[] = [];
    for (const [name, cls] of apiClasses) {
      const entry = Object.entries(NAMESPACE_MANIFEST).find(([, m]) => m.api === name);
      if (!entry) {
        problems.push(`${name}: no namespace`);
        continue;
      }
      const [prop, { ops }] = entry;
      const aliased = new Set(ops.map((o) => o[1]));
      for (const op of operationsOf(cls)) if (!aliased.has(op)) problems.push(`${name}.${op}: no alias`);
      for (const [alias] of ops) if (typeof sw[prop][alias] !== 'function') problems.push(`${prop}.${alias}: not a method`);
    }
    expect(problems).toEqual([]);
  });

  it('the account flag of every operation matches the header its generated code sends', () => {
    const wrong: string[] = [];
    for (const { api, ops } of Object.values(NAMESPACE_MANIFEST)) {
      for (const [, op, , accepts] of ops) if (sendsAccountHeader(api, op) !== accepts) wrong.push(`${api}.${op}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('acting as a sub-account', () => {
  it('a bound client sends the account on every operation that declares it, and on no other', async () => {
    const sent = await requestsSentBy(offlineClient().withAccount(ACCOUNT));
    const wrong = sent
      .filter(({ op, req }) => (req?.xSelectwinAccount === ACCOUNT) !== op[3])
      .map(({ where, op }) => `${where} (declares the header: ${op[3]})`);
    expect(wrong).toEqual([]);
    expect(sent.filter(({ op }) => op[3]).length).toBeGreaterThan(100);
  });

  it('a client without an account never sends it', async () => {
    const sent = await requestsSentBy(offlineClient());
    expect(sent.filter(({ req }) => req?.xSelectwinAccount !== undefined).map(({ where }) => where)).toEqual([]);
  });

  it('the `account` option binds like withAccount', async () => {
    const sw = offlineClient(ACCOUNT);
    expect(sw.account).toBe(ACCOUNT);
    const spy = vi.spyOn(sw.transactions.raw, 'getTransaction').mockResolvedValue({} as never);
    await sw.transactions.retrieve('tra_1');
    expect(spy.mock.calls[0][0]).toMatchObject({ transactionId: 'tra_1', xSelectwinAccount: ACCOUNT });
  });

  it('an explicit xSelectwinAccount wins over the bound one', async () => {
    const sw = offlineClient(ACCOUNT);
    const balance = vi.spyOn(sw.finance.raw, 'getBalance').mockResolvedValue({} as never);
    await sw.finance.retrieveBalance({ xSelectwinAccount: 'bus_other' });
    expect(balance.mock.calls[0][0]).toMatchObject({ xSelectwinAccount: 'bus_other' });

    const list = vi.spyOn(sw.transactions.raw, 'listTransactions').mockResolvedValue({ data: [] } as never);
    await sw.transactions.list({ xSelectwinAccount: 'bus_other' });
    expect(list.mock.calls[0][0]).toMatchObject({ xSelectwinAccount: 'bus_other' });
  });

  it('withAccount returns a new client and leaves this one on its own account', () => {
    const sw = offlineClient();
    const store = sw.withAccount(ACCOUNT);
    expect(store).not.toBe(sw);
    expect(store.account).toBe(ACCOUNT);
    expect(sw.account).toBeUndefined();
    expect(store.withAccount('bus_other').account).toBe('bus_other');
    expect(typeof store.webhooks.constructEvent).toBe('function');
  });

  it('refuses a malformed account, without echoing it', () => {
    const sw = offlineClient();
    for (const bad of ['', 'bus_', 'acc_1', 'bus_1\n', 'bus_1\r\nX-Evil: 1', ' bus_1', 'sk_live_secret']) {
      expect(() => sw.withAccount(bad)).toThrow(TypeError);
      expect(() => offlineClient(bad)).toThrow(TypeError);
    }
    for (const pasted of ['bus_1\r\nX-Evil: 1', 'sk_live_secret']) {
      let message = '';
      try {
        sw.withAccount(pasted);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/sub-account id/);
      expect(message).not.toContain(pasted);
    }
  });

  it('the API key does not show when a (bound) client is logged', () => {
    const sw = new Selectwin('sk_test_secret123', { fetch: (async () => new Response()) as never });
    expect(inspect(sw, { depth: 8 })).not.toContain('sk_test_secret123');
    expect(inspect(sw.withAccount(ACCOUNT), { depth: 8 })).not.toContain('sk_test_secret123');
  });
});

describe('the header on the wire', () => {
  function recordingClient() {
    const headers: Headers[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      headers.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ error: { code: 'notFound' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    });
    const sw = new Selectwin('sk_test_abc', { fetch: fetchImpl as never, maxRetries: 0, timeoutMs: 0 });
    return { sw, headers };
  }

  it('goes on a declared operation of a bound client', async () => {
    const { sw, headers } = recordingClient();
    await sw.withAccount(ACCOUNT).transactions.retrieve('tra_1').catch(() => undefined);
    expect(headers[0].get('x-selectwin-account')).toBe(ACCOUNT);
  });

  it('never goes on the marketplace, even from a bound client', async () => {
    const { sw, headers } = recordingClient();
    await sw.withAccount(ACCOUNT).marketplace.retrieveSubAccount('bus_sub').catch(() => undefined);
    expect(headers).toHaveLength(1);
    expect(headers[0].has('x-selectwin-account')).toBe(false);
  });

  it('never goes from a client without an account', async () => {
    const { sw, headers } = recordingClient();
    await sw.transactions.retrieve('tra_1').catch(() => undefined);
    expect(headers[0].has('x-selectwin-account')).toBe(false);
  });
});

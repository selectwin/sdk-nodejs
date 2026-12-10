/**
 * The Selectwin client — the hand-written DX shell over the generated core.
 *
 *   import { Selectwin } from '@selectwin/sdk';
 *   const sw = new Selectwin(process.env.SELECTWIN_API_KEY!);
 *   const tx = await sw.transactions.create({ ... });   // Concise aliases
 *   await sw.transactions.raw.createTransaction({ ... }); // or the raw operationId
 *
 * One `Configuration` (custom fetch + middleware) is shared by every namespace,
 * so auth, retries, idempotency and typed-error mapping apply everywhere.
 *
 * Every generated API is a namespace here, with no hand wiring (`buildNamespaces`).
 * A marketplace platform acts as one of its sub-accounts with `withAccount('bus_…')`
 * (or the `account` option): the operations that declare `X-Selectwin-Account` send it.
 */
import { Configuration } from './generated/runtime';
import { buildNamespaces, type SelectwinNamespaces, type WebhooksNamespace } from './namespaces';
import { assertAccountId } from './account';
import { buildMiddleware, createFetchApi } from './http';
import { constructEvent } from './webhooks';

declare const __SDK_VERSION__: string | undefined;
/**
 * SDK version — injected at build from package.json (the single source of truth),
 * so the User-Agent can never drift from the published version. Falls back to
 * `0.0.0-dev` when run unbundled without the define (e.g. ad-hoc ts execution).
 */
export const SDK_VERSION: string =
  typeof __SDK_VERSION__ === 'string' ? __SDK_VERSION__ : '0.0.0-dev';
const DEFAULT_BASE_PATH = 'https://api.selectwin.io';

export interface SelectwinOptions {
  /** Override the base URL (e.g. a mock server). Default `https://api.selectwin.io`. */
  baseUrl?: string;
  /** Retries for 429/5xx/network errors. Default `2`. */
  maxRetries?: number;
  /** Per-request timeout in ms. Default `60000`. Set `0` to disable. */
  timeoutMs?: number;
  /** Custom fetch implementation (edge/workers/tests). Default: global `fetch`. */
  fetch?: typeof fetch;
  /** Override the `User-Agent`. */
  userAgent?: string;
  /**
   * Act as a marketplace sub-account (`bus_…`): every operation that declares `X-Selectwin-Account` sends it.
   * The marketplace, pricing, tokenization, simulators and utils operations always act as the key's own account.
   * Same as `new Selectwin(key).withAccount('bus_…')`.
   */
  account?: string;
}

/** The webhooks namespace also carries the `constructEvent` verification helper. */
export type WebhooksResource = WebhooksNamespace & { constructEvent: typeof constructEvent };

/** Rebuilds a client bound to another sub-account. Kept off the instance, so the API key never shows when it is logged. */
const rebinders = new WeakMap<Selectwin, (account: string) => Selectwin>();

// Every generated namespace is a property of the client (declaration merging), so a new API in the spec needs no
// hand wiring here. `webhooks` is declared on the class: it also carries `constructEvent`.
export interface Selectwin extends Omit<SelectwinNamespaces, 'webhooks'> {}

export class Selectwin {
  /** Webhook endpoints/events/dispatches management + `constructEvent`. */
  readonly webhooks: WebhooksResource;
  /** The sub-account this client acts as (`bus_…`), or `undefined` for the key's own account. */
  readonly account: string | undefined;

  constructor(apiKey: string, options: SelectwinOptions = {}) {
    if (!apiKey) throw new Error('Selectwin: an API key is required (sk_test_… or sk_live_…).');
    this.account = options.account === undefined ? undefined : assertAccountId(options.account);

    const timeoutMs = options.timeoutMs === undefined ? 60_000 : options.timeoutMs;
    const config = new Configuration({
      basePath: options.baseUrl ?? DEFAULT_BASE_PATH,
      apiKey: () => apiKey, // sent as the `selectkey` header by the generated code
      fetchApi: createFetchApi({
        maxRetries: options.maxRetries ?? 2,
        timeoutMs: timeoutMs || undefined,
        fetchImpl: options.fetch,
      }),
      middleware: [buildMiddleware(options.userAgent ?? `selectwin-node/${SDK_VERSION}`)],
    });

    const { webhooks, ...namespaces } = buildNamespaces(config, this.account);
    Object.assign(this, namespaces);
    this.webhooks = Object.assign(webhooks, { constructEvent });
    rebinders.set(this, (account) => new Selectwin(apiKey, { ...options, account }));
  }

  /**
   * A client that acts as the sub-account `account` (`bus_…`), with the same key and options. Only the operations
   * that declare `X-Selectwin-Account` send it; an explicit `xSelectwinAccount` in a request object still wins.
   * This client is left unchanged.
   *
   *   const store = sw.withAccount('bus_123');
   *   await store.finance.retrieveBalance();
   */
  withAccount(account: string): Selectwin {
    const rebind = rebinders.get(this);
    if (!rebind) throw new Error('Selectwin: withAccount on an object that is not a client.');
    return rebind(assertAccountId(account));
  }
}

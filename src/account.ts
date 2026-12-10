/**
 * Acting as a marketplace sub-account — the `X-Selectwin-Account` header.
 *
 * The server switches the tenant on ANY route that carries the header, so the SDK sends it only on the
 * operations whose spec declares it (the generated namespaces call these helpers exactly there). The
 * marketplace, pricing, tokenization, simulators and utils operations always act as the key's own account.
 */

/** A sub-account id: `bus_` + letters and digits. */
const ACCOUNT_ID = /^bus_[A-Za-z0-9]+$/;

/** Validates a sub-account id (`bus_…`). The value is left out of the error, so a pasted key never lands in a log. */
export function assertAccountId(account: string): string {
  if (typeof account !== 'string' || !ACCOUNT_ID.test(account)) {
    throw new TypeError('Selectwin: `account` must be a sub-account id (bus_…).');
  }
  return account;
}

/** The header param of a flattened call: the bound sub-account, or nothing. */
export function acting(account: string | undefined): { xSelectwinAccount?: string } {
  return account ? { xSelectwinAccount: account } : {};
}

/** The bound sub-account on a request object; an explicit `xSelectwinAccount` wins. */
export function actAs<T>(req: T, account: string | undefined): T {
  if (!account) return req;
  const r = (req ?? {}) as { xSelectwinAccount?: string };
  if (r.xSelectwinAccount) return req;
  return { ...r, xSelectwinAccount: account } as T;
}

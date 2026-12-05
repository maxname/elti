const stagingSite = "https://staging.elti.sh";
export const stagingApi = "https://api-staging.elti.sh/v1";
const paddleTransaction = /^txn_[a-z0-9]{26}$/;

export type ProPrice = "pro_monthly" | "pro_annual";

/** Checkout stays closed on elti.sh and in regular preview builds. */
export function sandboxCheckout(flag: unknown, token: unknown, origin: string): token is string {
  return flag === "true" && typeof token === "string" && /^test_[A-Za-z0-9_-]+$/.test(token) && origin === stagingSite;
}

export function transactionFromCheckout(eltiUrl: string): string | null {
  try {
    const url = new URL(eltiUrl);
    const transaction = url.searchParams.get("_ptxn");
    if (url.origin === stagingSite && !url.username && !url.password && transaction && paddleTransaction.test(transaction)) {
      return transaction;
    }
  } catch {
    // Invalid URL returned by the account API.
  }
  return null;
}

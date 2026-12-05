import assert from "node:assert/strict";
import test from "node:test";

import { sandboxCheckout, transactionFromCheckout } from "../src/lib/pricing.ts";

test("checkout requires the explicit sandbox switch, a test token and the staging origin", () => {
  const staging = "https://staging.elti.sh";
  assert.equal(sandboxCheckout("true", "test_fixture", staging), true);
  assert.equal(sandboxCheckout(undefined, "test_fixture", staging), false);
  assert.equal(sandboxCheckout("true", "live_fixture", staging), false);
  assert.equal(sandboxCheckout("true", "test_fixture", "https://elti.sh"), false);
  assert.equal(sandboxCheckout("true", "test_fixture", "https://staging.elti.sh.example.test"), false);
});

test("only a staging Checkout link can supply a transaction ID", () => {
  const id = "txn_" + "1".repeat(26);
  assert.equal(transactionFromCheckout("https://staging.elti.sh/pricing/?_ptxn=" + id), id);
  for (const link of [
    "https://other.example/?_ptxn=" + id,
    "https://someone@staging.elti.sh/?_ptxn=" + id,
    "http://staging.elti.sh/?_ptxn=" + id,
    "https://staging.elti.sh/?_ptxn=invalid",
    "/pricing/?_ptxn=" + id,
  ]) assert.equal(transactionFromCheckout(link), null, link);
});

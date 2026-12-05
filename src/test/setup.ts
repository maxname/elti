// Runs before every test file: DOM matchers (toBeInTheDocument, …) for
// `expect`, and a clean document between tests.

import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import { forgetSortOrders } from "../lib/sort";

afterEach(cleanup);

// A table sorted by a click in one test is in its own order in the next.
// (The scripts' and the site's tests run without a DOM, and without storage.)
afterEach(() => {
  if (typeof localStorage === "undefined") return;
  for (const key of Object.keys(localStorage)) if (key.startsWith("elti.sort.")) localStorage.removeItem(key);
  forgetSortOrders();
});

import type { CheckoutStatus } from "../../i18n/pricing";
import { lavaCheckoutApi, lavaCheckoutUrl, sandboxCheckout, stagingApi, transactionFromCheckout, type ProPrice } from "../../lib/pricing";

interface Paddle {
  Environment: { set(environment: "sandbox"): void };
  Initialize(options: {
    token: string;
    checkout: { settings: { displayMode: "overlay"; locale: string; allowLogout: false } };
    eventCallback: (event: { name: string }) => void;
  }): void;
  Checkout: { open(options: { transactionId: string }): void };
}

class ApiError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super("Account API request unsuccessful");
  }
}

async function post(api: string, path: string, body: unknown, headers: HeadersInit = {}): Promise<Response> {
  const response = await fetch(api + path, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: { "Content-Type": "application/json", "Accept-Language": document.documentElement.lang, ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    throw new ApiError(response.status, body?.error?.code);
  }
  return response;
}

export function mountPricing(root: HTMLElement) {
  const token = root.dataset.token;
  const lavaApi = lavaCheckoutApi(root.dataset.lava, location.origin);
  const sandboxToken = sandboxCheckout(root.dataset.flag, token, location.origin) ? token : null;
  if (!lavaApi && (root.dataset.lava === "true" || !sandboxToken)) return;
  const api = lavaApi ?? stagingApi;
  const messages = JSON.parse(root.dataset.messages ?? "{}") as Record<CheckoutStatus, string>;
  const status = root.querySelector<HTMLElement>("[data-status]")!;
  const button = root.querySelector<HTMLButtonElement>("[data-buy]")!;
  const account = root.querySelector<HTMLElement>("[data-account]")!;
  const send = root.querySelector<HTMLFormElement>("[data-send]")!;
  const verify = root.querySelector<HTMLFormElement>("[data-verify]")!;
  const resend = root.querySelector<HTMLButtonElement>("[data-resend]")!;
  const cancel = root.querySelector<HTMLButtonElement>("[data-cancel]")!;
  const input = send.elements.namedItem("email") as HTMLInputElement;
  const code = verify.elements.namedItem("code") as HTMLInputElement;
  const term = () => root.querySelector<HTMLInputElement>("input[name=term]:checked")?.value === "pro_annual" ? "pro_annual" : "pro_monthly";
  const setStatus = (name: CheckoutStatus | null) => { status.textContent = name ? messages[name] : ""; };
  const keys = new Map<ProPrice, string>();
  let challenge: string | null = null;
  let access: string | null = null;
  let requested: ProPrice | null = null;
  let paddle: Promise<Paddle> | null = null;
  let completed = false;
  let busy = false;

  function onPaddle(event: { name: string }) {
    if (event.name === "checkout.completed") {
      completed = true;
      access = null;
      requested = null;
      account.hidden = true;
      setStatus("completed");
    } else if (event.name === "checkout.closed" && !completed) {
      setStatus("closed");
      button.focus();
    } else if (event.name === "checkout.error" || event.name === "checkout.warning") {
      setStatus("failed");
    }
  }

  function loadPaddle() {
    paddle ??= new Promise<Paddle>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
      script.async = true;
      const timer = window.setTimeout(() => { script.remove(); reject(new Error("Paddle.js timed out")); }, 10_000);
      script.onerror = () => { window.clearTimeout(timer); script.remove(); reject(new Error("Paddle.js unavailable")); };
      script.onload = () => {
        window.clearTimeout(timer);
        const sdk = (window as Window & { Paddle?: Paddle }).Paddle;
        try {
          if (!sdk || !sandboxToken) throw new Error("Paddle.js unavailable");
          sdk.Environment.set("sandbox");
          sdk.Initialize({
            token: sandboxToken,
            checkout: { settings: { displayMode: "overlay", locale: root.dataset.locale ?? "en", allowLogout: false } },
            eventCallback: onPaddle,
          });
          resolve(sdk);
        } catch (error) {
          script.remove();
          reject(error);
        }
      };
      document.head.append(script);
    }).catch((error: unknown) => { paddle = null; throw error; });
    return paddle;
  }

  function showSignIn() {
    account.hidden = false;
    send.hidden = false;
    verify.hidden = true;
    input.focus();
  }

  async function checkout(price: ProPrice) {
    if (!access) {
      showSignIn();
      return;
    }
    const key = keys.get(price) ?? crypto.randomUUID();
    keys.set(price, key);
    let response: Response;
    try {
      response = await post(api, "/billing/checkout", { price }, { Authorization: "Bearer " + access, "Idempotency-Key": key });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        access = null;
        challenge = null;
        showSignIn();
        return;
      }
      if (lavaApi && error instanceof ApiError && error.code === "checkout_finished") {
        keys.delete(price);
        setStatus("finished");
        return;
      }
      throw error;
    }
    if (response.status === 202) {
      setStatus("pending");
      return;
    }
    const body = await response.json() as { url?: unknown };
    if (lavaApi) {
      const url = typeof body.url === "string" && lavaCheckoutUrl(body.url);
      if (!url) throw new Error("Checkout URL missing");
      location.assign(url);
      return;
    }
    const transactionId = typeof body.url === "string" ? transactionFromCheckout(body.url) : null;
    if (!transactionId) throw new Error("Checkout transaction missing");
    completed = false;
    const sdk = await loadPaddle();
    sdk.Checkout.open({ transactionId });
  }

  function report(error: unknown, verifying: boolean) {
    const status = error instanceof ApiError ? error.status : 0;
    setStatus(status === 429 ? "rateLimit" : status === 403 ? "unavailable" : verifying && status === 401 ? "invalidCode" : "failed");
  }

  async function run(work: () => Promise<void>, verifying = false) {
    if (busy) return;
    busy = true;
    for (const control of [button, send.querySelector("button")!, verify.querySelector("button")!, resend, cancel]) control.disabled = true;
    setStatus(null);
    try {
      await work();
    } catch (error) {
      report(error, verifying);
    } finally {
      busy = false;
      for (const control of [button, send.querySelector("button")!, verify.querySelector("button")!, resend, cancel]) control.disabled = false;
    }
  }

  const sendCode = () => run(async () => {
    const response = await post(api, "/auth/email/challenges", { email: input.value.trim(), ...(challenge && { replaces_challenge_id: challenge }) });
    const data = await response.json() as { challenge_id: string };
    challenge = data.challenge_id;
    code.value = "";
    send.hidden = true;
    verify.hidden = false;
    code.focus();
    setStatus("sent");
  });

  button.disabled = false;
  root.querySelector<HTMLElement>("[data-unavailable]")!.hidden = true;
  if (lavaApi) {
    button.setAttribute("aria-describedby", "lava-pricing-note");
    if (location.hash === "#payment-return") setStatus("paymentReturn");
  } else {
    root.querySelector<HTMLElement>("[data-sandbox]")!.hidden = false;
  }
  button.addEventListener("click", () => void run(async () => {
    requested = term();
    await checkout(requested);
  }));
  send.addEventListener("submit", (event) => { event.preventDefault(); void sendCode(); });
  resend.addEventListener("click", () => void sendCode());
  verify.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(async () => {
      if (!challenge || !requested) return;
      const response = await post(api, "/auth/email/verify", { challenge_id: challenge, code: code.value });
      const data = await response.json() as { access_token: string };
      access = data.access_token;
      challenge = null;
      account.hidden = true;
      button.focus();
      await checkout(requested);
    }, true);
  });
  cancel.addEventListener("click", () => {
    account.hidden = true;
    send.hidden = false;
    verify.hidden = true;
    requested = null;
    challenge = null;
    code.value = "";
    setStatus(null);
    button.focus();
  });

  // Paddle.js automatically resumes the default payment link on initialization.
  if (!lavaApi && transactionFromCheckout(location.href)) void run(async () => { await loadPaddle(); });
}

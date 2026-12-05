# Elti paid API

The sandbox Worker implements the account and billing portion of [ADR 0001](../docs/adr/0001-paid-services.md). It uses the [v1 contract](../docs/adr/0001-paid-services.openapi.yaml). Workspace, sync and AI endpoints are reserved for later work.

```sh
pnpm install --frozen-lockfile
pnpm --filter @elti/server typecheck
pnpm --filter @elti/server test
pnpm --filter @elti/server build
```

The build only bundles and writes an output directory. Vitest runs the routes with mocked provider HTTP requests and applies the committed migration to local Miniflare D1.

## Sandbox setup

- **Paddle owner:** Create an independent sandbox account. Register and verify the live seller for future production use. Create the Pro product at USD 5 monthly and USD 48 annually in each account. Create the Team product at USD 9 per seat monthly and keep it out of Checkout until Workspaces and seats ship. Supply the sandbox Pro `pri_...` IDs for `PADDLE_PRICE_PRO_MONTHLY` and `PADDLE_PRICE_PRO_ANNUAL` and a public `test_` Paddle.js token for the pricing site. Set the sandbox default payment link to the staging pricing page and submit the live Checkout domain for Paddle approval before going live. Create a sandbox notification destination at `https://api-staging.elti.sh/v1/webhooks/paddle` for `transaction.completed`, `transaction.canceled`, `subscription.created`, `subscription.updated`, `subscription.activated`, `subscription.paused`, `subscription.resumed`, `subscription.past_due`, `subscription.canceled`, `adjustment.created` and `adjustment.updated`. Supply the destination's signing secret. Create a sandbox API key with `customer.read`, `customer.write`, `transaction.read`, `transaction.write`, `subscription.read`, `adjustment.read` and `customer_portal_session.write`. [Paddle permissions](https://developer.paddle.com/api-reference/about/permissions/), [Paddle Sandbox](https://developer.paddle.com/sdks/sandbox/).
- **Пуфик:** Provision the sandbox D1 database and replace the development placeholder ID. Keep a separate D1 database, Worker and private R2 bucket for each environment. R2 is for the sync implementation. Configure the staging Worker domain and staging web origin, and reserve `api.elti.sh` for a future production Worker. Apply the migration when deployment is authorized. Store `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, a random 32-byte or longer `AUTH_SECRET`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET`, `APPLE_PRIVATE_KEY` and `ENTITLEMENT_PRIVATE_KEY` as Worker secrets. Use separate values in each environment. Keep `PADDLE_PRO_CHECKOUT_ENABLED=false` until the plan's features exist and an authorized sandbox test is arranged.
- **Identity and email setup:** Register Google and GitHub OAuth web clients and a Sign in with Apple Services ID. Supply `GOOGLE_CLIENT_ID`, `GITHUB_CLIENT_ID`, `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` and the corresponding secrets. Register the exact return URLs `https://api-staging.elti.sh/v1/auth/oauth/callback/google`, `https://api-staging.elti.sh/v1/auth/oauth/callback/github` and `https://api-staging.elti.sh/v1/auth/oauth/callback/apple`. Keep the Apple private key in its original PEM format.
- **Entitlement signing:** Generate a dedicated Ed25519 keypair for the sandbox. Store the unpadded base64url PKCS#8 private key as `ENTITLEMENT_PRIVATE_KEY`. Provide the raw 32-byte public key and corresponding `ENTITLEMENT_KID`, issuer and audience for the client pin. Keep private signing material out of clients and the repository. Coordinate public pin rotation with a client release before changing the signing key.

Fixture tests use no provider credentials. Once staging is provisioned, validate provider callbacks, mail delivery, an approved Paddle.js checkout, a declined payment, close and resume, a portal cancellation, a refund and offline verification with the sandbox public key.

### Sign-in mail

`MAIL_PROVIDER=resend` uses the existing HTTP provider. Verify the sender domain with Resend, set `MAIL_FROM`, and store `RESEND_API_KEY` as a Worker secret.

For staging through Stalwart, set `MAIL_PROVIDER=smtp`, `MAIL_FROM=noreply@maxname.io`, and `SMTP_HOST` to the operator's DNS-only SMTP hostname. Submission uses implicit TLS on port 465 by default. The hostname needs a publicly trusted certificate. Store `SMTP_USERNAME` and `SMTP_PASSWORD` as Worker secrets and authorize that account to send from `noreply@maxname.io`. Confirm a sign-in code can be delivered after staging deployment is authorized.

### Hosted terminal assistant

`POST /v1/ai/requests` requires a live session and an active personal AI grant. The client sends the exact approved content in `input`, a model, an output-token cap and a unique `Idempotency-Key`. A successful response streams `delta`, `done` or `error` events. D1 stores request IDs, model price version, timestamps and usage costs for 90 days. The Worker does not persist requests or responses.

The sandbox Worker ships with `AI_PROXY_ENABLED=false`. Before enabling it, apply migration `0002_ai_usage.sql`, configure `AI_ANTHROPIC_KEY` as a Worker secret, agree provider retention terms, and configure spend alerts. Enable the separate client build option `ELTI_HOSTED_AI=true` when testing a signed `ai_proxy` grant. A hosted request uses only the Anthropic Sonnet model in the versioned allowlist. Workspace access currently covers personal accounts.

Reservations include pending requests and settle once. Daily limits are $0.25 per account, $0.25 per personal scope and $5 globally in UTC. The per-minute limits are 12 per account and 120 globally. Concurrent limits are two per account or scope and 20 globally. The upstream abort deadline is 90 seconds. A request with unknown usage after a cancellation or connection failure counts toward the budget at the reserved cost. A retry is a new approved request with a new key.

# Elti paid API

The sandbox Worker implements the account and billing portion of [ADR 0001](../docs/adr/0001-paid-services.md). It uses the [v1 contract](../docs/adr/0001-paid-services.openapi.yaml). Team workspace and snapshot endpoints are available in the sandbox implementation. Temporary Team host access remains reserved.

```sh
pnpm install --frozen-lockfile
pnpm --filter @elti/server typecheck
pnpm --filter @elti/server test
pnpm --filter @elti/server build
```

The build only bundles and writes an output directory. Vitest runs the routes with mocked provider HTTP requests and applies the committed migration to local Miniflare D1.

## lava.top setup

The owner should use **Integrations → API** in the lava.top creator account:

1. Verify the [Elti Pro subscription product](https://app.lava.top/products/31fd625f-c843-4d20-b540-3eb38fa9fdf7/93774887-0eb0-49dc-8361-535ba967a894). Configure Pro monthly (`MONTHLY`) and yearly (`PERIOD_YEAR`), using one offer with two billing periods or one offer per period. Confirm the price for each in RUB for Russian checkout. Configure USD and/or EUR if the account supports those currencies and a separate environment will use them. Verify those prices and a recurring-capable payment method in the hosted checkout. Team stays disabled. There is no seat quantity in the recurring invoice API. Fixed seat bundles can be evaluated once workspace billing exists.
2. Create an outbound API key. Configure a webhook at `https://api-staging.elti.sh/v1/webhooks/lava` with API-key authentication and a separate random webhook key (up to 80 characters). Subscribe to `payment.success`, `payment.failed`, `subscription.recurring.payment.success`, `subscription.recurring.payment.failed`, `subscription.cancelled`, `refund.success` and `chargeback.initiated`. Provide both keys through the authorized secret channel.
3. Before launch, verify whether the merchant account has a test route or test offers. If not, arrange an explicitly authorized test transaction and refund. Validate catalogue visibility, the generated payment URL, first payment, repeat/abandon, renewal, cancellation in **My purchases**, and webhook delivery. [lava.top integration guide](https://developers.lava.top/en), [API schema](https://gate.lava.top/docs).

Пуфик should configure each authorized Cloudflare environment:

- Use a separate D1 database and apply `0003_payment_providers.sql` before activating the Worker build. Keep the 5-minute cron, the account/email/session configuration and environment-specific entitlement keys. Use matching `API_ORIGIN` and `WEB_ORIGIN` values: staging is `https://api-staging.elti.sh` / `https://staging.elti.sh`, production is `https://api.elti.sh` / `https://elti.sh`.
- Store the outbound `LAVA_API_KEY` and inbound `LAVA_WEBHOOK_SECRET` as Worker secrets. Set `BILLING_PROVIDER=lava`, `LAVA_PRODUCT_PRO`, `LAVA_OFFER_PRO_MONTHLY`, `LAVA_OFFER_PRO_ANNUAL` and `LAVA_CURRENCY` to the verified configuration. The linked product ID is `31fd625f-c843-4d20-b540-3eb38fa9fdf7`; `93774887-0eb0-49dc-8361-535ba967a894` is the linked offer and must be checked for each period.
- On the webhook route, allow lava.top's documented source `45.89.26.129` through any WAF rules and retain Cloudflare's `CF-Connecting-IP` header. Keep the endpoint on a proxied Worker hostname controlled by Elti. Treat failed deliveries and unresolved purchase intents as operational alerts.
- Keep `PADDLE_PRO_CHECKOUT_ENABLED=false`. When explicitly authorized, set `LAVA_CHECKOUT_ENABLED=true` on the Worker and `PUBLIC_LAVA_CHECKOUT=true` on the corresponding Pages build. Leave both flags off until the sandbox flow is accepted. Disabling checkout with the API key still configured allows existing paid subscriptions and webhook deliveries to reconcile.

For fixture tests, no provider credentials are needed. This change does not install Worker secrets, apply remote migrations or deploy.

## Paddle sandbox setup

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

## Team sandbox configuration

Migration `0004_teams.sql` adds team workspaces, member seats, invite and audit records, device bindings, envelopes and OIDC attempts. Use a separate private R2 bucket bound as `TEAM_SNAPSHOTS`. No public bucket URL is needed.

Team checkout is unavailable even when Pro checkout is enabled. The planned lava.top catalog uses separate offers for 5, 10, 25 and 50 seats with `LAVA_OFFER_TEAM_5`, `LAVA_OFFER_TEAM_10`, `LAVA_OFFER_TEAM_25` and `LAVA_OFFER_TEAM_50`. Each offer purchases one package. Sandbox fixtures set `team_workspaces.seats` and `paid_through` directly after creating the workspace. There is no public provisioning endpoint.

For OIDC, set the secret `TEAM_OIDC_CONNECTIONS` to a JSON object keyed by workspace UUID. Each value has `provider` (`google`, `okta` or `entra`), `issuer`, `authorization`, `token`, `jwks`, `client_id`, `client_secret` and `tenant`. Register the exact redirect URI `https://api-staging.elti.sh/v1/auth/team/callback` for the sandbox and enable authorization code with S256 PKCE. Use the provider's metadata for the chosen tenant and pin the endpoints in the secret.

- For Google Workspace use issuer `https://accounts.google.com`, authorization endpoint `https://accounts.google.com/o/oauth2/v2/auth`, token endpoint `https://oauth2.googleapis.com/token`, JWKS `https://www.googleapis.com/oauth2/v3/certs` and the domain from the verified `hd` claim as `tenant`.
- For Okta use the organisation's issuer and endpoints on that issuer's origin and limit the OIDC application to the people entitled to sign in. The issuer identifies the configured tenant. Set token endpoint client authentication to `client_secret_basic`. [Okta client authentication](https://developer.okta.com/docs/api/openapi/okta-oauth/guides/client-auth)
- For Entra ID use the tenant UUID and tenant-specific v2 issuer and endpoints at `login.microsoftonline.com`. [Microsoft authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)

Members first link SSO from a recently verified Elti session. The team callback binds the IdP subject to the member without using email matching. Subsequent SSO exchanges require the linked account to have a current seat. A personal sign-in continues to work independently of the connection.

Team snapshots reuse personal sync's record encoding and authenticated encryption in the native client. Clients explicitly publish an item to the shared vault. The server compares the head and epoch and records the authenticated publisher. The encrypted snapshot carries each record's author as supplied by the publishing client. A remaining approved device rotates the key and can approve devices for the new epoch by full fingerprint. The Worker retains the current snapshot and up to 20 recent revisions for at most 30 days, subject to scheduled cleanup. Team audit entries expire after 90 days.

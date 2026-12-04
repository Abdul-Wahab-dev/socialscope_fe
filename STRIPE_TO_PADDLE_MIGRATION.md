# Stripe to Paddle Migration Handoff

## 1. Purpose

This document describes the payment implementation currently used by the SocialScope frontend so it can be migrated to Paddle. It is a migration handoff for AI coding agents and should be used together with the backend repository under `../BE`.

The frontend does **not** initialize Stripe, embed Stripe.js, or store card details. Stripe is reached indirectly through backend-created hosted checkout URLs.

## 2. Current architecture

```text
User action
  -> React hook useCheckout()
  -> payment service POST /payments/checkout
  -> backend creates an internal Payment record and provider checkout
  -> frontend redirects to checkoutUrl or performs a free activation
  -> provider redirects to /checkout/success or /checkout/cancelled
  -> frontend polls GET /payments/{id}
  -> provider webhook/backend fulfills payment
  -> frontend invalidates account, credits, creator, and payment caches
```

Provider responsibilities are split as follows:

- Frontend: starts checkout, redirects, displays status, lists payment history, invalidates UI caches.
- Backend: provider configuration, prices, authorization, payment records, hosted checkout, webhooks, fulfillment, and mock payment confirmation.
- Paddle/Stripe: displays checkout, processes payment, sends authoritative asynchronous events to the backend.

## 3. Core payment flows

### 3.1 Creator listing activation

Entry point: `src/components/dashboard/creator-overview.tsx`

A creator submits:

```ts
{
  purpose: "creator_registration",
  publishConsent: true
}
```

Behavior:

1. The frontend requires `publishConsent` and a ready listing checklist.
2. `useCheckout()` calls `POST /payments/checkout`.
3. If the result has `activated: true`, the profile is activated without payment, usually because the creator qualifies for a founding/free slot.
4. The frontend shows a success toast and invalidates creator and current-user data.
5. Otherwise, it redirects to `result.checkoutUrl`.
6. On completion, the provider or frontend-return route leads to `/checkout/success?paymentId={id}`.

The creator listing is one-time. The user-facing fee comes from public backend configuration:

- `creatorRegistrationFeeCents`
- `currency`
- `foundingSlotsRemaining`

### 3.2 Search-credit purchase

Entry point: `src/components/dashboard/billing-view.tsx`

A brand submits:

```ts
{
  purpose: "search_credits",
  packageId: string
}
```

Available packages come from `PublicConfig.searchCreditPackages`. The frontend displays:

- package name
- package price
- credit count
- per-search price

After checkout, credits are fulfilled by the backend and become visible through `GET /search/quota`.

### 3.3 Free activation

The backend may return:

```ts
{
  activated: true,
  paymentId: null,
  checkoutUrl: null
}
```

This is currently used for creator founding slots. The frontend does not treat this as a provider checkout and does not create a Stripe-specific redirect. This behavior should be preserved conceptually under Paddle; free actions should not create an unnecessary transaction.

### 3.4 Mock checkout

When public configuration reports `paymentsMode === "mock"`, the UI displays a test-mode alert and a simulated checkout page.

Mock route: `/checkout/mock?paymentId={id}`

The backend provides:

- `GET /payments/{id}`
- `POST /payments/{id}/mock-confirm`

The frontend calls the confirmation endpoint and shows a confirmed state without contacting Stripe or storing payment details.

Test-only code must be renamed or generalized during migration so it does not remain Stripe-specific. It is reasonable to replace it with a provider-neutral mock mode such as `paymentsMode: "mock" | "live"` while preserving backward compatibility during rollout if required.

## 4. Frontend API contract

All payment calls are in `src/services/payment.service.ts`.

### Start checkout

```http
POST /payments/checkout
Content-Type: application/json
```

Payload type:

```ts
export type CheckoutPayload =
  | { purpose: "creator_registration"; publishConsent: true }
  | { purpose: "search_credits"; packageId: string };
```

Response data:

```ts
interface CheckoutResult {
  activated: boolean;
  paymentId: string | null;
  checkoutUrl: string | null;
}
```

The service unwraps `ApiSuccess<CheckoutResult>` and returns `data.data`.

### List payments

```http
GET /payments
```

Returns `Payment[]`.

### Get payment

```http
GET /payments/{id}
```

Returns a single `Payment`.

### Confirm mock payment

```http
POST /payments/{id}/mock-confirm
```

Development/test endpoint only. It must not remain callable or be used for fulfillment in live payment environments.

## 5. Payment data model

Defined in `src/types/payment.ts`:

```ts
export type PaymentPurpose = "creator_registration" | "search_credits";
export type PaymentStatus = "pending" | "succeeded" | "failed" | "cancelled";

export interface Payment {
  id: string;
  purpose: PaymentPurpose;
  status: PaymentStatus;
  amountCents: number;
  currency: string;
  credits: number;
  packageId: string | null;
  provider: "stripe" | "mock" | "founding";
  paidAt: string | null;
  createdAt: string;
}
```

Migration should keep provider-neutral fields where possible:

- `id`: internal SocialScope payment ID
- `purpose`: domain purpose, not provider-specific
- `status`: normalized provider-independent status
- `amountCents`: integer minor currency units
- `currency`: normalized currency code
- `credits`: granted search-credit quantity
- `packageId`: internal credit-package ID
- `provider`: provider/method classification
- `paidAt`: backend fulfillment timestamp
- `createdAt`: internal creation timestamp

Do not expose a Paddle session ID or raw transaction ID as a replacement for the internal `id` unless it is intentionally stored as a separate provider reference. The frontend already expects a stable internal payment reference in `paymentId` and the success URL.

## 6. Public configuration contract

Returned by `GET /meta/config` and typed as `PublicConfig`:

```ts
interface PublicConfig {
  currency: string;
  creatorRegistrationFeeCents: number;
  foundingSlotsRemaining: number;
  guestSearchLimit: number;
  weeklyFreeSearchLimit: number;
  searchCreditPackages: SearchCreditPackage[];
  platforms: string[];
  deliverableTypes: string[];
  paymentsMode: "mock" | "stripe";
  socialMode: "mock" | "live";
}
```

Relevant migration change:

- Replace or add provider-neutral `paymentsMode: "mock" | "live"` or `"mock" | "paddle"` across the frontend and backend.
- Do not expose Paddle secrets or API keys in public configuration.
- Continue supplying prices and currency from the backend rather than hardcoding them in the frontend.

## 7. Frontend UI and routes

### Payment initiation

- `src/hooks/use-checkout.ts`: provider-neutral mutation hook
- `src/services/payment.service.ts`: API calls
- `src/components/dashboard/billing-view.tsx`: search-credit purchase UI and payment history
- `src/components/dashboard/creator-overview.tsx`: creator activation and listing fee

### Return routes

- `/checkout/success?paymentId={id}`
- `/checkout/cancelled`
- `/checkout/mock?paymentId={id}`

Route constants are in `src/constants/routes.ts`.

All checkout routes are protected by `src/proxy.ts` and require the session hint cookie, but provider fulfillment must remain server-side and authenticated by provider signatures rather than browser route access.

### Success polling

`CheckoutSuccess` queries `GET /payments/{id}` every 2 seconds while status is `pending`.

State behavior:

- `pending`: show confirming state
- `succeeded`: show success and continue
- `failed` or `cancelled`: show failure/cancellation and go back
- network/error: show retryable error state

After success, the frontend invalidates:

- current user: `['me']`
- creator record: `['creator.me']`
- search quota: `['search.quota']`
- payment list: `['payments']`

The migration must preserve a reliable mapping from Paddle transaction state to these normalized statuses.

### Cancellation

The cancelled page is provider-neutral and only needs the backend/payment state to remain accurate. It does not call a provider API or Stripe API from the browser.

## 8. Stripe references that require migration

### Frontend and public copy

Search and replace every remaining product-facing/provider-facing reference:

- `src/components/dashboard/billing-view.tsx`: test-mode text mentioning Stripe
- `src/components/dashboard/checkout-status.tsx`: comments and mock-page text mentioning Stripe
- `src/hooks/use-checkout.ts`: Stripe comment
- `src/services/payment.service.ts`: Stripe mock comments
- `src/types/payment.ts`: `provider: "stripe" | ...`
- `src/config/legal.ts`: `stripePrivacy`
- privacy policy:
  - payment processing description
  - service-provider description
  - payment-record retention description
- terms of service: payment processing description
- data-deletion page: payment processor description
- root `README.md`: Stripe webhook URL

Provider privacy/legal links must be replaced with the corresponding Paddle privacy and legal URLs only after confirming current approved URLs.

## 9. Backend migration checklist

The backend repository was outside the frontend workspace and the backend source was not available in the provided workspace context. The following contracts should be implemented or verified in `../BE`.

### Environment

Likely Stripe variables to find and replace:

- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_CURRENCY`
- Stripe publishable/frontend key variables, if present
- Stripe price/product IDs or Stripe price lookup values, if present

Do not infer exact names from the frontend. Inspect `../BE/.env.example`, `../BE/.env.production.example`, and backend source for the authoritative variables.

Paddle requires backend environment configuration appropriate to the chosen Paddle API mode, including:

- server API key
- environment/sandbox and live separation
- webhook signing secret
- configured product/price identifiers or Paddle catalog lookup rules
- success/cancel return URLs
- currency configuration

### Checkout endpoint

Update `POST /api/v1/payments/checkout` or the backend implementation behind the frontend-relative `/payments/checkout` route to create Paddle checkout instead of Stripe Checkout.

Preserve:

- server-side price calculation or catalog lookup
- authorization for authenticated users
- role/permission checks
- existing internal payment ID
- creator publish consent validation
- founding-slot/free activation behavior
- search package validation
- provider-neutral response shape
- redirect URLs with `paymentId` as a query parameter

Do not accept final prices or package entitlements solely from the browser.

### Provider records

Add or preserve provider-neutral fields such as:

- `provider = "paddle" | "mock" | "founding"`
- provider transaction/session ID
- provider customer ID when needed
- provider event/transaction status
- paid/fulfilled timestamp
- raw/provider metadata only if required

Do not overwrite successful fulfillment if a later duplicate or stale webhook arrives.

### Webhook and idempotency

Replace the Stripe webhook endpoint with a Paddle webhook endpoint or support both temporarily:

- verify the Paddle webhook signature using the correct Paddle SDK/API model
- validate timestamp/replay protections supported by Paddle
- map Paddle events to the internal normalized statuses
- process events idempotently
- avoid double-granting search credits
- avoid double publishing or repeated side effects
- use database transactions or locking for fulfillment
- return success only after state is durably persisted
- retry-safe reconciliation for asynchronous delayed events

Creator activation and search-credit crediting must be driven by verified server events, not by success-route browser requests.

### Status mapping

Map Paddle states to the frontend’s normalized status model:

```text
succeeded  -> payment has completed and benefits are fulfilled
pending    -> checkout/authorization/payment is in progress
failed     -> terminal provider failure or payment failure
cancelled  -> user or provider cancellation
```

Be cautious: provider “completed,” “paid,” “authorized,” “canceled,” and “refunded” states may not map one-to-one. For credit/entitlement fulfillment, only use a final verified paid state.

### Refund handling

Stripe-to-Paddle migration should define refund behavior. The frontend may need to receive and display a status beyond the current four values. At minimum:

- stop or reverse granted benefits according to product policy
- decide whether refunds mark a payment as failed or add a separate `refunded` status
- decide whether search credits already consumed can be clawed back
- decide whether creator listing is deactivated after refund
- make refund processing idempotent

Do not silently expose refunds as succeeded payments.

### Tax and customer information

Paddle may act as merchant of record depending on product setup and jurisdiction. Confirm with Paddle account configuration and legal requirements whether Paddle tax handling replaces or augments backend tax logic. Do not migrate tax assumptions based only on frontend code.

### Local mock mode

Keep an explicit backend-only mock mode that never routes to Stripe or Paddle. Expose only provider-neutral public configuration. The `/mock-confirm` endpoint must be unavailable or rejected outside development/test environments.

## 10. Paddle migration implementation plan

1. Inventory backend Stripe SDK usage, routes, webhook handlers, environment variables, database fields, migrations, and tests.
2. Create provider-neutral payment interfaces while preserving existing API responses.
3. Add Paddle SDK dependency/configuration and a Paddle adapter.
4. Implement hosted checkout creation for creator listing and search-credit packages.
5. Implement or add an internal provider-reference field and payment catalog mapping.
6. Implement Paddle webhook signature verification and normalized event handling.
7. Make fulfillment idempotent and transactional.
8. Update public configuration provider mode handling.
9. Replace Stripe-specific frontend text and legal copy.
10. Add success/cancellation reconciliation and polling coverage.
11. Test both successful and pending webhooks, duplicate webhooks, cancellation, failure, refund, and mock mode.
12. Run migrations and staging validation before production cutover.
13. Decide whether Stripe and Paddle run concurrently or Stripe is removed at cutover.

## 11. Backward-compatibility recommendation

A staged migration is safer:

- Keep the internal `/payments` API stable.
- Keep `paymentId`, `checkoutUrl`, `activated`, and normalized payment statuses stable.
- Support `stripe` and `paddle` as provider values temporarily if stored historical records exist.
- Add Paddle as a new provider instead of rewriting old Stripe payment records.
- Keep payment history compatible across providers.
- Switch checkout creation to Paddle after staging verification.
- Retain provider-specific webhook IDs in separate fields for audit and reconciliation.

Suggested provider type during migration:

```ts
provider: "stripe" | "paddle" | "mock" | "founding";
paymentsMode: "mock" | "stripe" | "paddle" | "live";
```

If the UI no longer needs to distinguish providers, simplify these types after both historical compatibility and rollout are complete.

## 12. Testing matrix

### Frontend

- Creator listing, founding slot, and paid listing.
- Search-credit purchase for every configured package.
- `activated: true` response with no checkout URL.
- Checkout URL redirect.
- Missing `paymentId` on success route.
- Pending payment polling.
- Successful payment and cache invalidation.
- Failed/cancelled payment states.
- API error and retry behavior.
- Mock mode confirmation and cancellation.
- Auth/session-expiry behavior during checkout and polling.
- Payment history with mixed or migrated provider values.
- Mobile and desktop return flows.

### Backend

- Valid and invalid provider webhook signatures.
- Duplicate webhook delivery.
- Out-of-order events.
- Delayed fulfillment event.
- Creator listing fee succeeded.
- Creator free activation not creating a payment.
- Search-credit package and quantity mapping.
- Invalid package ID.
- Unauthorized checkout request.
- Price mismatch/tampering attempt.
- Refund/cancellation behavior.
- Currency mismatch.
- Transaction rollback and replay safety.
- Provider downtime and reconciliation.

## 13. Security requirements

- Never place Paddle API keys or webhook secrets in `NEXT_PUBLIC_*` variables or frontend source.
- Do not grant entitlements based only on browser success or redirect URLs.
- Verify provider webhook signatures in the backend.
- Validate package IDs and prices server-side.
- Preserve authorization and role checks for checkout and payment history.
- Keep card/checkout credentials out of browser storage and application logs.
- Use HTTPS return URLs and provider-approved domains.
- Ensure mock confirmation cannot work in production.
- Store only necessary provider metadata and follow privacy-policy retention rules.

## 14. Key files for the migration agent

### Frontend

- `src/hooks/use-checkout.ts`
- `src/services/payment.service.ts`
- `src/types/payment.ts`
- `src/components/dashboard/billing-view.tsx`
- `src/components/dashboard/creator-overview.tsx`
- `src/components/dashboard/checkout-status.tsx`
- `src/constants/routes.ts`
- `src/constants/query-keys.ts`
- `src/config/env.ts`
- `src/config/legal.ts`
- `src/proxy.ts`
- `src/app/checkout/**`
- marketing privacy/terms/data-deletion pages

### Backend to inspect

- payment routes/controllers/services
- checkout/session creation
- Stripe SDK initialization
- Stripe webhook handler and signature verification
- payment database model/migrations
- creator activation and founding-slot logic
- search-credit package and entitlement logic
- public configuration endpoint
- environment examples
- payment tests

## 15. Root README Stripe references

Update `README.md` and backend/frontend environment documentation as part of cutover:

- Replace mock/live payment setup notes
- Replace Stripe webhook URL with the Paddle webhook URL for the backend deployment
- Remove Stripe secrets and setup instructions
- Add Paddle sandbox/live setup and test instructions
- Update the top-level architecture text if it still mentions Stripe

## 16. Acceptance criteria

The migration is complete only when:

- The frontend has no required Stripe SDK or Stripe configuration dependency.
- All payment initiation goes through the backend and hosted Paddle checkout or an updated provider-neutral checkout contract.
- Paddle webhook fulfillment is signature-verified and idempotent.
- Creator activation and search-credit grants occur exactly once.
- Existing Stripe payment-history records remain readable if retained.
- Mock, success, pending, cancelled, failed, and refund flows behave consistently.
- Privacy, terms, data deletion, and README text reflect Paddle accurately.
- Secrets exist only in backend/environment configuration.
- The frontend/API contract remains provider-neutral or the migration includes deliberate, tested compatibility changes.

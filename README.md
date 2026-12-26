# ShopStack — E-Commerce Platform

End-to-end commerce loop in **zero-dependency Node ≥20 ESM** (original code):
catalog → wishlist/reviews → cart + coupons → mock checkout → order tracking
→ returns/refunds → admin analytics, with auth, notifications, audit log,
background jobs, a signed payment webhook, rate limiting and API docs.
Single-file storefront UI (no CDN). Deploys free on Render (`PORT` env,
`npm start`); data is in-memory mock, seeded on boot, resets on restart.

## Run

```bash
npm test     # node:test unit + HTTP integration tests, zero dependencies
npm start    # http://localhost:4102  (or $PORT on Render)
```

| Demo account | Credentials |
|---|---|
| Customer | `demo@shopstack.dev` / `demo12345` |
| Admin | `admin@shopstack.dev` / `admin12345` (legacy `x-admin-key: admin-demo` also works) |
| Coupons | `WELCOME10` = 10% off, cap ₹500, min ₹499 · `FLAT200` = ₹200 off, min ₹1499 |

Env: `PORT`, `AUTH_SECRET`, `WEBHOOK_SECRET` (demo `whsec_demo_shopstack`),
`ADMIN_KEY`, `RATE_LIMIT` (default 300/min/IP, auth 60/min).

## Features

- **Catalog**: search (name+description), category/price/rating/in-stock
  filters, sort (name/price/rating/stock), pagination, 12 seeded INR products.
- **Auth**: register/login, scrypt password hashing, HMAC bearer tokens with
  role claim (`customer`/`admin`); self-registration can never mint an admin.
- **Wishlist** per user (add/remove/toggle/list), ♥ in UI.
- **Reviews**: 1–5 stars + title/body, **verified-purchase** flag when the
  reviewer ordered the product, average rating + count recomputed from real
  reviews.
- **Cart**: add / update qty / remove item, stock validation on every change,
  free shipping ≥ ₹999 after discount (else ₹79), amount-to-free-shipping.
- **Coupons**: percent-with-cap and flat, expiry + min-order + usage-limit
  validation with specific error codes, applied to cart and re-validated at
  checkout, usage counted only on completed orders.
- **Checkout (mock payment)**: validates every line before reserving stock
  (no partial orders), decrements inventory, saves/reuses addresses, creates
  order in `placed`, enqueues confirmation-email + low-stock jobs, notifies.
- **Order tracking**: `placed → packed → shipped → out_for_delivery →
  delivered`, admin advances one step at a time (**invalid jumps rejected**
  409), timestamped timeline incl. payment/return events.
- **Returns/refunds**: request on delivered orders only, one active return per
  order, admin approve → mock refund to original payment + **restock** +
  notification; reject path included.
- **Admin analytics/KPI**: net/gross revenue, refunds, AOV, orders by status,
  top products, category revenue, low-stock alerts (severity), conversion
  metrics (searches/views/cart-adds/checkouts, cart→order & view→order %),
  pending returns, job counts. Plus add-product, create-coupon, inventory
  low-stock endpoint.
- **Notifications** per user: order placed / shipped / delivered / refund,
  unread count, mark read / read-all.
- **Audit log**: every admin mutation + webhook (actor, action, entity, time).
- **Payment webhook simulation**: `POST /api/webhooks/payment`,
  HMAC-SHA256 hex of the raw body in `x-webhook-signature`, amount checked
  against the order, **idempotent by event id** (replays return
  `duplicate:true` and change nothing). Admin simulate endpoint fires a
  correctly-signed event for demos.
- **Background jobs simulation**: queue for order-confirmation email,
  low-stock alert, shipment update, refund notice; admin list + process
  endpoint runs the simulated worker and records what would have been sent.
- **Addresses** saved per user (default handling, 6-digit pincode validation),
  usable at checkout via `addressId` or auto-saved from checkout.
- **Rate limiting** (429 + `Retry-After` + `x-ratelimit-*` headers),
  **validation + structured errors** `{error:{code,message}, message}`.
- **API docs**: `GET /api/docs` and `GET /api/openapi.json` (OpenAPI 3.0).

## API (summary — full list at `/api/docs`)

| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/register` · `/api/auth/login` · GET `/api/auth/me` | scrypt + HMAC token |
| GET | `/api/products?q=&category=&minPrice=&maxPrice=&minRating=&inStock=&sort=&page=&limit=` | catalog |
| GET | `/api/products/:id` · GET/POST `/api/products/:id/reviews` | detail + reviews |
| GET/POST | `/api/wishlist` · POST `/api/wishlist/toggle` · DELETE `/api/wishlist/:productId` | auth |
| GET | `/api/coupons` · POST `/api/coupons/validate` | |
| GET | `/api/cart/:cartId` · POST `.../items` · PUT/DELETE `.../items/:productId` · POST/DELETE `.../coupon` | |
| POST | `/api/checkout/:cartId` | mock payment → order `placed` |
| GET | `/api/orders` · GET `/api/orders/:id` | owner/admin; guest orders by id |
| POST | `/api/orders/:id/returns` · GET `/api/returns` | delivered only |
| GET/POST/DELETE | `/api/addresses[/:id]` | auth |
| GET | `/api/notifications` · PATCH `/api/notifications/:id/read` · POST `.../read-all` | auth |
| POST | `/api/webhooks/payment` · `/api/webhooks/payment/simulate` | HMAC, idempotent |
| POST | `/api/admin/products` · `/api/admin/coupons` | admin token or `x-admin-key` |
| GET | `/api/admin/stats` · `/api/admin/analytics` · `/api/admin/inventory/low-stock` | KPI |
| GET | `/api/admin/orders` · POST `/api/admin/orders/:id/advance` | fulfilment |
| GET | `/api/admin/returns` · POST `/api/admin/returns/:id/approve\|reject` | refund+restock |
| GET | `/api/admin/audit-log` · `/api/admin/jobs` · POST `/api/admin/jobs/process` | ops |
| GET | `/api/health` · `/api/docs` · `/api/openapi.json` | |

## Architecture

```
public/index.html   single-file storefront (no CDN): shop, detail+reviews,
                    wishlist, cart drawer+coupon, checkout, tracking
                    timeline, returns, notifications, addresses, admin
src/server.js       HTTP layer: routing, auth/admin guards, rate limiting,
                    structured errors, docs/OpenAPI. Exports createApp()
                    for integration tests; listens on $PORT||4102 as main.
src/core.js         domain logic (unit-tested): auth, catalog, wishlist,
                    reviews, coupons, cart, checkout, tracking, returns,
                    webhook, analytics, jobs, audit, rate limiter, seed.
test/               core.test.js (domain) + api.test.js (HTTP end-to-end)
```

### Production mapping

| Demo (honest mock) | Production |
|---|---|
| In-memory Maps, seeded, reset on restart | PostgreSQL (products/orders/users/reviews), migrations, indexes; search via Postgres FTS → OpenSearch |
| Cart in process memory | Redis cart sessions with TTL |
| `checkoutMock()` captures instantly | Razorpay/Stripe checkout; order confirmed **only** by signed webhook (already simulated here), never by browser redirect |
| Stock check-then-decrement in one process | DB transaction / `UPDATE ... WHERE stock >= qty` to avoid oversell races |
| Jobs array + process endpoint | BullMQ/SQS workers, SES/SendGrid email, push/SMS |
| Emoji product tiles | S3/Cloudinary images + CDN |
| Fixed-window limiter in memory | Redis `INCR`+`EXPIRE` per IP/user across instances |
| HMAC token, demo secrets | Same shape with real `AUTH_SECRET` from env/secret manager, refresh rotation, httpOnly cookies |
| Refund = flag + restock | Gateway refund API; restock after warehouse QC |

## Tradeoffs

- Mock payment keeps the demo runnable with ₹0 infra; the webhook path is
  real (signature, idempotency, amount check) so swapping the gateway is a
  small, well-defined change.
- Seeded product ratings are replaced by the true review average once real
  reviews exist, so the displayed number is always explainable.
- Guest checkout still works (order trackable by id, like a tracking link);
  logged-in orders are private to owner/admin.

## CI

`.github/workflows/ci.yml` runs `npm test` on every push/PR.

## Honest scope

Original portfolio build by Deepanshu Verma. Payments, email and refunds are
mocked and labelled as such in API responses/UI; data resets on restart.
Production swaps are listed above — nothing here pretends to be a live store.

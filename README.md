# ShopStack — E-Commerce Platform
Catalog with search/filters/sort/pagination, cart, mock checkout, orders,
inventory and an admin view — the full commerce loop companies ask about.

## Features
- Search, category/price filters, sorting, pagination over seeded catalog
- Cart with stock validation and free-shipping threshold
- Checkout validates all lines before reserving stock (no partial orders),
  decrements inventory, creates order; admin product create + stats
- UI on http://localhost:4102

## Architecture
`src/core.js` = domain logic (unit-tested) · `src/server.js` = HTTP API ·
`public/` = storefront UI.
Production mapping: Next.js storefront, NestJS/Express API, PostgreSQL
products/orders, Redis cart sessions, Razorpay/Stripe checkout + webhooks,
object storage for images, search index (Postgres FTS → OpenSearch).

## Tradeoffs
- Mock payment keeps demo runnable; real flow must confirm via webhook,
  never trust the browser redirect.
- Stock check-then-decrement is safe in one process; production needs a
  DB transaction / `UPDATE ... WHERE stock >= qty` to avoid oversell races.

## Run
```bash
npm test          # unit tests (node:test, zero dependencies)
npm start         # then open the URL printed in terminal
```
No external database or install step is needed for the demo: the data layer
is in-memory and seeded on boot, clearly marked in `src/core.js`.

## CI
`.github/workflows/ci.yml` runs `npm test` on every push/PR.

## Honest scope
This is an original portfolio build by Deepanshu Verma. Payments/billing are
mocked and data resets on restart; production swaps are listed below.

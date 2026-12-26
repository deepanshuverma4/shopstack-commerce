import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as core from './core.js';

const ROUTES = [
  ['GET', '/api/health', 'Health check'],
  ['GET', '/api/docs', 'This API documentation (JSON)'],
  ['GET', '/api/openapi.json', 'OpenAPI 3.0 description'],
  ['POST', '/api/auth/register', 'Register {name,email,password} -> {user,token}'],
  ['POST', '/api/auth/login', 'Login {email,password} -> {user,token}'],
  ['GET', '/api/auth/me', 'Current user (Bearer token)'],
  ['GET', '/api/products?q=&category=&minPrice=&maxPrice=&minRating=&inStock=&sort=&page=&limit=', 'Search/filter/sort/paginate catalog'],
  ['GET', '/api/products/:id', 'Product detail with reviews'],
  ['GET', '/api/products/:id/reviews', 'List reviews'],
  ['POST', '/api/products/:id/reviews', 'Create review {stars 1-5,title,body} (auth; verified-purchase flag)'],
  ['GET', '/api/wishlist', 'My wishlist (auth)'],
  ['POST', '/api/wishlist', 'Add {productId} (auth)'],
  ['POST', '/api/wishlist/toggle', 'Toggle {productId} (auth)'],
  ['DELETE', '/api/wishlist/:productId', 'Remove from wishlist (auth)'],
  ['GET', '/api/coupons', 'Active coupons'],
  ['POST', '/api/coupons/validate', 'Validate {code,subtotal} -> discount'],
  ['GET', '/api/cart/:cartId', 'Cart view (subtotal/discount/shipping/total)'],
  ['POST', '/api/cart/:cartId/items', 'Add {productId,qty} (stock-validated)'],
  ['PUT', '/api/cart/:cartId/items/:productId', 'Set qty {qty}'],
  ['DELETE', '/api/cart/:cartId/items/:productId', 'Remove item'],
  ['POST', '/api/cart/:cartId/coupon', 'Apply coupon {code}'],
  ['DELETE', '/api/cart/:cartId/coupon', 'Remove coupon'],
  ['POST', '/api/checkout/:cartId', 'Mock checkout {customer?|auth, couponCode?, address?/addressId?} -> order placed'],
  ['GET', '/api/orders', 'My orders (admin: all) (auth)'],
  ['GET', '/api/orders/:id', 'Order + tracking timeline (owner/admin; guest orders by id)'],
  ['POST', '/api/orders/:id/returns', 'Request return on delivered order {reason,productIds?} (auth)'],
  ['GET', '/api/returns', 'My returns (admin: all) (auth)'],
  ['GET', '/api/addresses', 'Saved addresses (auth)'],
  ['POST', '/api/addresses', 'Save address {line1,city,pincode,...} (auth)'],
  ['DELETE', '/api/addresses/:id', 'Delete address (auth)'],
  ['GET', '/api/notifications', 'My notifications (auth)'],
  ['PATCH', '/api/notifications/:id/read', 'Mark read (auth)'],
  ['POST', '/api/notifications/read-all', 'Mark all read (auth)'],
  ['POST', '/api/webhooks/payment', 'Payment webhook: HMAC-SHA256 hex of raw body in x-webhook-signature; idempotent by event id'],
  ['POST', '/api/webhooks/payment/simulate', 'Admin: fire a correctly-signed simulated webhook {orderId,type?}'],
  ['POST', '/api/admin/products', 'Admin: add product (admin token or x-admin-key)'],
  ['POST', '/api/admin/coupons', 'Admin: create coupon'],
  ['GET', '/api/admin/stats', 'Admin: KPI stats'],
  ['GET', '/api/admin/analytics', 'Admin: revenue/orders-by-status/top products/category revenue/conversion'],
  ['GET', '/api/admin/inventory/low-stock', 'Admin: low-stock alerts'],
  ['GET', '/api/admin/orders', 'Admin: all orders'],
  ['POST', '/api/admin/orders/:id/advance', 'Admin: advance status one step {to?} (invalid jumps rejected)'],
  ['GET', '/api/admin/returns', 'Admin: all returns'],
  ['POST', '/api/admin/returns/:id/approve', 'Admin: approve return -> mock refund + restock'],
  ['POST', '/api/admin/returns/:id/reject', 'Admin: reject return'],
  ['GET', '/api/admin/audit-log', 'Admin: audit log of admin/webhook actions'],
  ['GET', '/api/admin/jobs', 'Admin: background jobs queue'],
  ['POST', '/api/admin/jobs/process', 'Admin: run queued jobs (simulated worker)'],
];
const openApi = () => ({
  openapi: '3.0.3',
  info: { title: 'ShopStack Commerce API', version: '2.0.0',
    description: 'Original zero-dependency e-commerce API. In-memory mock data; payments mocked. Demo: demo@shopstack.dev/demo12345, admin@shopstack.dev/admin12345.' },
  servers: [{ url: '/' }],
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
  paths: Object.fromEntries(ROUTES.map(([method, path, summary]) => {
    const clean = path.split('?')[0].replace(/:(\w+)/g, '{$1}');
    return [clean, { [method.toLowerCase()]: { summary, responses: { 200: { description: 'OK' }, 400: { description: 'Validation error' }, 401: { description: 'Unauthorized' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' }, 409: { description: 'Conflict' }, 429: { description: 'Rate limited' } } } }];
  })),
});

export function createApp(db = core.seed(core.createDb()), opts = {}) {
  const limiter = core.createRateLimiter({ limit: opts.rateLimit ?? Number(process.env.RATE_LIMIT || 300), windowMs: 60000 });
  const authLimiter = core.createRateLimiter({ limit: opts.authRateLimit ?? 60, windowMs: 60000 });
  const json = (res, s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
  const fail = (res, e) => json(res, e.status || 500, {
    error: { code: e.code || 'internal_error', message: e.message || 'internal error' },
    message: e.message || 'internal error',
  });
  const readRaw = req => new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 1e6) reject(core.err(413, 'body too large')); });
    req.on('end', () => resolve(d)); req.on('error', reject);
  });
  const parseBody = raw => {
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw core.err(400, 'invalid JSON body'); }
  };

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'); const p = url.pathname; const method = req.method;
      const ip = req.socket.remoteAddress || 'unknown';
      const rl = (p.startsWith('/api/auth/') ? authLimiter : limiter).check(ip);
      res.setHeader('x-ratelimit-limit', String(p.startsWith('/api/auth/') ? authLimiter.limit : limiter.limit));
      res.setHeader('x-ratelimit-remaining', String(rl.remaining));
      if (!rl.allowed) {
        res.setHeader('retry-after', String(rl.retryAfterSeconds));
        return fail(res, core.err(429, 'rate limit exceeded, retry later'));
      }
      if (p === '/' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(await readFile(new URL('../public/index.html', import.meta.url)));
      }
      if (p === '/api/health') return json(res, 200, { ok: true, service: 'shopstack-commerce', products: db.products.size, orders: db.orders.size });
      if (p === '/api/docs') return json(res, 200, {
        service: 'ShopStack Commerce API', version: '2.0.0',
        auth: 'Bearer token from /api/auth/login (scrypt passwords, HMAC tokens). Admin also accepts x-admin-key header (demo: admin-demo).',
        demoAccounts: { customer: 'demo@shopstack.dev / demo12345', admin: 'admin@shopstack.dev / admin12345' },
        coupons: ['WELCOME10 (10% off, cap ₹500, min ₹499)', 'FLAT200 (₹200 off, min ₹1499)'],
        orderFlow: core.ORDER_FLOW,
        webhook: 'POST /api/webhooks/payment with x-webhook-signature = HMAC-SHA256 hex of raw JSON body, secret env WEBHOOK_SECRET (demo whsec_demo_shopstack). Idempotent by event id.',
        errors: '{ error: { code, message }, message } with 400/401/403/404/409/429',
        routes: ROUTES.map(([m, path, summary]) => ({ method: m, path, summary })),
      });
      if (p === '/api/openapi.json') return json(res, 200, openApi());

      const raw = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readRaw(req) : '';
      const body = method === 'DELETE' && !raw ? {} : parseBody(raw);
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const user = token ? core.userFromToken(db, token) : null;
      const requireUser = () => { if (!user) throw core.err(401, 'login required'); return user; };
      // Admin = admin-role token, or legacy demo key (augments, not replaces).
      const isAdmin = user?.role === 'admin' || req.headers['x-admin-key'] === (process.env.ADMIN_KEY || 'admin-demo');
      const requireAdmin = () => { if (!isAdmin) throw core.err(403, 'admin only'); return user?.email || 'admin-key'; };
      let m;

      /* Auth */
      if (p === '/api/auth/register' && method === 'POST') return json(res, 201, core.register(db, body));
      if (p === '/api/auth/login' && method === 'POST') return json(res, 200, core.login(db, body));
      if (p === '/api/auth/me' && method === 'GET') return json(res, 200, { user: core.publicUser(requireUser()) });

      /* Catalog + reviews */
      if (p === '/api/products' && method === 'GET')
        return json(res, 200, core.searchProducts(db, Object.fromEntries(url.searchParams)));
      if ((m = p.match(/^\/api\/products\/([\w-]+)\/reviews$/))) {
        if (method === 'GET') { core.getProduct(db, m[1]); return json(res, 200, { reviews: core.listReviews(db, m[1]) }); }
        if (method === 'POST') return json(res, 201, core.createReview(db, requireUser(), m[1], body));
      }
      if ((m = p.match(/^\/api\/products\/([\w-]+)$/)) && method === 'GET')
        return json(res, 200, core.productDetail(db, m[1]));

      /* Wishlist */
      if (p === '/api/wishlist' && method === 'GET') return json(res, 200, core.listWishlist(db, requireUser().id));
      if (p === '/api/wishlist' && method === 'POST') return json(res, 200, core.addToWishlist(db, requireUser().id, body.productId));
      if (p === '/api/wishlist/toggle' && method === 'POST') return json(res, 200, core.toggleWishlist(db, requireUser().id, body.productId));
      if ((m = p.match(/^\/api\/wishlist\/([\w-]+)$/)) && method === 'DELETE')
        return json(res, 200, core.removeFromWishlist(db, requireUser().id, m[1]));

      /* Coupons */
      if (p === '/api/coupons' && method === 'GET') return json(res, 200, { coupons: core.listCoupons(db) });
      if (p === '/api/coupons/validate' && method === 'POST') {
        const v = core.validateCoupon(db, body.code, Number(body.subtotal) || 0);
        return json(res, 200, { valid: true, code: v.coupon.code, discount: v.discount });
      }

      /* Cart */
      if ((m = p.match(/^\/api\/cart\/([\w-]+)\/items\/([\w-]+)$/))) {
        if (method === 'PUT' || method === 'PATCH') return json(res, 200, core.updateCartItem(db, m[1], m[2], body.qty));
        if (method === 'DELETE') return json(res, 200, core.removeCartItem(db, m[1], m[2]));
      }
      if ((m = p.match(/^\/api\/cart\/([\w-]+)\/items$/)) && method === 'POST')
        return json(res, 200, core.addToCart(db, m[1], body.productId, body.qty));
      if ((m = p.match(/^\/api\/cart\/([\w-]+)\/coupon$/))) {
        if (method === 'POST') return json(res, 200, core.applyCouponToCart(db, m[1], body.code));
        if (method === 'DELETE') return json(res, 200, core.removeCouponFromCart(db, m[1]));
      }
      if ((m = p.match(/^\/api\/cart\/([\w-]+)$/)) && method === 'GET')
        return json(res, 200, core.cartView(db, m[1]));

      /* Checkout + orders + returns */
      if ((m = p.match(/^\/api\/checkout\/([\w-]+)$/)) && method === 'POST')
        return json(res, 201, core.checkoutMock(db, m[1], { ...body, user }));
      if (p === '/api/orders' && method === 'GET') return json(res, 200, { orders: core.listOrders(db, requireUser()) });
      if ((m = p.match(/^\/api\/orders\/([\w-]+)\/returns$/)) && method === 'POST')
        return json(res, 201, core.requestReturn(db, requireUser(), m[1], body));
      if ((m = p.match(/^\/api\/orders\/([\w-]+)$/)) && method === 'GET')
        return json(res, 200, core.getOrderFor(db, m[1], user));
      if (p === '/api/returns' && method === 'GET') return json(res, 200, { returns: core.listReturns(db, requireUser()) });

      /* Addresses + notifications */
      if (p === '/api/addresses' && method === 'GET') return json(res, 200, { addresses: core.listAddresses(requireUser()) });
      if (p === '/api/addresses' && method === 'POST') return json(res, 201, core.addAddress(db, requireUser(), body));
      if ((m = p.match(/^\/api\/addresses\/([\w-]+)$/)) && method === 'DELETE')
        return json(res, 200, core.deleteAddress(db, requireUser(), m[1]));
      if (p === '/api/notifications' && method === 'GET') {
        const list = core.listNotifications(db, requireUser().id);
        return json(res, 200, { notifications: list, unread: list.filter(n => !n.read).length });
      }
      if (p === '/api/notifications/read-all' && method === 'POST')
        return json(res, 200, core.markAllNotificationsRead(db, requireUser().id));
      if ((m = p.match(/^\/api\/notifications\/([\w-]+)\/read$/)) && (method === 'PATCH' || method === 'POST'))
        return json(res, 200, core.markNotificationRead(db, requireUser().id, m[1]));

      /* Payment webhook */
      if (p === '/api/webhooks/payment' && method === 'POST')
        return json(res, 200, core.handlePaymentWebhook(db, body, req.headers['x-webhook-signature'], raw));
      if (p === '/api/webhooks/payment/simulate' && method === 'POST') {
        requireAdmin();
        const order = db.orders.get(body.orderId);
        if (!order) throw core.err(404, 'order not found');
        const payload = { id: body.eventId || `evt_${randomUUID()}`, type: body.type || 'payment.captured',
          data: { orderId: order.id, amount: order.total } };
        const rawPayload = JSON.stringify(payload);
        return json(res, 200, { payload, ...core.handlePaymentWebhook(db, payload, core.signWebhookPayload(rawPayload), rawPayload) });
      }

      /* Admin */
      if (p.startsWith('/api/admin/')) {
        const actor = requireAdmin();
        if (p === '/api/admin/products' && method === 'POST') return json(res, 201, core.addProduct(db, body, actor));
        if (p === '/api/admin/coupons' && method === 'POST') return json(res, 201, core.createCoupon(db, body, actor));
        if (p === '/api/admin/stats' && method === 'GET') return json(res, 200, core.adminStats(db));
        if (p === '/api/admin/analytics' && method === 'GET') return json(res, 200, core.adminAnalytics(db));
        if (p === '/api/admin/inventory/low-stock' && method === 'GET')
          return json(res, 200, { alerts: core.lowStockAlerts(db, Number(url.searchParams.get('threshold')) || undefined) });
        if (p === '/api/admin/orders' && method === 'GET')
          return json(res, 200, { orders: [...db.orders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
        if ((m = p.match(/^\/api\/admin\/orders\/([\w-]+)\/advance$/)) && method === 'POST')
          return json(res, 200, core.advanceOrder(db, m[1], { to: body.to, actor }));
        if (p === '/api/admin/returns' && method === 'GET')
          return json(res, 200, { returns: [...db.returns.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
        if ((m = p.match(/^\/api\/admin\/returns\/([\w-]+)\/(approve|reject)$/)) && method === 'POST')
          return json(res, 200, core.decideReturn(db, m[1], { approve: m[2] === 'approve', actor }));
        if (p === '/api/admin/audit-log' && method === 'GET') return json(res, 200, { auditLog: core.listAudit(db) });
        if (p === '/api/admin/jobs' && method === 'GET') return json(res, 200, { jobs: core.listJobs(db) });
        if (p === '/api/admin/jobs/process' && method === 'POST') {
          const result = core.processJobs(db, body);
          core.audit(db, actor, 'jobs.process', 'jobs', { processed: result.processed });
          return json(res, 200, result);
        }
      }
      return fail(res, core.err(404, 'not found'));
    } catch (e) { return fail(res, e); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT || 4102;
  createApp().listen(port, () => console.log(`ShopStack http://localhost:${port}  (docs: /api/docs)`));
}

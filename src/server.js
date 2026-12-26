import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import * as core from './core.js';

const db = core.seed(core.createDb());
const json = (res, s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
const body = req => new Promise(r => { let d = ''; req.on('data', c => d += c); req.on('end', () => r(d ? JSON.parse(d) : {})); });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); const p = url.pathname;
    if (p === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(await readFile(new URL('../public/index.html', import.meta.url))); }
    if (p === '/api/health') return json(res, 200, { ok: true });
    if (p === '/api/products' && req.method === 'GET')
      return json(res, 200, core.searchProducts(db, Object.fromEntries(url.searchParams)));
    // Demo admin gate: header x-admin-key (production: JWT role claim).
    if (p === '/api/admin/products' && req.method === 'POST') {
      if (req.headers['x-admin-key'] !== (process.env.ADMIN_KEY || 'admin-demo'))
        return json(res, 403, { error: 'admin only' });
      return json(res, 201, core.addProduct(db, await body(req)));
    }
    if (p === '/api/admin/stats') return json(res, 200, core.adminStats(db));
    let m;
    if ((m = p.match(/^\/api\/cart\/([\w-]+)\/items$/)) && req.method === 'POST') {
      const b = await body(req); return json(res, 200, core.addToCart(db, m[1], b.productId, b.qty));
    }
    if ((m = p.match(/^\/api\/cart\/([\w-]+)$/))) return json(res, 200, core.cartView(db, m[1]));
    if ((m = p.match(/^\/api\/checkout\/([\w-]+)$/)) && req.method === 'POST')
      return json(res, 201, core.checkoutMock(db, m[1], await body(req)));
    if ((m = p.match(/^\/api\/orders\/([\w-]+)$/))) {
      const o = db.orders.get(m[1]); return o ? json(res, 200, o) : json(res, 404, { error: 'order not found' });
    }
    json(res, 404, { error: 'not found' });
  } catch (e) { json(res, e.status || 500, { error: e.message }); }
}).listen(process.env.PORT || 4102, () => console.log('ShopStack http://localhost:' + (process.env.PORT || 4102)));

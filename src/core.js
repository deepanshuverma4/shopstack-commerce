// ShopStack core domain logic. In-memory store = mock data layer.
// Production mapping: PostgreSQL products/orders, Redis cart, Razorpay/Stripe
// checkout webhook instead of checkoutMock(), S3 product images.
import { randomUUID } from 'node:crypto';
const err = (status, message) => Object.assign(new Error(message), { status });

export function createDb() {
  return { products: new Map(), carts: new Map(), orders: new Map() };
}
export function addProduct(db, { name, category, price, stock = 0, rating = 0, description = '' }) {
  if (!name || !category || !(price >= 0)) throw err(400, 'name, category, price >= 0 required');
  const p = { id: randomUUID(), name, category, price, stock, rating, description };
  db.products.set(p.id, p);
  return p;
}
export function searchProducts(db, { q = '', category, minPrice, maxPrice, sort = 'name', page = 1, limit = 9 } = {}) {
  let rows = [...db.products.values()].filter(p =>
    p.name.toLowerCase().includes(q.toLowerCase()) &&
    (!category || p.category === category) &&
    (minPrice == null || p.price >= Number(minPrice)) &&
    (maxPrice == null || p.price <= Number(maxPrice)));
  const sorters = {
    name: (a, b) => a.name.localeCompare(b.name),
    price_asc: (a, b) => a.price - b.price,
    price_desc: (a, b) => b.price - a.price,
    rating: (a, b) => b.rating - a.rating,
  };
  rows.sort(sorters[sort] || sorters.name);
  const total = rows.length;
  return { data: rows.slice((page - 1) * limit, page * limit), total, page: Number(page), limit: Number(limit) };
}
export function getCart(db, cartId) {
  if (!db.carts.has(cartId)) db.carts.set(cartId, { id: cartId, items: new Map() });
  return db.carts.get(cartId);
}
export function cartView(db, cartId) {
  const cart = getCart(db, cartId);
  const items = [...cart.items.entries()].map(([productId, qty]) => {
    const p = db.products.get(productId);
    return { productId, name: p.name, price: p.price, qty, lineTotal: p.price * qty };
  });
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const shipping = subtotal === 0 || subtotal >= 999 ? 0 : 79;
  return { id: cartId, items, subtotal, shipping, total: subtotal + shipping };
}
export function addToCart(db, cartId, productId, qty = 1) {
  const p = db.products.get(productId);
  if (!p) throw err(404, 'product not found');
  if (qty < 1) throw err(400, 'qty must be >= 1');
  const cart = getCart(db, cartId);
  const next = (cart.items.get(productId) || 0) + qty;
  if (next > p.stock) throw err(409, `only ${p.stock} in stock`);
  cart.items.set(productId, next);
  return cartView(db, cartId);
}
export function checkoutMock(db, cartId, { customer, payment = 'mock_card' } = {}) {
  const view = cartView(db, cartId);
  if (!view.items.length) throw err(400, 'cart is empty');
  if (!customer?.name || !/.+@.+\..+/.test(customer.email || '')) throw err(400, 'customer name/email required');
  // Reserve stock only after validating every line (avoids partial orders).
  for (const i of view.items) {
    const p = db.products.get(i.productId);
    if (i.qty > p.stock) throw err(409, `${p.name} out of stock`);
  }
  for (const i of view.items) db.products.get(i.productId).stock -= i.qty;
  const order = {
    id: randomUUID(), customer, items: view.items, subtotal: view.subtotal,
    shipping: view.shipping, total: view.total, payment, status: 'paid_mock',
    fulfilment: 'processing', createdAt: new Date().toISOString(),
  };
  db.orders.set(order.id, order);
  db.carts.delete(cartId);
  return order;
}
export function adminStats(db) {
  const orders = [...db.orders.values()];
  return {
    products: db.products.size, orders: orders.length,
    revenue: orders.reduce((s, o) => s + o.total, 0),
    lowStock: [...db.products.values()].filter(p => p.stock <= 3).map(p => p.name),
  };
}
export function seed(db) {
  const rows = [
    ['Wireless Headphones', 'audio', 2999, 25, 4.6], ['Bluetooth Speaker', 'audio', 1999, 18, 4.4],
    ['Mechanical Keyboard', 'computing', 4499, 12, 4.8], ['USB-C Hub', 'computing', 1499, 40, 4.3],
    ['Running Shoes', 'fitness', 3499, 20, 4.5], ['Yoga Mat', 'fitness', 899, 50, 4.2],
    ['Ceramic Mug Set', 'home', 699, 60, 4.7], ['Desk Lamp', 'home', 1299, 15, 4.4],
    ['Smart Watch', 'wearables', 5999, 10, 4.6], ['Fitness Band', 'wearables', 1799, 2, 4.1],
    ['Laptop Stand', 'computing', 1199, 30, 4.5], ['Noise-Cancel Earbuds', 'audio', 2499, 22, 4.7],
  ];
  rows.forEach(([name, category, price, stock, rating]) =>
    addProduct(db, { name, category, price, stock, rating, description: `${name} — quality checked, 1-year warranty.` }));
  return db;
}

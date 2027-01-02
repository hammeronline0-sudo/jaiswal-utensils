import express from 'express';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import path from 'node:path';
import fs from 'node:fs';
import QRCode from 'qrcode';
import { fileURLToPath } from 'node:url';
import { db, nowIso } from './src/db.js';
import { cacheGet, cacheSet, cacheInvalidateProducts, cacheStats } from './src/cache.js';
import {
  config,
  publicConfig,
  googleEnabled,
  otpEnabled,
  razorpayEnabled,
  onlinePaymentEnabled,
  sendEmail,
  sendSmsOtp,
  razorpayCreateOrder,
  razorpayVerifyPaymentSignature,
  razorpayVerifyWebhook,
  upiLink,
  googleAuthUrl,
  googleExchangeCode,
  sha256,
  safeEqual,
} from './src/services.js';
import { streamInvoice, paymentLabel } from './src/invoice.js';
import {
  ORDER_STATUSES,
  STATUS_LABELS,
  PAYMENT_STATUSES,
  getSettings,
  publicSettings,
  ensureTemplates,
  notifyOwner,
  notifyCustomer,
  paymentLabelText,
  adjustStock,
  nextRefNo,
  audit,
  hashPassword,
  verifyPassword,
} from './src/store.js';
import { adminRouter } from './src/admin.js';
import { UPLOAD_DIR } from './src/uploads.js';
ensureTemplates();

function settingValue(key, fallback) {
  try { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key); return (r && r.value) ? r.value : fallback; } catch { return fallback; }
}
function upiVpa() { return settingValue('upi_vpa', config.upiVpa); }
function upiPayeeName() { return settingValue('upi_payee_name', config.upiName); }

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const SESSION_DAYS = 30;

// ---------- helpers ----------
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function isSecure(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function loadSession(req, res, create = true) {
  const cookies = parseCookies(req);
  let sid = cookies.ju_sid;
  if (sid) {
    const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
    if (s && new Date(s.expires_at).getTime() > Date.now()) {
      req.session = s;
      return s;
    }
  }
  if (!create) return null;
  sid = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('INSERT INTO sessions (id, customer_id, is_admin, expires_at) VALUES (?, NULL, 0, ?)').run(sid, expires); // admin fields stay NULL for customer sessions
  setCookie(res, 'ju_sid', sid, { maxAge: SESSION_DAYS * 86400, secure: isSecure(req) });
  req.session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
  return req.session;
}

function ownerKey(req, res) {
  const s = req.session || loadSession(req, res, true);
  return s.customer_id ? `u:${s.customer_id}` : `s:${s.id}`;
}

function getCustomer(req) {
  if (!req.session || !req.session.customer_id) return null;
  return db.prepare('SELECT id, name, email, phone, created_at FROM customers WHERE id = ?').get(req.session.customer_id) || null;
}


function logActivity(req, type, { productId = null, variantId = null, query = null, meta = null, qty = null, source = 'server', idempotencyKey = null } = {}) {
  try {
    const s = req.session;
    const customer = s && s.customer_id ? db.prepare('SELECT name, email, phone FROM customers WHERE id = ?').get(s.customer_id) : null;
    const eventId = crypto.randomUUID();
    const key = idempotencyKey || (s ? `${s.id || 'anon'}:${type}:${productId || ''}:${variantId || ''}:${Date.now()}` : null);
    // For idempotent critical events, caller should pass a stable idempotencyKey; otherwise dedup by event itself is not attempted.
    db.prepare(
      `INSERT INTO activity (event_id, session_id, customer_id, type, product_id, variant_id, query, meta, display_name, phone, email, qty, event_source, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(idempotency_key) DO NOTHING`
    ).run(
      eventId,
      s ? s.id : null,
      s ? s.customer_id : null,
      type,
      productId,
      variantId,
      query ? String(query).slice(0, 200) : null,
      meta ? JSON.stringify(meta).slice(0, 2000) : null,
      customer?.name || null,
      customer?.phone || null,
      customer?.email || null,
      qty,
      source,
      key,
      nowIso()
    );
  } catch {
    /* activity logging must never break a request */
  }
}

function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'item';
}

function uniqueSlug(base, table, ignoreId = null) {
  let slug = base;
  let n = 1;
  for (;;) {
    const row = db.prepare(`SELECT id FROM ${table} WHERE slug = ?`).get(slug);
    if (!row || (ignoreId && row.id === ignoreId)) return slug;
    n += 1;
    slug = `${base}-${n}`;
  }
}

function productOut(p, pre = null) {
  const variants = pre?.variants ?? db.prepare('SELECT id, label, price, mrp, stock, active, sku, image, cod_allowed, low_stock_limit FROM variants WHERE product_id = ? ORDER BY id').all(p.id);
  const activeVariants = variants.filter((v) => v.active);
  const cat = pre?.categories ? (p.category_id ? pre.categories.get(p.category_id) || null : null) : (p.category_id ? db.prepare('SELECT id, name, slug FROM categories WHERE id = ?').get(p.category_id) : null);
  let images = [];
  try {
    images = JSON.parse(p.images_json || '[]');
  } catch {
    images = [];
  }
  if (p.image && !images.includes(p.image)) images.unshift(p.image);
  const prices = activeVariants.map((v) => v.price);
  const rev = pre?.reviews ? (pre.reviews.get(p.id) || { c: 0, avg: 0 }) : db.prepare("SELECT COUNT(*) AS c, COALESCE(AVG(rating),0) AS avg FROM reviews WHERE product_id = ? AND status = 'approved'").get(p.id);
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    image: p.image,
    images,
    brand: p.brand || '',
    model: p.model || '',
    specifications: p.specifications || '',
    material: p.material || '',
    colour: p.colour || '',
    weight: p.weight || '',
    capacity: p.capacity || '',
    sku: p.sku || '',
    featured: !!p.featured,
    new_arrival: !!p.new_arrival,
    best_seller: !!p.best_seller,
    video_url: p.video_url || '',
    audio_url: p.audio_url || '',
    category: cat || null,
    delivery_charge: p.delivery_charge,
    cod_allowed: !!p.cod_allowed,
    active: !!p.active,
    price: prices.length ? Math.min(...prices) : null,
    mrp: activeVariants.length ? Math.max(...activeVariants.map((v) => v.mrp)) : null,
    rating: { count: rev.c, average: Math.round(rev.avg * 10) / 10 },
    variants: variants.map((v) => ({
      id: v.id,
      label: v.label,
      price: v.price,
      mrp: v.mrp,
      stock: v.stock,
      sku: v.sku || '',
      image: v.image || '',
      cod_allowed: v.cod_allowed === null || v.cod_allowed === undefined ? !!p.cod_allowed : !!v.cod_allowed,
      low_stock_limit: v.low_stock_limit ?? 2,
      active: !!v.active,
      low_stock: v.stock !== null && v.stock > 0 && v.stock <= (v.low_stock_limit ?? 2),
      in_stock: v.stock === null ? true : v.stock > 0,
    })),
  };
}

function validateAddress(a) {
  const errors = {};
  const name = String(a?.name || '').trim();
  const phone = String(a?.phone || '').trim();
  const pincode = String(a?.pincode || '').trim();
  const address = String(a?.address || '').trim();
  const city = String(a?.city || '').trim();
  if (name.length < 2) errors.name = 'Please enter your full name.';
  if (!/^[6-9][0-9]{9}$/.test(phone)) errors.phone = 'Please enter a 10 digit mobile number.';
  if (!/^[0-9]{6}$/.test(pincode)) errors.pincode = 'Please enter a 6 digit pincode.';
  if (address.length < 10) errors.address = 'Please enter your full address.';
  if (city.length < 2) errors.city = 'Please enter your city or village.';
  return { errors, clean: { name, phone, pincode, address, city } };
}

function couponOnAmount(c, amount) {
  let discount = c.type === 'percent' ? Math.floor((amount * c.value) / 100) : c.value;
  if (c.type === 'percent' && c.max_discount) discount = Math.min(discount, c.max_discount);
  return Math.min(discount, amount);
}

// items: optional cart items so product/category scoped coupons only apply to matching items.
function computeCoupon(code, subtotal, items = null) {
  if (!code) return { discount: 0, coupon: null, error: null };
  const c = db.prepare('SELECT * FROM coupons WHERE code = ?').get(String(code).trim().toUpperCase());
  if (!c || !c.active) return { discount: 0, coupon: null, error: 'Coupon code is not valid.' };
  if (c.starts_at && new Date(c.starts_at + (c.starts_at.length <= 10 ? 'T00:00:00' : '')).getTime() > Date.now()) {
    return { discount: 0, coupon: null, error: 'Coupon code is not active yet.' };
  }
  if (c.expires_at && new Date(c.expires_at + (c.expires_at.length <= 10 ? 'T23:59:59' : '')).getTime() < Date.now()) {
    return { discount: 0, coupon: null, error: 'Coupon code has expired.' };
  }
  if (c.usage_limit !== null && c.usage_limit !== undefined && c.used_count >= c.usage_limit) {
    return { discount: 0, coupon: null, error: 'This coupon has reached its usage limit.' };
  }
  if (subtotal < c.min_order) return { discount: 0, coupon: null, error: `Coupon needs a minimum order of Rs ${c.min_order}.` };
  if (c.scope === 'category' || c.scope === 'product') {
    if (!items) return { discount: 0, coupon: null, error: null };
    let eligible = 0;
    for (const it of items) {
      const p = db.prepare('SELECT category_id FROM products WHERE id = ?').get(it.product_id);
      if (c.scope === 'category' && p && p.category_id === c.scope_id) eligible += it.line_total;
      if (c.scope === 'product' && it.product_id === c.scope_id) eligible += it.line_total;
    }
    if (eligible <= 0) return { discount: 0, coupon: null, error: 'This coupon does not apply to the items in your cart.' };
    return { discount: couponOnAmount(c, eligible), coupon: c, error: null };
  }
  return { discount: couponOnAmount(c, subtotal), coupon: c, error: null };
}

function getCart(ownerKeyValue) {
  const rows = db
    .prepare(
      `SELECT ci.variant_id, ci.qty, v.label, v.price, v.mrp, v.stock, v.active AS variant_active, v.cod_allowed AS variant_cod_allowed, v.image AS variant_image,
              p.id AS product_id, p.name, p.slug, p.image, p.delivery_charge, p.cod_allowed, p.active AS product_active, p.archived AS product_archived, p.category_id
       FROM cart_items ci
       JOIN variants v ON v.id = ci.variant_id
       JOIN products p ON p.id = v.product_id
       WHERE ci.owner_key = ? ORDER BY ci.added_at, ci.variant_id`
    )
    .all(ownerKeyValue);

  const items = [];
  const removed = [];
  for (const r of rows) {
    if (!r.variant_active || !r.product_active || r.product_archived) {
      removed.push(r.variant_id);
      continue;
    }
    const inStock = r.stock === null ? true : r.stock >= r.qty;
    items.push({
      variant_id: r.variant_id,
      product_id: r.product_id,
      name: r.name,
      slug: r.slug,
      image: r.variant_image || r.image,
      label: r.label,
      price: r.price,
      mrp: r.mrp,
      qty: r.qty,
      stock: r.stock,
      in_stock: inStock,
      line_total: r.price * r.qty,
      delivery_charge: r.delivery_charge,
      category_id: r.category_id,
      cod_allowed: r.variant_cod_allowed === null || r.variant_cod_allowed === undefined ? !!r.cod_allowed : !!r.variant_cod_allowed,
    });
  }
  for (const id of removed) db.prepare('DELETE FROM cart_items WHERE owner_key = ? AND variant_id = ?').run(ownerKeyValue, id);

  const row = db.prepare('SELECT coupon_code FROM carts WHERE owner_key = ?').get(ownerKeyValue);
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const mrpTotal = items.reduce((s, i) => s + i.mrp * i.qty, 0);
  const cp = computeCoupon(row?.coupon_code, subtotal, items);
  if (row?.coupon_code && cp.error && subtotal > 0) {
    db.prepare('UPDATE carts SET coupon_code = NULL WHERE owner_key = ?').run(ownerKeyValue);
  }
  const discount = cp.error ? 0 : cp.discount;
  const settings = getSettings();
  const codLimit = Number(settings.cod_limit) || config.codLimit;
  const freeThreshold = settings.free_delivery_threshold ? Number(settings.free_delivery_threshold) : null;
  let delivery = items.length ? Math.max(...items.map((i) => i.delivery_charge ?? (Number(settings.delivery_fee) || 0))) : 0;
  if (items.length && freeThreshold && subtotal - discount >= freeThreshold) delivery = 0;
  const total = subtotal - discount + delivery;
  const count = items.reduce((s, i) => s + i.qty, 0);

  let codReason = null;
  if (items.length) {
    if (items.some((i) => !i.cod_allowed)) codReason = 'Cash on Delivery is not available for this product.';
    else if (total > codLimit) codReason = `Cash on Delivery is allowed only up to Rs ${codLimit.toLocaleString('en-IN')}.`;
  }
  const stockOk = items.every((i) => i.in_stock);

  return {
    items,
    count,
    subtotal,
    mrp_total: mrpTotal,
    savings: Math.max(0, mrpTotal - subtotal),
    coupon: cp.coupon && !cp.error ? { code: cp.coupon.code, type: cp.coupon.type, value: cp.coupon.value, online_only: !!cp.coupon.online_only } : null,
    coupon_error: cp.error,
    discount,
    delivery,
    total,
    cod: { eligible: items.length > 0 && !codReason, limit: codLimit, reason: codReason },
    free_delivery_threshold: freeThreshold,
    online_available: onlinePaymentEnabled(),
    stock_ok: stockOk,
  };
}

function mergeGuestCart(sessionId, customerId) {
  const guest = `s:${sessionId}`;
  const user = `u:${customerId}`;
  const items = db.prepare('SELECT variant_id, qty FROM cart_items WHERE owner_key = ?').all(guest);
  for (const it of items) {
    const v = db.prepare('SELECT stock FROM variants WHERE id = ?').get(it.variant_id);
    if (!v) continue;
    db.prepare(
      `INSERT INTO cart_items (owner_key, variant_id, qty) VALUES (?, ?, ?)
       ON CONFLICT(owner_key, variant_id) DO UPDATE SET qty = MIN(10, cart_items.qty + excluded.qty)`
    ).run(user, it.variant_id, it.qty);
  }
  db.prepare('DELETE FROM cart_items WHERE owner_key = ?').run(guest);
  const g = db.prepare('SELECT coupon_code FROM carts WHERE owner_key = ?').get(guest);
  if (g && g.coupon_code) db.prepare('UPDATE carts SET coupon_code = ? WHERE owner_key = ?').run(g.coupon_code, user);
  db.prepare('DELETE FROM carts WHERE owner_key = ?').run(guest);
}

function getOrder(orderNo) {
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  if (!order) return null;
  order.items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(order.id);
  order.events = db.prepare('SELECT status, note, created_at FROM order_events WHERE order_id = ? ORDER BY id').all(order.id);
  return order;
}

function canViewOrder(req, res, order, phoneParam) {
  const s = req.session || loadSession(req, res, false);
  if (s && s.is_admin) return true;
  if (s && s.customer_id && order.customer_id === s.customer_id) return true;
  if (s && !order.customer_id && order.guest_session && order.guest_session === s.id) return true;
  if (phoneParam && String(phoneParam).replace(/\D/g, '').slice(-10) === order.phone) return true;
  return false;
}

function normalizePhoneForWa(phone) {
  return `91${String(phone).replace(/\D/g, '').slice(-10)}`;
}

async function orderCreatedNotifications(order) {
  const payText = paymentLabelText(order);
  const link = config.publicUrl + '/order.html?order=' + encodeURIComponent(order.order_no);
  const itemsText = order.items.map((i) => i.qty + ' x ' + i.name + ' (' + i.variant_label + ')').join(', ');
  notifyOwner(
    order.payment_status === 'paid' ? 'payment_success' : 'new_order',
    order.payment_status === 'paid' ? 'New paid order ' + order.order_no : 'New order ' + order.order_no,
    order.contact_name + ' (+91 ' + order.phone + ') - ' + itemsText + ' - Rs ' + order.total + ' (' + payText + ')',
    '/admin#order/' + order.order_no
  );
  if (order.payment_method === 'cod') {
    await notifyCustomer(order, 'order_confirmed', { reason: '' });
    // Owner copy of the new order by email (only when an email sender is configured).
    if (config.resendKey && config.mailFrom) {
      const text = ['New order ' + order.order_no, order.contact_name + ' (+91 ' + order.phone + ')', order.address_line + ', ' + order.city + ' - ' + order.pincode, 'Items: ' + itemsText, 'Total: Rs ' + order.total + ' (' + payText + ')', 'Track: ' + link].join('\n');
      const result = await sendEmail({ to: config.ownerEmail, subject: 'New order ' + order.order_no + ' - Rs ' + order.total, text });
      db.prepare('INSERT INTO notifications (channel, to_address, subject, body, status, error, order_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run('email', config.ownerEmail, 'Owner copy: ' + order.order_no, text, result.status, result.error || null, order.id);
    }
  } else if (order.payment_status === 'paid') {
    await notifyCustomer(order, 'payment_received', { reason: '' });
  }
  // Pending online payments are not sent a confirmed message until payment or owner confirmation.
}

function createOrderRecord({ order, items, session }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const year = new Date().getFullYear();
    const prefix = `JU-${year}-`;
    const last = db.prepare('SELECT order_no FROM orders WHERE order_no LIKE ? ORDER BY order_no DESC LIMIT 1').get(prefix + '%');
    const lastSeq = last ? Number(last.order_no.slice(prefix.length)) : 0;
    const orderNo = prefix + String(lastSeq + 1).padStart(6, '0');

    const info = db
      .prepare(
        `INSERT INTO orders (order_no, customer_id, guest_session, contact_name, phone, alt_phone, email, pincode, address_line, landmark, city, customer_note,
          subtotal, mrp_total, discount, delivery, total, coupon_code, payment_method, payment_status, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        orderNo,
        order.customer_id,
        session.customer_id ? null : session.id,
        order.contact_name,
        order.phone,
        order.alt_phone || '',
        order.email || '',
        order.pincode,
        order.address_line,
        order.landmark || '',
        order.city,
        order.customer_note || '',
        order.subtotal,
        order.mrp_total,
        order.discount,
        order.delivery,
        order.total,
        order.coupon_code,
        order.payment_method,
        order.payment_status,
        order.status
      );
    const orderId = Number(info.lastInsertRowid);
    const insItem = db.prepare(
      'INSERT INTO order_items (order_id, product_id, variant_id, name, variant_label, price, mrp, qty, cod_allowed, sku) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (const it of items) {
      const v = db.prepare('SELECT stock, sku FROM variants WHERE id = ?').get(it.variant_id);
      insItem.run(orderId, it.product_id, it.variant_id, it.name, it.label, it.price, it.mrp, it.qty, it.cod_allowed ? 1 : 0, v?.sku || '');
      if (v && v.stock !== null) {
        // Guarded update: prevents selling the last unit twice.
        const r = db.prepare('UPDATE variants SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL AND stock >= ?').run(it.qty, it.variant_id, it.qty);
        if (r.changes === 0) throw new Error('Stock changed. Please try again.');
        db.prepare("INSERT INTO stock_adjustments (variant_id, delta, type, reason, order_id, created_at) VALUES (?, ?, 'sale', ?, ?, ?)").run(
          it.variant_id,
          -it.qty,
          'Order ' + orderNo,
          orderId,
          nowIso()
        );
      }
    }
    if (order.coupon_code) db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').run(order.coupon_code);
    db.prepare('INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)').run(
      orderId,
      order.status,
      order.status === 'payment_pending' ? 'Order created. Waiting for payment.' : 'Order placed. Waiting for confirmation.',
      nowIso()
    );
    db.exec('COMMIT');
    return orderNo;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function orderOut(order) {
  const out = { ...order };
  out.payment_label = paymentLabel(order);
  out.customer_email = null;
  if (order.customer_id) {
    const c = db.prepare('SELECT email FROM customers WHERE id = ?').get(order.customer_id);
    out.customer_email = c?.email || null;
  }
  return out;
}

// ---------- compression (Brotli / gzip) ----------
app.use((req, res, next) => {
  // Compression temporarily disabled: the streaming implementation produced empty bodies.
  return next();
  const accept = String(req.headers['accept-encoding'] || '');
  let enc = null;
  if (/\bbr\b/.test(accept)) enc = 'br';
  else if (/\bgzip\b/.test(accept)) enc = 'gzip';
  if (!enc) return next();
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  let stream = null;
  let started = false;
  let ended = false;
  function start() {
    if (started) return;
    started = true;
    const ct = String(res.getHeader('Content-Type') || '');
    const compressible = /text|json|javascript|xml|svg|css|html|font/.test(ct);
    if (!compressible || res.statusCode === 204 || res.statusCode === 304) {
      stream = null;
      return;
    }
    res.setHeader('Content-Encoding', enc);
    res.removeHeader('Content-Length');
    res.setHeader('Vary', 'Accept-Encoding');
    stream = enc === 'br' ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : zlib.createGzip({ level: 6 });
    stream.on('data', (chunk) => origWrite(chunk));
    stream.on('error', (e) => { console.error('comp stream err', e); try { origEnd(); } catch {} });
  }
  res.write = function (chunk, encoding2, cb) {
    if (!started) start();
    if (stream) return stream.write(chunk, encoding2, cb);
    return origWrite(chunk, encoding2, cb);
  };
  res.end = function (chunk, encoding2, cb) {
    if (!started) start();
    if (stream) {
      const done = () => { if (!ended) { ended = true; origEnd(); } };
      stream.on('end', done);
      stream.on('finish', done);
      if (chunk) stream.end(chunk, encoding2, cb);
      else stream.end();
      return res;
    }
    return origEnd(chunk, encoding2, cb);
  };
  next();
});

// ---------- security headers ----------
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  if (proto === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const csp = "default-src 'self'; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com; frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
  res.setHeader('Content-Security-Policy', csp);
  loadSession(req, res, false);
  next();
});

// Razorpay webhook needs the raw body, so it is mounted before express.json().
app.post('/api/webhooks/razorpay', express.raw({ type: '*/*', limit: '200kb' }), (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!razorpayVerifyWebhook(raw, signature)) {
    return res.status(400).json({ error: 'Invalid webhook signature.' });
  }
  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON.' });
  }
  const entity = event?.payload?.payment?.entity;
  const rpOrderId = entity?.order_id;
  const orderNo = entity?.notes?.order_no;
  const order = rpOrderId
    ? db.prepare('SELECT * FROM orders WHERE razorpay_order_id = ?').get(rpOrderId)
    : orderNo
      ? db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo)
      : null;
  if (!order) {
    // Acknowledge unknown orders so Razorpay does not keep retrying.
    return res.json({ received: true });
  }
  if (event.event === 'payment.captured' || event.event === 'order.paid') {
    if (order.payment_status !== 'paid') {
      db.prepare("UPDATE orders SET payment_status = 'paid', razorpay_payment_id = COALESCE(?, razorpay_payment_id), status = CASE WHEN status = 'payment_pending' THEN 'placed' ELSE status END, updated_at = ? WHERE id = ?").run(
        entity?.id || null,
        nowIso(),
        order.id
      );
      db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(order.id, 'paid', `Payment received (Razorpay ${entity?.id || ''})`.trim());
    }
  } else if (event.event === 'payment.failed') {
    if (order.payment_status === 'pending') {
      db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
      db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(order.id, 'payment_failed', 'Online payment failed');
    }
  }
  res.json({ received: true });
});

app.use(express.json({ limit: '100kb' }));

// ---------- rate limiting ----------
const ipOf = (req) => req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'anon';
app.use('/api/auth', rateLimitMiddleware((req) => 'auth:' + ipOf(req), 20, 15 * 60 * 1000));
app.use('/api/checkout', rateLimitMiddleware((req) => 'checkout:' + ipOf(req), 30, 15 * 60 * 1000));
app.use('/api/cart', rateLimitMiddleware((req) => 'cart:' + ipOf(req), 120, 60 * 1000));
app.use('/api/feedback', rateLimitMiddleware((req) => 'fb:' + ipOf(req), 10, 60 * 60 * 1000));
app.use('/api/support', rateLimitMiddleware((req) => 'sup:' + ipOf(req), 10, 60 * 60 * 1000));

// ---------- health checks ----------
app.get('/api/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', cache: cacheStats ? cacheStats() : undefined, time: new Date().toISOString() });
  } catch (e) {
    res.status(503).json({ status: 'error', error: 'database unavailable' });
  }
});

// ---------- public config & catalogue ----------
app.get('/api/config', (req, res) => {
  const cached = cacheGet('config:public');
  if (cached) return res.json(cached);
  const cfg = publicConfig();
  const shop = publicSettings();
  // Settings saved by the owner override the defaults and env values.
  cfg.codLimit = shop.codLimit;
  cfg.online.razorpay = razorpayEnabled();
  cfg.online.upiQr = Boolean(upiVpa());
  const payload = { ...cfg, shop, paymentsAllowed: { cod: true, online: cfg.online.razorpay, upi: cfg.online.upiQr } };
  cacheSet('config:public', payload, 30000);
  res.json(payload);
});

app.get('/api/categories', (req, res) => {
  const ck = 'categories:all';
  const cached = cacheGet(ck);
  if (cached) return res.json(cached);
  const rows = db.prepare('SELECT id, name, slug FROM categories ORDER BY name').all();
  cacheSet(ck, rows, 300000);
  res.json(rows);
});

app.get('/api/products', (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '').trim();
  const sort = String(req.query.sort || '').trim();
  const inStockOnly = req.query.in_stock === '1';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(0, Number(req.query.limit) || 0));
  const cacheKey = `products:list:${q}|${category}|${sort}|${inStockOnly}|${page}|${limit}`;
  const cached = cacheGet(cacheKey);
  if (cached) return res.json(cached);

  // Server-side filtering to avoid loading everything then filtering in JS.
  let sql = 'SELECT * FROM products WHERE active = 1 AND archived = 0';
  const p2 = [];
  if (category) {
    const cat = db.prepare('SELECT id FROM categories WHERE slug = ?').get(category);
    if (!cat) { res.json([]); return; }
    sql += ' AND category_id = ?';
    p2.push(cat.id);
  }
  if (q) {
    const needle = `%${q.toLowerCase()}%`;
    sql += ' AND (LOWER(name) LIKE ? OR LOWER(description) LIKE ? OR LOWER(brand) LIKE ? OR LOWER(model) LIKE ? OR LOWER(capacity) LIKE ? OR LOWER(sku) LIKE ? OR category_id IN (SELECT id FROM categories WHERE LOWER(name) LIKE ?))';
    p2.push(needle, needle, needle, needle, needle, needle, needle);
    logActivity(req, 'search', { query: q.slice(0, 100) });
  }
  sql += ' ORDER BY id';
  let rows = db.prepare(sql).all(...p2);

  // Batch-load related data to avoid N+1 queries (one query each instead of per product).
  const pre = { variants: new Map(), categories: new Map(), reviews: new Map() };
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    const ph = ids.map(() => '?').join(',');
    for (const v of db.prepare(`SELECT id, product_id, label, price, mrp, stock, active, sku, image, cod_allowed, low_stock_limit FROM variants WHERE product_id IN (${ph}) ORDER BY id`).all(...ids)) {
      if (!pre.variants.has(v.product_id)) pre.variants.set(v.product_id, []);
      pre.variants.get(v.product_id).push(v);
    }
    const cats = db.prepare('SELECT id, name, slug FROM categories').all();
    for (const c of cats) pre.categories.set(c.id, c);
    for (const r of db.prepare(`SELECT product_id, COUNT(*) AS c, COALESCE(AVG(rating),0) AS avg FROM reviews WHERE status = 'approved' AND product_id IN (${ph}) GROUP BY product_id`).all(...ids)) {
      pre.reviews.set(r.product_id, { c: r.c, avg: r.avg });
    }
  }
  const preFor = (pid) => ({
    variants: pre.variants.get(pid) || [],
    categories: pre.categories,
    reviews: pre.reviews,
  });

  let out = rows.map((p) => productOut(p, preFor(p.id))).filter((p) => p.variants.some((v) => v.active));
  if (inStockOnly) out = out.filter((p) => p.variants.some((v) => v.active && v.in_stock));
  if (sort === 'price_asc') out.sort((a, b) => (a.price || 0) - (b.price || 0));
  else if (sort === 'price_desc') out.sort((a, b) => (b.price || 0) - (a.price || 0));
  else if (sort === 'name') out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  else if (sort === 'newest') out.sort((a, b) => b.id - a.id);

  // Optional pagination. When limit is provided, return a paginated envelope; otherwise return array (back-compat).
  if (limit > 0) {
    const total = out.length;
    const start = (page - 1) * limit;
    const items = out.slice(start, start + limit);
    const payload = { items, total, page, limit, pages: Math.ceil(total / limit) };
    cacheSet(cacheKey, payload, 30000);
    return res.json(payload);
  }
  cacheSet(cacheKey, out, 30000);
  res.json(out);
});

app.get('/api/products/:id', (req, res) => {
  const id = Number(req.params.id);
  const ck = `product:${id}`;
  const cached = cacheGet(ck);
  if (cached) { logActivity(req, 'product_view', { productId: id }); return res.json(cached); }
  const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(id);
  if (!p) return res.status(404).json({ error: 'Product not found.' });
  const out = productOut(p);
  cacheSet(ck, out, 60000);
  logActivity(req, 'product_view', { productId: p.id });
  res.json(out);
});

// ---------- traffic (first-party page views) ----------
function trafficSource(referrer) {
  const ref = String(referrer || '').trim();
  if (!ref) return 'Direct';
  let host = '';
  try {
    host = new URL(ref).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'Direct';
  }
  if (!host || host === 'jaiswalutensils.store') return 'Direct';
  if (/(^|\.)instagram\.com$/.test(host)) return 'Instagram';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(host)) return 'Facebook';
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'YouTube';
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return 'Google';
  if (/(^|\.)(whatsapp\.com|wa\.me)$/.test(host)) return 'WhatsApp';
  return host;
}

app.use('/api/track', rateLimitMiddleware((req) => 'track:' + ipOf(req), 120, 60 * 1000));

app.post('/api/track', (req, res) => {
  try {
    const pagePath = String(req.body?.path || '/').slice(0, 200) || '/';
    const referrer = String(req.body?.referrer || '').slice(0, 500);
    const visitor = String(req.body?.visitor || '').slice(0, 64) || null;
    db.prepare('INSERT INTO page_views (visitor_id, path, referrer, source, created_at) VALUES (?, ?, ?, ?, ?)').run(
      visitor,
      pagePath,
      referrer || null,
      trafficSource(referrer),
      nowIso()
    );
  } catch {
    /* tracking must never break a page */
  }
  res.status(204).end();
});

// ---------- cart ----------
app.get('/api/cart', (req, res) => {
  res.json(getCart(ownerKey(req, res)));
});

app.post('/api/cart/items', (req, res) => {
  const key = ownerKey(req, res);
  const variantId = Number(req.body?.variant_id);
  const qty = Number(req.body?.qty ?? 1);
  if (!Number.isInteger(variantId) || !Number.isInteger(qty) || qty < 1 || qty > 10) {
    return res.status(400).json({ error: 'Please choose a quantity between 1 and 10.' });
  }
  const v = db
    .prepare('SELECT v.*, p.active AS p_active, p.cod_allowed FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?')
    .get(variantId);
  if (!v || !v.active || !v.p_active) return res.status(404).json({ error: 'Product is not available.' });
  if (v.stock !== null && v.stock <= 0) return res.status(409).json({ error: 'This item is out of stock.' });

  db.prepare('INSERT INTO carts (owner_key, updated_at) VALUES (?, ?) ON CONFLICT(owner_key) DO UPDATE SET updated_at = excluded.updated_at').run(key, nowIso());
  if (req.body?.buy_now) {
    db.prepare('DELETE FROM cart_items WHERE owner_key = ?').run(key);
  } else {
    const old = db.prepare('SELECT qty FROM cart_items WHERE owner_key = ? AND variant_id = ?').get(key, variantId);
    if (old) {
      const mergedQty = Math.min(10, old.qty + qty);
      if (v.stock !== null && mergedQty > v.stock) return res.status(409).json({ error: `Only ${v.stock} left in stock.` });
      db.prepare('UPDATE cart_items SET qty = ? WHERE owner_key = ? AND variant_id = ?').run(mergedQty, key, variantId);
      logActivity(req, 'add_to_cart', { productId: v.product_id, variantId, meta: { qty } });
      return res.json(getCart(key));
    }
  }
  db.prepare(
    `INSERT INTO cart_items (owner_key, variant_id, qty) VALUES (?, ?, ?)
     ON CONFLICT(owner_key, variant_id) DO UPDATE SET qty = excluded.qty`
  ).run(key, variantId, qty);
  logActivity(req, req.body?.buy_now ? 'buy_now' : 'add_to_cart', { productId: v.product_id, variantId, meta: { qty } });
  res.json(getCart(key));
});

app.patch('/api/cart/items/:variantId', (req, res) => {
  const key = ownerKey(req, res);
  const variantId = Number(req.params.variantId);
  const qty = Number(req.body?.qty);
  if (!Number.isInteger(qty) || qty < 0 || qty > 10) return res.status(400).json({ error: 'Quantity must be between 0 and 10.' });
  if (qty === 0) {
    const old = db.prepare('SELECT v.product_id FROM cart_items ci JOIN variants v ON v.id = ci.variant_id WHERE ci.owner_key = ? AND ci.variant_id = ?').get(key, variantId);
    db.prepare('DELETE FROM cart_items WHERE owner_key = ? AND variant_id = ?').run(key, variantId);
    if (old) logActivity(req, 'remove_from_cart', { productId: old.product_id, variantId });
    return res.json(getCart(key));
  }
  const v = db.prepare('SELECT stock FROM variants WHERE id = ?').get(variantId);
  if (!v) return res.status(404).json({ error: 'Product is not available.' });
  if (v.stock !== null && qty > v.stock) return res.status(409).json({ error: `Only ${v.stock} left in stock.` });
  db.prepare('UPDATE cart_items SET qty = ? WHERE owner_key = ? AND variant_id = ?').run(qty, key, variantId);
  res.json(getCart(key));
});

app.delete('/api/cart/items/:variantId', (req, res) => {
  const key = ownerKey(req, res);
  const variantId = Number(req.params.variantId);
  const old = db.prepare('SELECT v.product_id FROM cart_items ci JOIN variants v ON v.id = ci.variant_id WHERE ci.owner_key = ? AND ci.variant_id = ?').get(key, variantId);
  db.prepare('DELETE FROM cart_items WHERE owner_key = ? AND variant_id = ?').run(key, variantId);
  if (old) logActivity(req, 'remove_from_cart', { productId: old.product_id, variantId });
  res.json(getCart(key));
});

app.post('/api/cart/coupon', (req, res) => {
  const key = ownerKey(req, res);
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'Please enter a coupon code.' });
  const cart = getCart(key);
  const cp = computeCoupon(code, cart.subtotal, cart.items);
  if (cp.error) return res.status(400).json({ error: cp.error, cart });
  db.prepare('INSERT INTO carts (owner_key, coupon_code, updated_at) VALUES (?, ?, ?) ON CONFLICT(owner_key) DO UPDATE SET coupon_code = excluded.coupon_code, updated_at = excluded.updated_at').run(key, code, nowIso());
  res.json(getCart(key));
});

app.delete('/api/cart/coupon', (req, res) => {
  const key = ownerKey(req, res);
  db.prepare('UPDATE carts SET coupon_code = NULL, updated_at = ? WHERE owner_key = ?').run(nowIso(), key);
  res.json(getCart(key));
});

app.get('/api/coupons/available', (req, res) => {
  const now = nowIso();
  const rows = db
    .prepare(
      "SELECT code, type, value, min_order, scope, expires_at, starts_at, usage_limit, used_count, online_only FROM coupons WHERE active = 1 AND show_on_site = 1"
    )
    .all();
  const out = rows.filter((c) => {
    if (c.starts_at && c.starts_at > now) return false;
    if (c.expires_at && c.expires_at < now) return false;
    if (c.usage_limit != null && c.used_count >= c.usage_limit) return false;
    return true;
  });
  res.json(out);
});

// ---------- auth ----------
app.get('/api/auth/me', (req, res) => {
  const customer = getCustomer(req);
  const isAdmin = !!(req.session && req.session.is_admin);
  res.json({ customer, isAdmin, config: publicConfig() });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.session) db.prepare('UPDATE sessions SET customer_id = NULL, is_admin = 0, admin_user_id = NULL, admin_role = NULL WHERE id = ?').run(req.session.id);
  res.json({ ok: true });
});

app.get('/api/auth/google/start', (req, res) => {
  if (!googleEnabled()) {
    return res.redirect('/account.html?auth_error=' + encodeURIComponent('Google Sign-In is not set up yet. The owner must add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.'));
  }
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, 'ju_oauth_state', state, { maxAge: 600, secure: isSecure(req) });
  res.redirect(googleAuthUrl(state));
});

app.get('/api/auth/google/callback', async (req, res) => {
  const fail = (msg) => res.redirect('/account.html?auth_error=' + encodeURIComponent(msg));
  try {
    if (!googleEnabled()) return fail('Google Sign-In is not set up yet.');
    const cookies = parseCookies(req);
    if (!req.query.code || !req.query.state || !cookies.ju_oauth_state || cookies.ju_oauth_state !== req.query.state) {
      return fail('Google sign-in could not be verified. Please try again.');
    }
    const profile = await googleExchangeCode(String(req.query.code));
    let customer = profile.googleId ? db.prepare('SELECT * FROM customers WHERE google_id = ?').get(profile.googleId) : null;
    if (!customer && profile.email) customer = db.prepare('SELECT * FROM customers WHERE email = ?').get(profile.email);
    if (customer) {
      db.prepare('UPDATE customers SET google_id = COALESCE(google_id, ?), name = COALESCE(?, name), email = COALESCE(email, ?) WHERE id = ?').run(
        profile.googleId,
        profile.name,
        profile.email,
        customer.id
      );
    } else {
      const info = db.prepare('INSERT INTO customers (name, email, google_id) VALUES (?, ?, ?)').run(profile.name, profile.email, profile.googleId);
      customer = { id: Number(info.lastInsertRowid) };
    }
    const session = loadSession(req, res, true);
    mergeGuestCart(session.id, customer.id);
    db.prepare('UPDATE sessions SET customer_id = ? WHERE id = ?').run(customer.id, session.id);
    if (req.session) req.session.customer_id = customer.id;
    logActivity(req, customer ? 'login' : 'registration', { meta: { method: 'google', email: profile.email }, idempotencyKey: `login:google:${customer.id}:${new Date().toISOString().slice(0,13)}` });
    res.redirect('/account.html?login=google');
  } catch (err) {
    fail('Google sign-in failed: ' + String(err.message || err).slice(0, 160));
  }
});

const OTP_TTL_MIN = 5;
app.post('/api/auth/otp/request', async (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-10);
  if (!/^[6-9][0-9]{9}$/.test(phone)) return res.status(400).json({ error: 'Please enter a 10 digit mobile number.' });
  if (!otpEnabled()) {
    return res.status(503).json({ error: 'Mobile OTP login is not set up yet. The owner must set SMS_PROVIDER and the provider API key.' });
  }
  const recent = db.prepare("SELECT COUNT(*) AS c FROM otp_codes WHERE phone = ? AND created_at > datetime('now', '-60 seconds')").get(phone);
  if (recent.c >= 1) return res.status(429).json({ error: 'Please wait a minute before asking for another OTP.' });
  const hourly = db.prepare("SELECT COUNT(*) AS c FROM otp_codes WHERE phone = ? AND created_at > datetime('now', '-1 hour')").get(phone);
  if (hourly.c >= 5) return res.status(429).json({ error: 'Too many OTP requests. Please try again later.' });

  const code = String(crypto.randomInt(100000, 1000000));
  const expires = new Date(Date.now() + OTP_TTL_MIN * 60000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES (?, ?, ?)').run(phone, sha256(`${phone}:${code}:${config.otpSecret}`), expires);
  const result = await sendSmsOtp(phone, code);
  if (result.status !== 'sent') {
    db.prepare('DELETE FROM otp_codes WHERE phone = ? AND code_hash = ?').run(phone, sha256(`${phone}:${code}:${config.otpSecret}`));
    return res.status(502).json({ error: 'Could not send the OTP right now. Please try again or call us.' });
  }
  res.json({ ok: true, message: `OTP sent to +91 ${phone}. It is valid for ${OTP_TTL_MIN} minutes.` });
});

app.post('/api/auth/otp/verify', (req, res) => {
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-10);
  const code = String(req.body?.code || '').trim();
  if (!/^[6-9][0-9]{9}$/.test(phone)) return res.status(400).json({ error: 'Please enter a 10 digit mobile number.' });
  if (!/^[0-9]{6}$/.test(code)) return res.status(400).json({ error: 'Please enter the 6 digit OTP.' });
  const otp = db.prepare('SELECT * FROM otp_codes WHERE phone = ? ORDER BY id DESC LIMIT 1').get(phone);
  if (!otp) return res.status(400).json({ error: 'Please request a new OTP.' });
  if (new Date(otp.expires_at + 'Z').getTime() < Date.now()) {
    db.prepare('DELETE FROM otp_codes WHERE id = ?').run(otp.id);
    return res.status(400).json({ error: 'OTP has expired. Please request a new one.' });
  }
  if (otp.attempts >= 5) {
    db.prepare('DELETE FROM otp_codes WHERE id = ?').run(otp.id);
    return res.status(429).json({ error: 'Too many wrong tries. Please request a new OTP.' });
  }
  const expected = sha256(`${phone}:${code}:${config.otpSecret}`);
  if (!safeEqual(expected, otp.code_hash)) {
    db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').run(otp.id);
    return res.status(400).json({ error: 'The OTP is not correct. Please check and try again.' });
  }
  db.prepare('DELETE FROM otp_codes WHERE phone = ?').run(phone);
  let customer = db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone);
  if (!customer) {
    const info = db.prepare('INSERT INTO customers (phone) VALUES (?)').run(phone);
    customer = { id: Number(info.lastInsertRowid), phone };
  }
  const session = loadSession(req, res, true);
  mergeGuestCart(session.id, customer.id);
  db.prepare('UPDATE sessions SET customer_id = ? WHERE id = ?').run(customer.id, session.id);
  if (req.session) req.session.customer_id = customer.id;
  const isNew = !customer.name && !customer.email;
  logActivity(req, isNew ? 'registration' : 'login', { meta: { method: 'otp', phone }, idempotencyKey: `login:otp:${customer.id}:${new Date().toISOString().slice(0,13)}` });
  res.json({ ok: true, customer: getCustomer({ session: { ...session, customer_id: customer.id } }) });
});

// ---------- account ----------
function requireCustomer(req, res, next) {
  loadSession(req, res, false);
  if (!req.session || !req.session.customer_id) return res.status(401).json({ error: 'Please log in to continue.' });
  next();
}

app.get('/api/account/addresses', requireCustomer, (req, res) => {
  res.json(db.prepare('SELECT * FROM addresses WHERE customer_id = ? ORDER BY id DESC').all(req.session.customer_id));
});

app.post('/api/account/addresses', requireCustomer, (req, res) => {
  const { errors, clean } = validateAddress(req.body);
  if (Object.keys(errors).length) return res.status(400).json({ error: 'Please check the address fields.', errors });
  const label = String(req.body?.label || 'Home').trim().slice(0, 30) || 'Home';
  const info = db
    .prepare('INSERT INTO addresses (customer_id, label, name, phone, pincode, address_line, city) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.session.customer_id, label, clean.name, clean.phone, clean.pincode, clean.address, clean.city);
  res.status(201).json(db.prepare('SELECT * FROM addresses WHERE id = ?').get(Number(info.lastInsertRowid)));
});

app.delete('/api/account/addresses/:id', requireCustomer, (req, res) => {
  db.prepare('DELETE FROM addresses WHERE id = ? AND customer_id = ?').run(Number(req.params.id), req.session.customer_id);
  res.json({ ok: true });
});

app.get('/api/account/orders', requireCustomer, (req, res) => {
  const orders = db
    .prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC')
    .all(req.session.customer_id)
    .map((o) => ({ ...orderOut(o), items: db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id) }));
  res.json(orders);
});

app.get('/api/account/activity', requireCustomer, (req, res) => {
  res.json(db.prepare('SELECT type, product_id, variant_id, query, created_at FROM activity WHERE customer_id = ? ORDER BY id DESC LIMIT 50').all(req.session.customer_id));
});

app.post('/api/activity', (req, res) => {
  const type = String(req.body?.type || '');
  if (!['cart_view', 'checkout_start', 'checkout_view'].includes(type)) return res.status(400).json({ error: 'Unknown activity type.' });
  if (type === 'checkout_view') type = 'checkout_start';
  loadSession(req, res, true);
  logActivity(req, type);
  res.json({ ok: true });
});

// ---------- checkout & payments ----------
app.post('/api/checkout', async (req, res) => {
  loadSession(req, res, true);
  if (!rateLimit('checkout:' + (req.ip || 'anon'), 10, 3600000)) return res.status(429).json({ error: 'Too many orders. Please try again later.' });
  const key = ownerKey(req, res);
  const cart = getCart(key);
  if (!cart.items.length) return res.status(400).json({ error: 'Your cart is empty.' });
  if (!cart.stock_ok) return res.status(409).json({ error: 'Some items are out of stock. Please update your cart.', cart });

  const { errors, clean } = validateAddress(req.body?.address);
  if (Object.keys(errors).length) return res.status(400).json({ error: 'Please check the delivery details.', errors });

  const method = String(req.body?.payment_method || '');
  if (!['cod', 'online', 'upi'].includes(method)) return res.status(400).json({ error: 'Please choose a payment method.' });

  const customer = getCustomer(req);
  if (method === 'cod') {
    if (cart.coupon && cart.coupon.online_only) {
      return res.status(400).json({ error: `Coupon ${cart.coupon.code} is only for online payment. Please pay online or remove the coupon.` });
    }
    if (!cart.cod.eligible) {
      return res.status(400).json({ error: cart.cod.reason || 'Cash on Delivery is not available for this order.' });
    }
  } else if (method === 'online') {
    if (!razorpayEnabled()) return res.status(503).json({ error: 'Online payment is not set up yet. Please choose Cash on Delivery or call us.' });
  } else if (method === 'upi') {
    if (!upiVpa()) return res.status(503).json({ error: 'UPI QR payment is not set up yet. Please choose Cash on Delivery or call us.' });
  }

  // Save address for logged-in customers when asked
  if (req.body?.save_address && customer) {
    const exists = db
      .prepare('SELECT id FROM addresses WHERE customer_id = ? AND phone = ? AND pincode = ? AND address_line = ? AND city = ?')
      .get(customer.id, clean.phone, clean.pincode, clean.address, clean.city);
    if (!exists) {
      db.prepare('INSERT INTO addresses (customer_id, label, name, phone, pincode, address_line, city) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        customer.id,
        'Home',
        clean.name,
        clean.phone,
        clean.pincode,
        clean.address,
        clean.city
      );
    }
  }

  const paymentStatus = method === 'cod' ? 'cod' : 'pending';
  const status = method === 'cod' ? 'placed' : 'payment_pending';
  let orderNo;
  try {
    orderNo = createOrderRecord({
      order: {
        customer_id: customer ? customer.id : null,
        contact_name: clean.name,
        phone: clean.phone,
        alt_phone: String(req.body?.alt_phone || '').replace(/\D/g, '').slice(-10),
        email: String(req.body?.email || '').trim().slice(0, 120),
        pincode: clean.pincode,
        address_line: clean.address,
        landmark: String(req.body?.landmark || '').trim().slice(0, 120),
        city: clean.city,
        customer_note: String(req.body?.customer_note || '').trim().slice(0, 300),
        subtotal: cart.subtotal,
        mrp_total: cart.mrp_total,
        discount: cart.discount,
        delivery: cart.delivery,
        total: cart.total,
        coupon_code: cart.coupon ? cart.coupon.code : null,
        payment_method: method,
        payment_status: paymentStatus,
        status,
      },
      items: cart.items,
      session: req.session,
    });
  } catch (err) {
    console.error('checkout failed', err);
    return res.status(500).json({ error: 'Could not place the order. Please try again.' });
  }

  // Clear the cart after the order is safely stored
  db.prepare('DELETE FROM cart_items WHERE owner_key = ?').run(key);
  db.prepare('UPDATE carts SET coupon_code = NULL WHERE owner_key = ?').run(key);
  cacheInvalidateProducts();
  const order = getOrder(orderNo);
  logActivity(req, 'order_completed', { meta: { order_no: orderNo, payment_method: method, total: order.total }, orderId: order.id });

  if (method === 'cod') {
    await orderCreatedNotifications(order);
    return res.status(201).json({ order: orderOut(order), next: 'success' });
  }

  if (method === 'online') {
    try {
      const rp = await razorpayCreateOrder({
        amountPaise: order.total * 100,
        receipt: order.order_no,
        notes: { order_no: order.order_no },
      });
      db.prepare('UPDATE orders SET razorpay_order_id = ?, updated_at = ? WHERE id = ?').run(rp.id, nowIso(), order.id);
      return res.status(201).json({
        order: orderOut(getOrder(orderNo)),
        next: 'razorpay',
        razorpay: {
          key_id: config.razorpayKeyId,
          amount: rp.amount,
          currency: rp.currency || 'INR',
          order_id: rp.id,
          name: 'Jaiswal Utensils',
          description: `Order ${order.order_no}`,
          prefill: { name: order.contact_name, contact: order.phone, email: customer?.email || '' },
        },
      });
    } catch (err) {
      db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
      db.prepare('INSERT INTO order_events (order_id, status, note) VALUES (?, ?, ?)').run(order.id, 'payment_failed', 'Could not start online payment');
      return res.status(502).json({ error: 'Could not start online payment. Please try again or choose Cash on Delivery.', order_no: order.order_no });
    }
  }

  // UPI QR: order stays payment pending until the owner confirms the payment in the admin panel.
  const link = upiLink({ amount: order.total, note: `Order ${order.order_no}`, refId: order.order_no, vpa: upiVpa(), payeeName: upiPayeeName() });
  const qr = await QRCode.toDataURL(link, { width: 280, margin: 1 });
  await orderCreatedNotifications(order);
  return res.status(201).json({
    order: orderOut(getOrder(orderNo)),
    next: 'upi',
    upi: { link, qr_data_url: qr, vpa: upiVpa(), note: 'Pay with any UPI app. Your order is confirmed after the shop verifies the payment.' },
  });
});

app.post('/api/payments/razorpay/verify', async (req, res) => {
  const orderNo = String(req.body?.order_no || '');
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (order.payment_method !== 'online' || !order.razorpay_order_id) return res.status(400).json({ error: 'This order has no online payment.' });
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (razorpay_order_id !== order.razorpay_order_id) return res.status(400).json({ error: 'Payment does not match this order.' });
  if (!razorpayVerifyPaymentSignature({ razorpayOrderId: razorpay_order_id, razorpayPaymentId: razorpay_payment_id, signature: razorpay_signature })) {
    db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
    return res.status(400).json({ error: 'Payment signature is not valid. Please contact us if money was deducted.' });
  }
  if (order.payment_status !== 'paid') {
    db.prepare("UPDATE orders SET payment_status = 'paid', razorpay_payment_id = ?, status = CASE WHEN status = 'payment_pending' THEN 'placed' ELSE status END, updated_at = ? WHERE id = ?").run(
      String(razorpay_payment_id),
      nowIso(),
      order.id
    );
    db.prepare('INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)').run(order.id, 'paid', `Payment received (Razorpay ${razorpay_payment_id})`, nowIso());
    const paidOrder = getOrder(orderNo);
    notifyOwner('payment_success', 'Payment received for ' + paidOrder.order_no, paidOrder.contact_name + ' paid Rs ' + paidOrder.total + ' online.', '/admin#order/' + paidOrder.order_no);
    await notifyCustomer(paidOrder, 'payment_received', { reason: '' });
  }
  res.json({ ok: true, order: orderOut(getOrder(orderNo)) });
});

app.post('/api/payments/upi-qr/:orderNo', async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!canViewOrder(req, res, order, req.body?.phone)) return res.status(403).json({ error: 'Not allowed.' });
  if (!upiVpa()) return res.status(503).json({ error: 'UPI payment is not set up yet.' });
  if (order.payment_method !== 'upi' || order.payment_status === 'paid') return res.status(400).json({ error: 'UPI payment is not needed for this order.' });
  const link = upiLink({ amount: order.total, note: `Order ${order.order_no}`, refId: order.order_no, vpa: upiVpa(), payeeName: upiPayeeName() });
  const qr = await QRCode.toDataURL(link, { width: 280, margin: 1 });
  res.json({ link, qr_data_url: qr });
});

// ---------- order tracking & invoice ----------
app.get('/api/orders/:orderNo', (req, res) => {
  loadSession(req, res, false);
  const order = getOrder(String(req.params.orderNo).toUpperCase());
  if (!order) return res.status(404).json({ error: 'Order not found. Please check the order number.' });
  if (!canViewOrder(req, res, order, req.query.phone)) {
    return res.status(403).json({ error: 'Please enter the phone number used for this order.' });
  }
  const out = orderOut(order);
  out.requests = db.prepare('SELECT * FROM requests WHERE order_id = ? ORDER BY id DESC').all(order.id).map(publicRequest);
  out.feedback_given = !!db.prepare('SELECT id FROM feedback WHERE order_id = ?').get(order.id);
  // Hide internal payment ids and owner-only fields from customers
  const s = req.session;
  if (!(s && s.is_admin)) {
    out.razorpay_order_id = undefined;
    out.razorpay_payment_id = out.razorpay_payment_id ? 'recorded' : undefined;
    out.guest_session = undefined;
    out.internal_note = undefined;
    out.confirmed_by = undefined;
    out.dispatched_by = undefined;
  }
  res.json(out);
});

app.get('/api/orders/:orderNo/invoice.pdf', (req, res) => {
  loadSession(req, res, false);
  const order = getOrder(String(req.params.orderNo).toUpperCase());
  if (!order) return res.status(404).send('Order not found.');
  if (!canViewOrder(req, res, order, req.query.phone)) return res.status(403).send('Not allowed.');
  streamInvoice(res, order, order.items);
});

// ---------- customer requests, feedback, reviews, support ----------
const rateBuckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const list = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now);
  rateBuckets.set(key, list);
  return true;
}

function rateLimitMiddleware(keyFn, max, windowMs) {
  return (req, res, next) => {
    const key = keyFn(req);
    if (!rateLimit(key, max, windowMs)) {
      res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }
    next();
  };
}

function orderAccess(req, res, order, phoneParam) {
  const s = req.session || loadSession(req, res, false);
  if (s && s.is_admin) return true;
  if (s && s.customer_id && order.customer_id === s.customer_id) return true;
  if (s && !order.customer_id && order.guest_session && order.guest_session === s.id) return true;
  if (phoneParam && String(phoneParam).replace(/\D/g, '').slice(-10) === order.phone) return true;
  return false;
}

const RETURN_REASONS = ['Wrong product received', 'Damaged product', 'Defective product', 'Incorrect size or variant', 'Other reason'];

app.post('/api/orders/:orderNo/requests', (req, res) => {
  loadSession(req, res, false);
  const order = getOrder(String(req.params.orderNo).toUpperCase());
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!rateLimit('req:' + (req.session?.id || 'anon'), 8, 3600000)) return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  const phone = String(req.body?.phone || req.query.phone || '').replace(/\D/g, '').slice(-10);
  if (!orderAccess(req, res, order, phone || undefined)) return res.status(403).json({ error: 'Please verify your phone number to continue.' });

  const type = String(req.body?.type || '');
  const description = String(req.body?.description || '').trim().slice(0, 1000);
  const photoUrl = String(req.body?.photo_url || '').trim();
  let reason = String(req.body?.reason || '').trim().slice(0, 120);
  if (photoUrl && !/^(\/uploads\/|https:\/\/)/.test(photoUrl)) return res.status(400).json({ error: 'Photo link is not valid.' });

  if (type === 'cancel') {
    if (!['placed', 'payment_pending'].includes(order.status)) {
      return res.status(400).json({ error: 'This order can no longer be cancelled online. Please contact the shop for help.' });
    }
    if (order.status === 'payment_pending' || order.payment_status === 'pending') {
      return res.status(400).json({ error: 'This order is waiting for payment. Contact the shop at ' + config.shopEmail + ' to cancel it.' });
    }
    if (db.prepare("SELECT id FROM requests WHERE order_id = ? AND type = 'cancel' AND status = 'requested'").get(order.id)) {
      return res.status(409).json({ error: 'A cancellation request for this order is already with the shop.' });
    }
    reason = reason || 'Customer requested cancellation';
  } else if (type === 'exchange') {
    if (order.status !== 'delivered') return res.status(400).json({ error: 'An exchange can be requested only after the order is delivered.' });
    const productId = Number(req.body?.product_id);
    const variantId = Number(req.body?.variant_id);
    const qty = Number(req.body?.qty || 1);
    const item = order.items.find((i) => i.product_id === productId && i.variant_id === variantId);
    if (!item) return res.status(400).json({ error: 'Please choose an item from this order.' });
    if (!Number.isInteger(qty) || qty < 1 || qty > item.qty) return res.status(400).json({ error: 'Exchange quantity is not valid for this item.' });
    const replacementProductId = Number(req.body?.replacement_product_id || productId);
    const replacementVariantId = Number(req.body?.replacement_variant_id || variantId);
    const rep = db.prepare('SELECT v.*, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.active = 1').get(replacementVariantId);
    if (!rep) return res.status(400).json({ error: 'Replacement variant is not available.' });
    if (db.prepare("SELECT id FROM requests WHERE order_id = ? AND type = 'exchange' AND product_id = ? AND variant_id = ? AND status IN ('requested','approved')").get(order.id, productId, variantId)) {
      return res.status(409).json({ error: 'An exchange request for this item is already with the shop.' });
    }
    req._exchangeItem = { productId, variantId, qty, replacementProductId, replacementVariantId, reason: reason || 'Customer requested exchange' };
    reason = reason || 'Customer requested exchange';
  } else if (type === 'return') {
    if (order.status !== 'delivered') return res.status(400).json({ error: 'A return can be requested only after the order is delivered.' });
    if (!RETURN_REASONS.includes(reason)) return res.status(400).json({ error: 'Please choose a reason for the return.' });
    const productId = Number(req.body?.product_id);
    const variantId = Number(req.body?.variant_id);
    const qty = Number(req.body?.qty || 1);
    const item = order.items.find((i) => i.product_id === productId && i.variant_id === variantId);
    if (!item) return res.status(400).json({ error: 'Please choose an item from this order.' });
    if (!Number.isInteger(qty) || qty < 1 || qty > item.qty) return res.status(400).json({ error: 'Return quantity is not valid for this item.' });
    if (db.prepare("SELECT id FROM requests WHERE order_id = ? AND type = 'return' AND product_id = ? AND variant_id = ? AND status IN ('requested','approved')").get(order.id, productId, variantId)) {
      return res.status(409).json({ error: 'A return request for this item is already with the shop.' });
    }
    req._returnItem = { productId, variantId, qty };
  } else {
    return res.status(400).json({ error: 'Unknown request type.' });
  }

  if (!description && type === 'return') return res.status(400).json({ error: 'Please describe the issue.' });
  const refNo = nextRefNo('REQ', 'requests', 'ref_no');
  const item = req._returnItem || req._exchangeItem || {};
  const extra = req._exchangeItem ? { exchange_product_id: req._exchangeItem.replacementProductId, exchange_variant_id: req._exchangeItem.replacementVariantId, exchange_qty: req._exchangeItem.qty } : {};
  db.prepare(
    "INSERT INTO requests (ref_no, order_id, customer_id, type, product_id, variant_id, qty, reason, description, photo_url, status, exchange_product_id, exchange_variant_id, exchange_qty, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?, ?, ?)"
  ).run(refNo, order.id, order.customer_id, type, item.productId || null, item.variantId || null, item.qty || null, reason, description, photoUrl || null, extra.exchange_product_id || null, extra.exchange_variant_id || null, extra.exchange_qty || null, nowIso(), nowIso());
  const evType = type === 'cancel' ? 'cancel_request_submitted' : type === 'exchange' ? 'exchange_request_submitted' : 'return_request_submitted';
  logActivity(req, evType, { productId: item.productId || null, variantId: item.variantId || null, qty: item.qty || null, meta: { ref_no: refNo, order_no: order.order_no }, idempotencyKey: `request:${refNo}` });
  notifyOwner(
    type === 'cancel' ? 'cancel_request' : 'return_request',
    type === 'cancel' ? 'Cancellation request ' + refNo : 'Return request ' + refNo,
    order.order_no + ' - ' + order.contact_name + ' (+91 ' + order.phone + '): ' + reason,
    '/admin#requests'
  );
  res.status(201).json({ ok: true, ref_no: refNo, message: 'Request received. Reference number: ' + refNo + '. The shop will review it.' });
});

app.get('/api/account/requests', (req, res) => {
  const s = req.session || loadSession(req, res, false);
  if (!s || !s.customer_id) return res.status(401).json({ error: 'Please log in to continue.' });
  const rows = db
    .prepare(
      "SELECT r.*, o.order_no FROM requests r JOIN orders o ON o.id = r.order_id WHERE r.customer_id = ? OR r.order_id IN (SELECT id FROM orders WHERE customer_id = ?) ORDER BY r.id DESC"
    )
    .all(s.customer_id, s.customer_id)
    .map(publicRequest);
  res.json(rows);
});

function publicRequest(r) {
  const { internal_note, ...rest } = r;
  return rest;
}

// Shopping and payment experience feedback (not a product review).
const FEEDBACK_RATINGS = ['excellent', 'good', 'average', 'confusing', 'poor', 'other'];
app.post('/api/feedback', async (req, res) => {
  loadSession(req, res, false);
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(String(req.body?.order_no || '').toUpperCase());
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-10);
  if (!orderAccess(req, res, order, phone || undefined)) return res.status(403).json({ error: 'Not allowed.' });
  if (!rateLimit('fb:' + (req.session?.id || 'anon'), 10, 3600000)) return res.status(429).json({ error: 'Too many submissions. Please try again later.' });
  const rating = String(req.body?.rating || '');
  const comment = String(req.body?.comment || '').trim().slice(0, 1000);
  if (!FEEDBACK_RATINGS.includes(rating)) return res.status(400).json({ error: 'Please choose an option.' });
  if (rating === 'other' && !comment) return res.status(400).json({ error: 'Please write a short comment.' });
  if (db.prepare('SELECT id FROM feedback WHERE order_id = ?').get(order.id)) return res.status(409).json({ error: 'Feedback for this order is already received. Thank you.' });
  db.prepare('INSERT INTO feedback (order_id, customer_id, session_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    order.id,
    order.customer_id || req.session?.customer_id || null,
    req.session?.id || null,
    rating,
    comment,
    nowIso()
  );
  notifyOwner('feedback', 'New shopping feedback', order.order_no + ': ' + rating + (comment ? ' - ' + comment.slice(0, 120) : ''), '/admin#feedback');
  res.status(201).json({ ok: true, message: 'Thank you for your feedback.' });
});

// Customer support requests
const SUPPORT_CATEGORIES = ['Order help', 'Payment help', 'Delivery help', 'Cancellation or return', 'Product question', 'Wholesale enquiry', 'Other'];
app.post('/api/support', async (req, res) => {
  loadSession(req, res, true);
  if (!rateLimit('sup:' + (req.session?.id || 'anon'), 5, 3600000)) return res.status(429).json({ error: 'Too many messages. Please try again later or call us.' });
  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-10);
  const email = String(req.body?.email || '').trim().slice(0, 120);
  const orderNo = String(req.body?.order_no || '').trim().toUpperCase().slice(0, 30);
  const category = String(req.body?.category || '');
  const message = String(req.body?.message || '').trim().slice(0, 2000);
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name.' });
  if (!/^[6-9][0-9]{9}$/.test(phone)) return res.status(400).json({ error: 'Please enter a 10 digit mobile number.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please check the email address.' });
  if (!SUPPORT_CATEGORIES.includes(category)) return res.status(400).json({ error: 'Please choose an issue category.' });
  if (message.length < 10) return res.status(400).json({ error: 'Please write a short message.' });
  const refNo = nextRefNo('SUP', 'support_requests', 'ref_no');
  db.prepare('INSERT INTO support_requests (ref_no, name, phone, email, order_no, category, message, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    refNo, name, phone, email || null, orderNo || null, category, message, nowIso(), nowIso()
  );
  notifyOwner('support', 'New support request ' + refNo, name + ' (+91 ' + phone + '): ' + category + ' - ' + message.slice(0, 120), '/admin#support');
  if (config.resendKey && config.mailFrom) {
    const result = await sendEmail({ to: config.ownerEmail, subject: 'Support request ' + refNo + ' - ' + category, text: 'From: ' + name + ' (+91 ' + phone + ') ' + (email || '') + '\nOrder: ' + (orderNo || '-') + '\n\n' + message });
    db.prepare('INSERT INTO notifications (channel, to_address, subject, body, status, error) VALUES (?, ?, ?, ?, ?, ?)').run('email', config.ownerEmail, 'Support ' + refNo, message, result.status, result.error || null);
  }
  res.status(201).json({ ok: true, ref_no: refNo, message: 'Your message is received. Reference number: ' + refNo + '. We will contact you soon.' });
});

// Product reviews (verified purchase only)
app.get('/api/products/:id/reviews', (req, res) => {
  const rows = db
    .prepare(
      "SELECT r.id, r.rating, r.text, r.photo_url, r.verified_purchase, r.created_at, c.name AS customer_name FROM reviews r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.product_id = ? AND r.status = 'approved' ORDER BY r.id DESC LIMIT 50"
    )
    .all(Number(req.params.id));
  res.json(rows.map((r) => ({ ...r, customer_name: r.customer_name ? String(r.customer_name).split(' ')[0] : 'Customer' })));
});

app.get('/api/reviews/eligibility', (req, res) => {
  const s = req.session || loadSession(req, res, false);
  if (!s || !s.customer_id) return res.json({ can_review: false });
  const productId = Number(req.query.product_id);
  const row = db
    .prepare(
      "SELECT o.id, o.order_no FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.customer_id = ? AND oi.product_id = ? AND o.status NOT IN ('cancelled','payment_pending') AND NOT (o.payment_method = 'cod' AND o.status = 'placed' AND 0) ORDER BY o.id DESC LIMIT 1"
    )
    .get(s.customer_id, productId);
  res.json({ can_review: !!row, order_no: row?.order_no || null });
});

app.post('/api/products/:id/reviews', (req, res) => {
  const s = req.session || loadSession(req, res, false);
  if (!s || !s.customer_id) return res.status(401).json({ error: 'Please log in to write a review.' });
  const productId = Number(req.params.id);
  if (!db.prepare('SELECT id FROM products WHERE id = ?').get(productId)) return res.status(404).json({ error: 'Product not found.' });
  const purchased = db
    .prepare("SELECT o.id, o.order_no FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.customer_id = ? AND oi.product_id = ? AND o.status NOT IN ('cancelled','payment_pending') ORDER BY o.id DESC LIMIT 1")
    .get(s.customer_id, productId);
  if (!purchased) return res.status(403).json({ error: 'Only customers who bought this product can write a review.' });
  if (!rateLimit('rev:' + s.customer_id, 5, 86400000)) return res.status(429).json({ error: 'Too many reviews today. Please try again later.' });
  const rating = Number(req.body?.rating);
  const text = String(req.body?.text || '').trim().slice(0, 1200);
  const photoUrl = String(req.body?.photo_url || '').trim();
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Please choose a rating from 1 to 5 stars.' });
  if (photoUrl && !/^(\/uploads\/|https:\/\/)/.test(photoUrl)) return res.status(400).json({ error: 'Photo link is not valid.' });
  if (db.prepare("SELECT id FROM reviews WHERE product_id = ? AND customer_id = ? AND status IN ('pending','approved')").get(productId, s.customer_id)) {
    return res.status(409).json({ error: 'You already reviewed this product. Thank you.' });
  }
  db.prepare("INSERT INTO reviews (product_id, customer_id, order_id, rating, text, photo_url, verified_purchase, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'pending', ?)").run(
    productId, s.customer_id, purchased.id, rating, text, photoUrl || null, nowIso()
  );
  logActivity(req, 'review_submitted', { productId, meta: { rating }, idempotencyKey: `review:${s.customer_id}:${productId}` });
  notifyOwner('new_review', 'New product review waiting', 'Rating ' + rating + '/5 for ' + db.prepare('SELECT name FROM products WHERE id = ?').get(productId).name, '/admin#reviews');
  res.status(201).json({ ok: true, message: 'Thank you. Your review is sent for approval and will appear after the shop checks it.' });
});

// Image upload for review photos and support screenshots (customers)
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', immutable: true, etag: true, lastModified: true }));

// ---------- private owner admin (separate router) ----------
app.use('/api/admin', adminRouter);
app.get('/owner', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/owner/{*splat}', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// ---------- static files & errors ----------
app.use('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: '1d',
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (/\.(html?)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (/\.(css|js|svg|woff2?|ttf|eot)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    } else if (/\.(png|jpe?g|webp|gif|ico|mp4|webm)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    }
  },
}));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found.' });
  res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.' });
  console.error(err);
  res.status(500).json({ error: 'Server error. Please try again.' });
});

app.listen(config.port, config.host, () => {
  const shownHost = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
  console.log(`Jaiswal Utensils running at http://${shownHost}:${config.port}`);
  console.log(`Admin panel: http://${shownHost}:${config.port}/admin`);
  if (!config.adminEmail || !config.adminPassword) console.log('Admin login via .env disabled: use the first-time setup screen at /admin.');
  if (!googleEnabled()) console.log('Google Sign-In disabled: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
  if (!otpEnabled()) console.log('Mobile OTP disabled: set SMS_PROVIDER and provider keys.');
  if (!razorpayEnabled()) console.log('Razorpay disabled: set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.');
  if (!config.upiVpa) console.log('UPI QR disabled: set UPI_VPA.');
  if (!config.resendKey) console.log('Email disabled: set RESEND_API_KEY and MAIL_FROM.');
  if (!config.whatsappToken) console.log('WhatsApp disabled: set WHATSAPP_TOKEN, WHATSAPP_PHONE_ID and WHATSAPP_TEMPLATE_NAME.');
});

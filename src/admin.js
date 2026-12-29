import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, nowIso, DB_PATH } from './db.js';
import {
  config,
  sendEmail,
  razorpayEnabled,
  razorpayRefund,
} from './services.js';
import {
  ORDER_STATUSES,
  STATUS_LABELS,
  PAYMENT_STATUSES,
  TRACK_STAGES,
  STATUS_NOTIFY,
  getSettings,
  saveSettings,
  renderTemplate,
  notifyOwner,
  notifyCustomer,
  paymentLabelText,
  adjustStock,
  audit,
  hashPassword,
  verifyPassword,
  nextRefNo,
} from './store.js';
import { streamInvoice, streamPackingSlip, paymentLabel } from './invoice.js';
import { catalogRouter } from './admin-catalog.js';

export const adminRouter = express.Router();

// ---------- session & permissions ----------
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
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

const ADMIN_SESSION_HOURS = 12;

function currentAdmin(req, res, create = false) {
  const sid = parseCookies(req).ju_sid;
  let session = sid ? db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid) : null;
  if (session && new Date(session.expires_at).getTime() <= Date.now()) session = null;
  if (!session && create) {
    const id = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + ADMIN_SESSION_HOURS * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    db.prepare('INSERT INTO sessions (id, customer_id, is_admin, expires_at) VALUES (?, NULL, 0, ?)').run(id, expires);
    setCookie(res, 'ju_sid', id, { maxAge: ADMIN_SESSION_HOURS * 3600, secure: req.secure || req.headers['x-forwarded-proto'] === 'https' });
    session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  }
  if (session && session.is_admin && session.admin_user_id) {
    const admin = db.prepare('SELECT * FROM admin_users WHERE id = ? AND active = 1').get(session.admin_user_id);
    if (admin) return { session, admin };
  }
  return { session, admin: null };
}

const ROLE_PERMS = {
  owner: ['*'],
  manager: ['dashboard', 'notifications', 'orders', 'requests', 'payments', 'customers', 'products', 'inventory', 'offers', 'activity', 'reviews', 'feedback', 'support', 'reports', 'settings', 'templates', 'upload', 'packing'],
  staff: ['dashboard', 'notifications', 'orders', 'packing', 'requests_view', 'products_view', 'inventory_view', 'upload'],
};

export function can(role, perm) {
  const perms = ROLE_PERMS[role] || [];
  if (perms.includes('*')) return true;
  if (perm === 'requests_view') return perms.includes('requests_view') || perms.includes('requests');
  if (perm === 'products_view') return perms.includes('products') || perms.includes('products_view');
  if (perm === 'inventory_view') return perms.includes('inventory') || perms.includes('inventory_view');
  return perms.includes(perm);
}

export function requirePerm(perm) {
  return (req, res, next) => {
    const { admin } = currentAdmin(req, res, false);
    if (!admin) return res.status(401).json({ error: 'Owner login is required.' });
    if (!can(admin.role, perm)) return res.status(403).json({ error: 'Your role does not allow this action.' });
    req.admin = admin;
    next();
  };
}

adminRouter.use((req, res, next) => {
  const { admin } = currentAdmin(req, res, false);
  req.admin = admin;
  next();
});

function log(req, action, details) {
  audit(req.admin?.email, req.admin?.role, action, details);
}

// ---------- first-time setup & login ----------
function ownerCount() {
  return db.prepare("SELECT COUNT(*) AS c FROM admin_users WHERE role = 'owner' AND active = 1").get().c;
}

// Create the owner from server environment variables when none exists yet.
(function bootstrapOwner() {
  if (ownerCount() > 0) return;
  if (config.adminEmail && config.adminPassword) {
    try {
      db.prepare("INSERT INTO admin_users (email, name, password_hash, role, active) VALUES (?, ?, ?, 'owner', 1)").run(
        config.adminEmail.trim().toLowerCase(),
        'Owner',
        hashPassword(config.adminPassword)
      );
    } catch {
      /* already exists */
    }
  }
})();

adminRouter.get('/setup-status', (req, res) => {
  res.json({ needs_setup: ownerCount() === 0, setup_code_required: true });
});

adminRouter.post('/setup', (req, res) => {
  if (ownerCount() > 0) return res.status(400).json({ error: 'Owner account is already set up.' });
  const code = String(req.body?.code || '').trim().toUpperCase();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const name = String(req.body?.name || 'Owner').trim().slice(0, 80);
  const password = String(req.body?.password || '');
  if (!config.setupCode || code !== String(config.setupCode).toUpperCase()) return res.status(403).json({ error: 'Setup code is not correct. The code is printed in the server log.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (password.length < 10) return res.status(400).json({ error: 'Password must have at least 10 characters.' });
  const info = db.prepare("INSERT INTO admin_users (email, name, password_hash, role, active) VALUES (?, ?, ?, 'owner', 1)").run(email, name, hashPassword(password));
  audit(email, 'owner', 'owner_setup', { admin_id: Number(info.lastInsertRowid) });
  res.status(201).json({ ok: true, message: 'Owner account created. Please log in.' });
});

function loginBlocked(email, ip) {
  const fails = db.prepare("SELECT COUNT(*) AS c FROM login_attempts WHERE (email = ? OR ip = ?) AND success = 0 AND created_at > datetime('now', '-15 minutes')").get(email || '', ip || '').c;
  return fails >= 5;
}

adminRouter.post('/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const ip = req.ip || '';
  if (!email || !password) return res.status(400).json({ error: 'Please enter email and password.' });
  if (loginBlocked(email, ip)) {
    return res.status(429).json({ error: 'Too many wrong tries. Please wait 15 minutes and try again.' });
  }
  const admin = db.prepare('SELECT * FROM admin_users WHERE email = ? AND active = 1').get(email);
  const ok = admin && verifyPassword(password, admin.password_hash);
  db.prepare('INSERT INTO login_attempts (email, ip, success, created_at) VALUES (?, ?, ?, ?)').run(email, ip, ok ? 1 : 0, nowIso());
  if (!ok) return res.status(401).json({ error: 'Email or password is not correct.' });
  const { session } = currentAdmin(req, res, true);
  db.prepare('UPDATE sessions SET is_admin = 1, admin_user_id = ?, admin_role = ?, expires_at = ? WHERE id = ?').run(
    admin.id,
    admin.role,
    new Date(Date.now() + ADMIN_SESSION_HOURS * 3600000).toISOString().slice(0, 19).replace('T', ' '),
    session.id
  );
  db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').run(nowIso(), admin.id);
  audit(admin.email, admin.role, 'login', { ip });
  res.json({ ok: true, admin: { email: admin.email, name: admin.name, role: admin.role } });
});

adminRouter.post('/logout', (req, res) => {
  const { session, admin } = currentAdmin(req, res, false);
  if (session) db.prepare('UPDATE sessions SET is_admin = 0, admin_user_id = NULL, admin_role = NULL WHERE id = ?').run(session.id);
  if (admin) audit(admin.email, admin.role, 'logout');
  res.json({ ok: true });
});

adminRouter.get('/me', requirePerm('dashboard'), (req, res) => {
  res.json({
    ok: true,
    email: req.admin.email,
    name: req.admin.name,
    role: req.admin.role,
    permissions: ROLE_PERMS[req.admin.role] || [],
  });
});

// ---------- helpers ----------
function orderDetail(orderNo) {
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(String(orderNo).toUpperCase());
  if (!order) return null;
  order.items = db.prepare('SELECT oi.*, v.image AS variant_image, p.image AS product_image FROM order_items oi LEFT JOIN variants v ON v.id = oi.variant_id LEFT JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY oi.id').all(order.id);
  order.events = db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id').all(order.id);
  order.packing = db.prepare('SELECT * FROM packing WHERE order_id = ?').get(order.id) || null;
  if (order.packing) {
    try { order.packing.checked = JSON.parse(order.packing.checked_json || '[]'); } catch { order.packing.checked = []; }
    try { order.packing.checks = JSON.parse(order.packing.checks_json || '{}'); } catch { order.packing.checks = {}; }
  }
  order.requests = db.prepare('SELECT * FROM requests WHERE order_id = ? ORDER BY id DESC').all(order.id);
  order.notifications = db.prepare('SELECT * FROM notifications WHERE order_id = ? ORDER BY id DESC').all(order.id);
  order.payment_label = paymentLabel(order);
  const customer = order.customer_id ? db.prepare('SELECT id, name, email, phone FROM customers WHERE id = ?').get(order.customer_id) : null;
  order.customer = customer || null;
  order.confirmed = !!order.confirmed_at;
  return order;
}

function addEvent(orderId, status, note) {
  db.prepare('INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)').run(orderId, status, note || null, nowIso());
}

function restoreOrderStock(order, reason) {
  for (const it of order.items) {
    if (it.variant_id) adjustStock(it.variant_id, it.qty, 'cancel_return', reason, { orderId: order.id });
  }
}

const dateRange = (q) => {
  const from = q.from ? String(q.from).slice(0, 10) : null;
  const to = q.to ? String(q.to).slice(0, 10) : null;
  const conds = [];
  const params = [];
  if (from) { conds.push('date(created_at) >= date(?)'); params.push(from); }
  if (to) { conds.push('date(created_at) <= date(?)'); params.push(to); }
  return { sql: conds.length ? ' AND ' + conds.join(' AND ') : '', params, from, to };
};

// ---------- dashboard ----------
adminRouter.get('/summary', requirePerm('dashboard'), (req, res) => {
  const range = dateRange(req.query);
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const countBy = (status) => one(`SELECT COUNT(*) AS c FROM orders WHERE status = ?${range.sql}`, status, ...range.params).c;
  const statusCounts = {};
  for (const s of ORDER_STATUSES) statusCounts[s] = countBy(s);
  const salesRange = one(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS gross, COALESCE(SUM(discount),0) AS discounts FROM orders WHERE status != 'cancelled'${range.sql}`, ...range.params);
  const paid = one(`SELECT COALESCE(SUM(total),0) AS s FROM orders WHERE payment_status = 'paid' AND status != 'cancelled'${range.sql}`, ...range.params).s;
  const refunds = one("SELECT COALESCE(SUM(refund_amount),0) AS s FROM requests WHERE refund_status = 'refunded'" + (range.from ? ' AND date(created_at) >= date(?)' : '') + (range.to ? ' AND date(created_at) <= date(?)' : ''), ...(range.from ? [range.from] : []), ...(range.to ? [range.to] : [])).s;
  const today = one("SELECT COUNT(*) AS c, COALESCE(SUM(total),0) AS s FROM orders WHERE date(created_at) = date('now') AND status != 'cancelled'");
  const lowStock = db.prepare('SELECT v.id, v.label, v.stock, v.low_stock_limit, p.name, p.id AS product_id FROM variants v JOIN products p ON p.id = v.product_id WHERE p.archived = 0 AND v.active = 1 AND v.stock IS NOT NULL AND v.stock <= v.low_stock_limit ORDER BY v.stock').all();
  const topViewed = db.prepare("SELECT p.id, p.name, COUNT(*) AS views FROM activity a JOIN products p ON p.id = a.product_id WHERE a.type = 'product_view' GROUP BY p.id ORDER BY views DESC LIMIT 5").all();
  const topSearches = db.prepare("SELECT query, COUNT(*) AS c FROM activity WHERE type = 'search' AND query IS NOT NULL AND query != '' GROUP BY query ORDER BY c DESC LIMIT 5").all();
  res.json({
    statusCounts,
    sales: { orders: salesRange.orders, gross: salesRange.gross, discounts: salesRange.discounts, collected: paid, refunds, net: paid - refunds },
    today,
    pendingPay: one("SELECT COUNT(*) AS c FROM orders WHERE payment_status = 'pending'").c,
    codOrders: one("SELECT COUNT(*) AS c FROM orders WHERE payment_method = 'cod'").c,
    codDue: one("SELECT COALESCE(SUM(total),0) AS s FROM orders WHERE payment_status = 'cod' AND status NOT IN ('delivered','cancelled')").s,
    customers: one('SELECT COUNT(*) AS c FROM customers').c,
    lowStock,
    outOfStock: lowStock.filter((x) => x.stock <= 0).length,
    pendingRequests: one("SELECT COUNT(*) AS c FROM requests WHERE status = 'requested'").c,
    pendingReviews: one("SELECT COUNT(*) AS c FROM reviews WHERE status = 'pending'").c,
    pendingFeedback: one("SELECT COUNT(*) AS c FROM feedback WHERE status = 'new'").c,
    openSupport: one("SELECT COUNT(*) AS c FROM support_requests WHERE status != 'resolved'").c,
    failedNotifications: one("SELECT COUNT(*) AS c FROM notifications WHERE status = 'failed'").c,
    topViewed,
    topSearches,
    range: { from: range.from, to: range.to },
  });
});

adminRouter.get('/tasks', requirePerm('dashboard'), (req, res) => {
  const list = (sql) => db.prepare(sql).all();
  const one = (sql) => db.prepare(sql).get();
  res.json({
    to_confirm: list("SELECT order_no, contact_name, total, payment_method, created_at, status FROM orders WHERE status IN ('placed','payment_pending') ORDER BY id DESC LIMIT 20"),
    to_pack: list("SELECT order_no, contact_name, total, created_at, status FROM orders WHERE status IN ('confirmed','processing','packing') ORDER BY id DESC LIMIT 20"),
    to_dispatch: list("SELECT order_no, contact_name, total, created_at, status FROM orders WHERE status IN ('packed','ready_for_dispatch') ORDER BY id DESC LIMIT 20"),
    out_for_delivery: list("SELECT order_no, contact_name, total, created_at, status FROM orders WHERE status = 'out_for_delivery' ORDER BY id DESC LIMIT 20"),
    payment_exceptions: list("SELECT order_no, contact_name, total, payment_method, created_at FROM orders WHERE payment_status IN ('pending','failed') AND status != 'cancelled' ORDER BY id DESC LIMIT 20"),
    requests: list("SELECT r.id, r.ref_no, r.type, r.status, r.created_at, o.order_no, o.contact_name FROM requests r JOIN orders o ON o.id = r.order_id WHERE r.status = 'requested' ORDER BY r.id DESC LIMIT 20"),
    low_stock: list('SELECT v.id, v.label, v.stock, v.low_stock_limit, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE p.archived = 0 AND v.active = 1 AND v.stock IS NOT NULL AND v.stock <= v.low_stock_limit ORDER BY v.stock LIMIT 20'),
    reviews: one("SELECT COUNT(*) AS c FROM reviews WHERE status = 'pending'").c,
    support: one("SELECT COUNT(*) AS c FROM support_requests WHERE status != 'resolved'").c,
    failed_notifications: one("SELECT COUNT(*) AS c FROM notifications WHERE status = 'failed'").c,
  });
});

// ---------- owner notification centre ----------
adminRouter.get('/notifications', requirePerm('notifications'), (req, res) => {
  const type = String(req.query.type || '').trim();
  const unreadOnly = req.query.unread === '1';
  const conds = [];
  const params = [];
  if (type) { conds.push('type = ?'); params.push(type); }
  if (unreadOnly) conds.push('is_read = 0');
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  res.json({
    items: db.prepare(`SELECT * FROM owner_notifications ${where} ORDER BY id DESC LIMIT 100`).all(...params),
    unread: db.prepare('SELECT COUNT(*) AS c FROM owner_notifications WHERE is_read = 0').get().c,
    types: db.prepare('SELECT DISTINCT type FROM owner_notifications ORDER BY type').all().map((r) => r.type),
  });
});

adminRouter.patch('/notifications/:id/read', requirePerm('notifications'), (req, res) => {
  db.prepare('UPDATE owner_notifications SET is_read = 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

adminRouter.post('/notifications/read-all', requirePerm('notifications'), (req, res) => {
  db.prepare('UPDATE owner_notifications SET is_read = 1 WHERE is_read = 0').run();
  res.json({ ok: true });
});

// ---------- orders ----------
adminRouter.get('/orders', requirePerm('orders'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  const payment = String(req.query.payment || '').trim();
  const sort = String(req.query.sort || 'newest');
  const page = Math.max(1, Number(req.query.page) || 1);
  const perPage = Math.min(100, Math.max(5, Number(req.query.per_page) || 25));
  const range = dateRange(req.query);
  const conds = [];
  const params = [];
  if (status) { conds.push('status = ?'); params.push(status); }
  if (payment) { conds.push('payment_status = ?'); params.push(payment); }
  if (q) {
    conds.push("(order_no LIKE ? OR contact_name LIKE ? OR phone LIKE ? OR email LIKE ? OR alternate_phone LIKE ? OR alt_phone LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like);
  }
  let where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  let allParams = [...params, ...range.params];
  if (range.sql) where = (where ? where + ' ' : 'WHERE 1=1 ') + range.sql;
  const orderBy = { newest: 'id DESC', oldest: 'id ASC', highest: 'total DESC', lowest: 'total ASC' }[sort] || 'id DESC';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM orders ${where}`).get(...allParams).c;
  const rows = db.prepare(`SELECT * FROM orders ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...allParams, perPage, (page - 1) * perPage);
  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id');
  const statusCounts = {};
  for (const r of db.prepare('SELECT status, COUNT(*) AS c FROM orders GROUP BY status').all()) statusCounts[r.status] = r.c;
  res.json({
    orders: rows.map((o) => ({ ...o, items: itemsStmt.all(o.id), payment_label: paymentLabel(o) })),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / perPage)),
    per_page: perPage,
    statusCounts,
  });
});

adminRouter.get('/orders/:orderNo', requirePerm('orders'), (req, res) => {
  const o = orderDetail(req.params.orderNo);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  res.json(o);
});

adminRouter.patch('/orders/:orderNo', requirePerm('orders'), async (req, res) => {
  const orderNo = String(req.params.orderNo).toUpperCase();
  const order = orderDetail(orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const body = req.body || {};
  const status = body.status !== undefined ? String(body.status) : order.status;
  const paymentStatus = body.payment_status !== undefined ? String(body.payment_status) : order.payment_status;
  const trackingNote = body.tracking_note !== undefined ? String(body.tracking_note || '').trim().slice(0, 500) : order.tracking_note;
  const internalNote = body.internal_note !== undefined ? String(body.internal_note || '').trim().slice(0, 2000) : order.internal_note;
  if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown order status.' });
  if (!PAYMENT_STATUSES.includes(paymentStatus)) return res.status(400).json({ error: 'Unknown payment status.' });

  // Online (Razorpay) payments can be marked paid only by gateway verification.
  if (paymentStatus !== order.payment_status) {
    if (paymentStatus === 'paid' && order.payment_method === 'online' && order.razorpay_order_id) {
      return res.status(400).json({ error: 'Online payments are marked paid only after gateway verification (webhook or signature check).' });
    }
    if (paymentStatus === 'refunded') {
      return res.status(400).json({ error: 'Record refunds from the Requests section so the refund reference is saved.' });
    }
  }
  const cancelReason = body.cancel_reason !== undefined ? String(body.cancel_reason || '').trim().slice(0, 300) : order.cancel_reason;
  if (status === 'cancelled' && order.status !== 'cancelled') {
    if (!cancelReason && !body.reason) return res.status(400).json({ error: 'Please give a reason for cancellation.' });
  }
  if (status === 'delivered' && order.status !== 'delivered' && body.confirm_delivered !== true) {
    return res.status(400).json({ error: 'Please confirm that the order was delivered.' });
  }
  if (status === 'packed' && order.status !== 'packed') {
    const packing = order.packing;
    const checked = new Set(packing?.checked || []);
    const allChecked = order.items.every((it) => checked.has(String(it.id)));
    const checks = packing?.checks || {};
    const checksOk = ['product_condition', 'packaging', 'accessories', 'slip'].every((k) => checks[k]);
    const exception = String(body.exception_reason || packing?.exception_reason || '').trim();
    if (!exception && (!allChecked || !checksOk)) {
      return res.status(400).json({ error: 'Finish the packing checklist first, or record an exception reason.' });
    }
    if (exception) db.prepare('UPDATE packing SET exception_reason = ? WHERE order_id = ?').run(exception, order.id);
  }

  const statusChanged = status !== order.status;
  const payChanged = paymentStatus !== order.payment_status;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE orders SET status = ?, payment_status = ?, tracking_note = ?, internal_note = ?, cancel_reason = ?,
        confirmed_at = CASE WHEN ? = 'confirmed' AND confirmed_at IS NULL THEN ? ELSE confirmed_at END,
        confirmed_by = CASE WHEN ? = 'confirmed' AND confirmed_by IS NULL THEN ? ELSE confirmed_by END,
        updated_at = ? WHERE id = ?`
    ).run(status, paymentStatus, trackingNote, internalNote, cancelReason, status, req.admin.email, status, req.admin.email, nowIso(), order.id);
    if (statusChanged) {
      const note = cancelReason && status === 'cancelled' ? 'Cancelled: ' + cancelReason : trackingNote || `Status changed to ${STATUS_LABELS[status] || status}`;
      addEvent(order.id, status, note + ' (' + req.admin.email + ')');
      if (status === 'cancelled' && order.status !== 'cancelled') restoreOrderStock(order, 'Order cancelled');
    } else if (trackingNote && trackingNote !== order.tracking_note) {
      addEvent(order.id, status, trackingNote + ' (' + req.admin.email + ')');
    }
    if (payChanged) addEvent(order.id, paymentStatus === 'paid' ? 'paid' : 'payment_' + paymentStatus, `Payment status: ${paymentStatus} (${req.admin.email})`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const updated = orderDetail(orderNo);
  const tpl = STATUS_NOTIFY[updated.status];
  if (statusChanged && tpl) {
    await notifyCustomer(updated, updated.status === 'cancelled' ? 'order_cancelled' : tpl, { reason: cancelReason || '' });
  } else if (!statusChanged && payChanged && paymentStatus === 'paid') {
    await notifyCustomer(updated, 'payment_received', { reason: '' });
  }
  if (statusChanged && updated.status === 'cancelled') {
    notifyOwner('order_cancelled', 'Order cancelled ' + updated.order_no, cancelReason || '', '/admin#order/' + updated.order_no);
  }
  log(req, 'order_update', { order_no: orderNo, status, payment_status: paymentStatus, changed: statusChanged || payChanged });
  res.json(updated);
});

adminRouter.post('/orders/:orderNo/confirm', requirePerm('orders'), async (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (order.status !== 'placed') return res.status(400).json({ error: order.status === 'payment_pending' ? 'Payment is not confirmed yet. Confirm it after payment is verified.' : 'Only new orders can be confirmed.' });
  db.prepare("UPDATE orders SET status = 'confirmed', confirmed_at = ?, confirmed_by = ?, updated_at = ? WHERE id = ?").run(nowIso(), req.admin.email, nowIso(), order.id);
  addEvent(order.id, 'confirmed', 'Order confirmed by ' + req.admin.email);
  const updated = orderDetail(order.order_no);
  await notifyCustomer(updated, 'order_confirmed', { reason: '' });
  log(req, 'order_confirm', { order_no: order.order_no });
  res.json(updated);
});

adminRouter.post('/orders/:orderNo/cancel', requirePerm('orders'), async (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 3) return res.status(400).json({ error: 'Please give a reason for cancellation.' });
  if (order.status === 'cancelled' || order.status === 'delivered') return res.status(400).json({ error: 'This order cannot be cancelled.' });
  db.prepare("UPDATE orders SET status = 'cancelled', cancel_reason = ?, updated_at = ? WHERE id = ?").run(reason.slice(0, 300), nowIso(), order.id);
  addEvent(order.id, 'cancelled', 'Cancelled: ' + reason + ' (' + req.admin.email + ')');
  restoreOrderStock(order, 'Order cancelled');
  const updated = orderDetail(order.order_no);
  await notifyCustomer(updated, 'order_cancelled', { reason });
  log(req, 'order_cancel', { order_no: order.order_no, reason });
  res.json(updated);
});

// ---------- packing workflow ----------
adminRouter.post('/orders/:orderNo/packing/start', requirePerm('packing'), (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!['confirmed', 'processing', 'packing'].includes(order.status)) return res.status(400).json({ error: 'Packing can start after the order is confirmed.' });
  db.prepare("INSERT INTO packing (order_id, started_at, started_by) VALUES (?, ?, ?) ON CONFLICT(order_id) DO UPDATE SET started_at = COALESCE(packing.started_at, excluded.started_at), started_by = COALESCE(packing.started_by, excluded.started_by)").run(
    order.id, nowIso(), req.admin.email
  );
  if (order.status !== 'packing') {
    db.prepare("UPDATE orders SET status = 'packing', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
    addEvent(order.id, 'packing', 'Packing started by ' + req.admin.email);
  }
  log(req, 'packing_start', { order_no: order.order_no });
  res.json(orderDetail(order.order_no));
});

adminRouter.post('/orders/:orderNo/packing/update', requirePerm('packing'), async (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!['processing', 'packing', 'packed'].includes(order.status)) return res.status(400).json({ error: 'Packing is not active for this order.' });
  const packing = order.packing || {};
  const checked = new Set(packing.checked || []);
  if (Array.isArray(req.body?.checked)) {
    checked.clear();
    for (const id of req.body.checked) checked.add(String(id));
  } else if (req.body?.item_id !== undefined) {
    const key = String(req.body.item_id);
    if (!order.items.some((it) => String(it.id) === key)) return res.status(400).json({ error: 'Item is not in this order.' });
    if (req.body.checked) checked.add(key);
    else checked.delete(key);
  }
  const checks = { ...(packing.checks || {}), ...(req.body?.checks || {}) };
  const note = req.body?.note !== undefined ? String(req.body.note || '').slice(0, 500) : packing.note || '';
  const exception = req.body?.exception_reason !== undefined ? String(req.body.exception_reason || '').slice(0, 300) : packing.exception_reason || null;
  db.prepare(
    `INSERT INTO packing (order_id, started_at, started_by, checked_json, checks_json, note, exception_reason) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(order_id) DO UPDATE SET checked_json = excluded.checked_json, checks_json = excluded.checks_json, note = excluded.note, exception_reason = excluded.exception_reason`
  ).run(order.id, packing.started_at || nowIso(), packing.started_by || req.admin.email, JSON.stringify([...checked]), JSON.stringify(checks), note, exception);
  log(req, 'packing_update', { order_no: order.order_no, checked: [...checked], checks });
  res.json(orderDetail(order.order_no));
});

adminRouter.post('/orders/:orderNo/packing/finish', requirePerm('packing'), async (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!['processing', 'packing'].includes(order.status)) return res.status(400).json({ error: 'Start packing first.' });
  const packing = order.packing;
  if (!packing) return res.status(400).json({ error: 'Start packing first.' });
  const checked = new Set(packing.checked || []);
  const itemsOk = order.items.every((it) => checked.has(String(it.id)));
  const checks = packing.checks || {};
  const checksOk = ['product_condition', 'packaging', 'accessories', 'slip'].every((k) => checks[k]);
  const exception = String(req.body?.exception_reason || packing.exception_reason || '').trim();
  if (!itemsOk || !checksOk) {
    if (!exception) return res.status(400).json({ error: 'Mark every item and checklist step as checked, or record an exception reason.' });
  }
  db.prepare('UPDATE packing SET packed_at = ?, packed_by = ?, exception_reason = ? WHERE order_id = ?').run(nowIso(), req.admin.email, exception || null, order.id);
  db.prepare("UPDATE orders SET status = 'packed', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
  addEvent(order.id, 'packed', 'Order packed by ' + req.admin.email + (exception ? ' (exception: ' + exception + ')' : ''));
  const updated = orderDetail(order.order_no);
  await notifyCustomer(updated, 'order_packed', { reason: '' });
  log(req, 'packing_finish', { order_no: order.order_no, exception });
  res.json(updated);
});

adminRouter.post('/orders/:orderNo/packing/ready', requirePerm('packing'), async (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (order.status !== 'packed') return res.status(400).json({ error: 'Mark the order as packed first.' });
  db.prepare('UPDATE packing SET ready_at = ?, ready_by = ? WHERE order_id = ?').run(nowIso(), req.admin.email, order.id);
  db.prepare("UPDATE orders SET status = 'ready_for_dispatch', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
  addEvent(order.id, 'ready_for_dispatch', 'Ready for dispatch (' + req.admin.email + ')');
  log(req, 'packing_ready', { order_no: order.order_no });
  res.json(orderDetail(order.order_no));
});

// ---------- dispatch & courier ----------
adminRouter.post('/orders/:orderNo/dispatch', requirePerm('orders'), async (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!['packed', 'ready_for_dispatch'].includes(order.status)) return res.status(400).json({ error: 'Mark the order packed before dispatch.' });
  const courier = String(req.body?.courier_name || '').trim().slice(0, 80);
  const awb = String(req.body?.awb || '').trim().slice(0, 80);
  const url = String(req.body?.tracking_url || '').trim().slice(0, 500);
  const dispatchDate = String(req.body?.dispatch_date || '').trim().slice(0, 30);
  const est = String(req.body?.est_delivery || '').trim().slice(0, 30);
  const note = String(req.body?.ship_note || '').trim().slice(0, 300);
  if (!courier || !awb) return res.status(400).json({ error: 'Courier name and tracking number are required.' });
  if (url && !/^https?:\/\//.test(url)) return res.status(400).json({ error: 'Tracking URL must start with http:// or https://.' });
  db.prepare(
    "UPDATE orders SET courier_name = ?, awb = ?, tracking_url = ?, dispatch_date = ?, est_delivery = ?, ship_note = ?, status = 'shipped', dispatched_at = ?, dispatched_by = ?, updated_at = ? WHERE id = ?"
  ).run(courier, awb, url, dispatchDate, est, note, nowIso(), req.admin.email, nowIso(), order.id);
  addEvent(order.id, 'shipped', `Shipped by ${courier}, tracking ${awb} (store update by ${req.admin.email})`);
  const updated = orderDetail(order.order_no);
  await notifyCustomer(updated, 'order_shipped', { reason: '' });
  log(req, 'order_dispatch', { order_no: order.order_no, courier, awb });
  res.json(updated);
});

adminRouter.post('/orders/:orderNo/tracking', requirePerm('orders'), (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!['packed', 'ready_for_dispatch'].includes(order.status)) return res.status(400).json({ error: 'Courier details can be edited before dispatch only. Use dispatch for shipped orders.' });
  const fields = {
    courier_name: req.body?.courier_name !== undefined ? String(req.body.courier_name).trim().slice(0, 80) : order.courier_name,
    awb: req.body?.awb !== undefined ? String(req.body.awb).trim().slice(0, 80) : order.awb,
    tracking_url: req.body?.tracking_url !== undefined ? String(req.body.tracking_url).trim().slice(0, 500) : order.tracking_url,
    dispatch_date: req.body?.dispatch_date !== undefined ? String(req.body.dispatch_date).trim().slice(0, 30) : order.dispatch_date,
    est_delivery: req.body?.est_delivery !== undefined ? String(req.body.est_delivery).trim().slice(0, 30) : order.est_delivery,
    ship_note: req.body?.ship_note !== undefined ? String(req.body.ship_note).trim().slice(0, 300) : order.ship_note,
  };
  db.prepare('UPDATE orders SET courier_name = ?, awb = ?, tracking_url = ?, dispatch_date = ?, est_delivery = ?, ship_note = ?, updated_at = ? WHERE id = ?').run(
    fields.courier_name, fields.awb, fields.tracking_url, fields.dispatch_date, fields.est_delivery, fields.ship_note, nowIso(), order.id
  );
  addEvent(order.id, order.status, 'Courier details updated by ' + req.admin.email);
  log(req, 'order_tracking_edit', { order_no: order.order_no, ...fields });
  res.json(orderDetail(order.order_no));
});

// ---------- printable documents ----------
adminRouter.get('/orders/:orderNo/invoice.pdf', requirePerm('orders'), (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).send('Order not found.');
  streamInvoice(res, order, order.items);
});

adminRouter.get('/orders/:orderNo/packing-slip.pdf', requirePerm('packing'), (req, res) => {
  const order = orderDetail(req.params.orderNo);
  if (!order) return res.status(404).send('Order not found.');
  streamPackingSlip(res, order, order.items, order.packing);
});

// ---------- requests (cancel / return / refund) ----------
adminRouter.get('/requests', requirePerm('requests_view'), (req, res) => {
  const type = String(req.query.type || '').trim();
  const status = String(req.query.status || '').trim();
  const conds = [];
  const params = [];
  if (type) { conds.push('r.type = ?'); params.push(type); }
  if (status) { conds.push('r.status = ?'); params.push(status); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const rows = db.prepare(`SELECT r.*, o.order_no, o.contact_name, o.phone, o.total AS order_total, o.payment_method, o.payment_status, p.name AS product_name, v.label AS variant_label, c.email AS customer_email
    FROM requests r JOIN orders o ON o.id = r.order_id LEFT JOIN products p ON p.id = r.product_id LEFT JOIN variants v ON v.id = r.variant_id LEFT JOIN customers c ON c.id = r.customer_id ${where} ORDER BY r.id DESC`).all(...params);
  res.json(rows);
});

adminRouter.patch('/requests/:id', requirePerm('requests'), (req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Request not found.' });
  const note = req.body?.internal_note !== undefined ? String(req.body.internal_note || '').slice(0, 1000) : r.internal_note;
  db.prepare('UPDATE requests SET internal_note = ?, updated_at = ? WHERE id = ?').run(note, nowIso(), r.id);
  log(req, 'request_note', { ref_no: r.ref_no });
  res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
});

adminRouter.post('/requests/:id/resolve', requirePerm('requests'), async (req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Request not found.' });
  const action = String(req.body?.action || '');
  const note = String(req.body?.note || '').trim().slice(0, 500);
  if (!['approve', 'reject', 'resolve'].includes(action)) return res.status(400).json({ error: 'Unknown action.' });
  if (r.status === 'resolved') return res.status(400).json({ error: 'Request is already resolved.' });
  const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
  const setStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'resolved';
  db.prepare('UPDATE requests SET status = ?, resolution_note = ?, resolved_at = CASE WHEN ? = \'resolved\' OR ? = \'rejected\' THEN ? ELSE resolved_at END, resolved_by = CASE WHEN ? != \'approved\' THEN ? ELSE resolved_by END, updated_at = ? WHERE id = ?').run(
    setStatus, note, setStatus, setStatus, nowIso(), setStatus, req.admin.email, nowIso(), r.id
  );
  if (r.type === 'cancel' && action === 'approve') {
    if (!['cancelled', 'delivered'].includes(order.status)) {
      db.prepare("UPDATE orders SET status = 'cancelled', cancel_reason = ?, updated_at = ? WHERE id = ?").run(r.reason || 'Customer cancellation', nowIso(), order.id);
      addEvent(order.id, 'cancelled', 'Cancellation approved (' + req.admin.email + ')');
      restoreOrderStock(order, 'Cancellation request ' + r.ref_no);
      await notifyCustomer(orderDetail(order.order_no), 'order_cancelled', { reason: r.reason || 'Cancellation request approved' });
    }
    db.prepare("UPDATE requests SET status = 'resolved', resolved_at = ?, resolved_by = ?, updated_at = ? WHERE id = ?").run(nowIso(), req.admin.email, nowIso(), r.id);
  } else if (r.type === 'return' && action === 'resolve') {
    // Item received and checked: put stock back now.
    if (r.variant_id && r.qty) adjustStock(r.variant_id, r.qty, 'return', 'Return received: ' + r.ref_no, { orderId: order.id, adminEmail: req.admin.email });
    addEvent(order.id, 'return_resolved', 'Return received and checked: ' + r.ref_no + ' (' + req.admin.email + ')');
  }
  const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
  await notifyCustomer(orderDetail(order.order_no), 'return_update', {
    ref_no: r.ref_no,
    request_status: updated.status,
    note: note || (action === 'approve' ? 'Your request is approved.' : action === 'reject' ? 'Your request was not approved.' : 'Your request is completed.'),
  });
  log(req, 'request_' + action, { ref_no: r.ref_no, type: r.type });
  res.json(updated);
});

adminRouter.post('/requests/:id/refund', requirePerm('requests'), async (req, res) => {
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
  if (!r) return res.status(404).json({ error: 'Request not found.' });
  if (['processing', 'refunded'].includes(r.refund_status)) return res.status(409).json({ error: 'A refund for this request is already processing or complete.' });
  const amount = Number(req.body?.amount ?? r.refund_amount ?? 0);
  if (!Number.isInteger(amount) || amount < 1) return res.status(400).json({ error: 'Please enter a refund amount.' });
  const mode = String(req.body?.mode || '');
  const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
  if (amount > order.total) return res.status(400).json({ error: 'Refund cannot be more than the order total.' });

  if (mode === 'gateway') {
    if (!order.razorpay_payment_id) return res.status(400).json({ error: 'This order has no verified online payment to refund. Use the manual refund option.' });
    if (!razorpayEnabled()) return res.status(503).json({ error: 'Razorpay keys are not configured on the server.' });
    try {
      const refund = await razorpayRefund(order.razorpay_payment_id, Math.round(amount * 100), { request: r.ref_no, order_no: order.order_no });
      const refundStatus = ['processed', 'pending', 'created'].includes(refund.status) ? (refund.status === 'processed' ? 'refunded' : 'processing') : 'processing';
      db.prepare('UPDATE requests SET refund_amount = ?, refund_status = ?, refund_mode = ?, refund_ref = ?, updated_at = ? WHERE id = ?').run(amount, refundStatus, 'gateway', refund.id || '', nowIso(), r.id);
      db.prepare('UPDATE orders SET payment_status = ?, updated_at = ? WHERE id = ?').run(refundStatus === 'refunded' ? 'refunded' : order.payment_status, nowIso(), order.id);
      addEvent(order.id, 'refund_' + refundStatus, `Gateway refund of Rs ${amount} (${refund.id}) by ${req.admin.email}`);
      await notifyCustomer(orderDetail(order.order_no), 'refund_update', { refund_status: refundStatus, refund_ref: refund.id || '-' });
      log(req, 'refund_gateway', { ref_no: r.ref_no, amount, refund_id: refund.id, provider_status: refund.status });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    } catch (err) {
      return res.status(502).json({ error: 'Razorpay refund failed: ' + String(err.message || err) });
    }
  }
  if (mode === 'manual') {
    const ref = String(req.body?.ref || '').trim().slice(0, 120);
    if (ref.length < 3) return res.status(400).json({ error: 'Please enter the refund reference (cash receipt no, UPI reference or bank transfer no).' });
    db.prepare("UPDATE requests SET refund_amount = ?, refund_status = 'refunded', refund_mode = 'manual', refund_ref = ?, updated_at = ? WHERE id = ?").run(amount, ref, nowIso(), r.id);
    db.prepare("UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
    addEvent(order.id, 'refunded', `Manual refund of Rs ${amount}, reference ${ref} (${req.admin.email})`);
    await notifyCustomer(orderDetail(order.order_no), 'refund_update', { refund_status: 'refunded', refund_ref: ref });
    log(req, 'refund_manual', { ref_no: r.ref_no, amount, ref });
    return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
  }
  return res.status(400).json({ error: 'Choose gateway or manual refund.' });
});

// ---------- payments & refunds ----------
adminRouter.get('/payments', requirePerm('payments'), (req, res) => {
  const filter = String(req.query.filter || '').trim();
  let sql = 'SELECT * FROM orders WHERE 1=1';
  const params = [];
  if (filter === 'paid') sql += " AND payment_status = 'paid'";
  else if (filter === 'pending') sql += " AND payment_status = 'pending'";
  else if (filter === 'failed') sql += " AND payment_status = 'failed'";
  else if (filter === 'cod') sql += " AND payment_method = 'cod'";
  else if (filter === 'refund_pending') sql += " AND id IN (SELECT order_id FROM requests WHERE refund_status IN ('pending','processing'))";
  else if (filter === 'refunded') sql += " AND payment_status = 'refunded'";
  sql += ' ORDER BY id DESC LIMIT 300';
  const rows = db.prepare(sql).all(...params);
  res.json(rows.map((o) => ({ ...o, payment_label: paymentLabel(o) })));
});

// ---------- reports & exports ----------
adminRouter.get('/reports', requirePerm('reports'), (req, res) => {
  const range = dateRange(req.query);
  const where = "WHERE status != 'cancelled'" + range.sql;
  const params = range.params;
  const summary = db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS gross, COALESCE(SUM(discount),0) AS discounts, COALESCE(SUM(delivery),0) AS delivery FROM orders ${where}`).get(...params);
  const collected = db.prepare(`SELECT COALESCE(SUM(total),0) AS s FROM orders WHERE payment_status = 'paid' AND status != 'cancelled'${range.sql}`).get(...params).s;
  const refunded = db.prepare("SELECT COALESCE(SUM(refund_amount),0) AS s FROM requests WHERE refund_status = 'refunded'" + (range.from ? ' AND date(created_at) >= date(?)' : '') + (range.to ? ' AND date(created_at) <= date(?)' : ''), ...(range.from ? [range.from] : []), ...(range.to ? [range.to] : [])).s;
  const byStatus = db.prepare(`SELECT status, COUNT(*) AS c FROM orders ${range.sql ? 'WHERE 1=1' + range.sql : ''} GROUP BY status`).all(...params);
  const byPayment = db.prepare(`SELECT payment_method, payment_status, COUNT(*) AS c, COALESCE(SUM(total),0) AS amount FROM orders ${where} GROUP BY payment_method, payment_status`).all(...params);
  const byProduct = db.prepare(
    `SELECT oi.product_id, oi.variant_id, oi.name, oi.variant_label, SUM(oi.qty) AS qty, SUM(oi.price * oi.qty) AS amount
     FROM order_items oi JOIN orders o ON o.id = oi.order_id ${where} GROUP BY oi.product_id, oi.variant_id, oi.name, oi.variant_label ORDER BY qty DESC`
  ).all(...params);
  const cancellations = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE status = \'cancelled\'' + range.sql).get(...params).c;
  const requests = db.prepare(
    "SELECT type, COUNT(*) AS c, COALESCE(SUM(refund_amount),0) AS refunds FROM requests" + (range.from || range.to ? ' WHERE 1=1' + (range.from ? ' AND date(created_at) >= date(?)' : '') + (range.to ? ' AND date(created_at) <= date(?)' : '') : '') + ' GROUP BY type',
    ...params
  ).all();
  const feedback = db.prepare('SELECT rating, COUNT(*) AS c FROM feedback' + (range.from || range.to ? ' WHERE 1=1' + (range.from ? ' AND date(created_at) >= date(?)' : '') + (range.to ? ' AND date(created_at) <= date(?)' : '') : '') + ' GROUP BY rating', ...params).all();
  const failedNotifications = db.prepare("SELECT channel, COUNT(*) AS c FROM notifications WHERE status = 'failed'" + (range.from ? ' AND date(created_at) >= date(?)' : '') + (range.to ? ' AND date(created_at) <= date(?)' : ''), ...params).all();
  const lowStock = db.prepare('SELECT p.name, v.label, v.stock, v.low_stock_limit FROM variants v JOIN products p ON p.id = v.product_id WHERE p.archived = 0 AND v.active = 1 AND v.stock IS NOT NULL AND v.stock <= v.low_stock_limit ORDER BY v.stock').all();
  const daily = db.prepare(
    `SELECT date(created_at) AS day, COUNT(*) AS orders, COALESCE(SUM(total),0) AS total FROM orders ${where} GROUP BY date(created_at) ORDER BY day DESC LIMIT 31`
  ).all(...params);
  res.json({
    range: { from: range.from, to: range.to },
    summary: { ...summary, collected, refunded, net: collected - refunded },
    byStatus, byPayment, byProduct, cancellations, requests, feedback, failedNotifications, lowStock, daily,
  });
});

adminRouter.get('/reports.csv', requirePerm('reports'), (req, res) => {
  const type = String(req.query.type || 'sales');
  const range = dateRange(req.query);
  const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  let header = [];
  let rows = [];
  if (type === 'products') {
    header = ['Product', 'Variant', 'Quantity sold', 'Sales amount (Rs)'];
    rows = db.prepare("SELECT oi.name, oi.variant_label, SUM(oi.qty) AS qty, SUM(oi.price * oi.qty) AS amount FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status != 'cancelled'" + range.sql.replace('created_at', 'o.created_at') + ' GROUP BY oi.product_id, oi.variant_id, oi.name, oi.variant_label ORDER BY qty DESC').all(...range.params).map((r) => [r.name, r.variant_label, r.qty, r.amount]);
  } else if (type === 'inventory') {
    header = ['Product', 'Variant', 'Stock', 'Low stock limit', 'Tracked'];
    rows = db.prepare('SELECT p.name, v.label, v.stock, v.low_stock_limit FROM variants v JOIN products p ON p.id = v.product_id WHERE p.archived = 0 ORDER BY p.id').all().map((r) => [r.name, r.label, r.stock === null ? 'Not tracked' : r.stock, r.low_stock_limit, r.stock === null ? 'No' : 'Yes']);
  } else if (type === 'feedback') {
    header = ['Date', 'Order', 'Rating', 'Comment', 'Status'];
    rows = db.prepare('SELECT f.created_at, o.order_no, f.rating, f.comment, f.status FROM feedback f LEFT JOIN orders o ON o.id = f.order_id ORDER BY f.id DESC').all().map((r) => [r.created_at, r.order_no || '', r.rating, r.comment || '', r.status]);
  } else {
    header = ['Order no', 'Date (UTC)', 'Status', 'Payment method', 'Payment status', 'Subtotal', 'Discount', 'Delivery', 'Total', 'Collected'];
    const where = range.sql ? 'WHERE 1=1' + range.sql : '';
    rows = db.prepare(`SELECT * FROM orders ${where} ORDER BY id DESC`).all(...range.params).map((o) => [o.order_no, o.created_at, STATUS_LABELS[o.status] || o.status, o.payment_method, o.payment_status, o.subtotal, o.discount, o.delivery, o.total, o.payment_status === 'paid' ? o.total : 0]);
  }
  const csv = [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="jaiswal-${type}-report.csv"`);
  res.send('\uFEFF' + csv);
});

adminRouter.get('/reports.pdf', requirePerm('reports'), async (req, res) => {
  const range = dateRange(req.query);
  const where = "WHERE status != 'cancelled'" + range.sql;
  const summary = db.prepare(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS gross, COALESCE(SUM(discount),0) AS discount FROM orders ${where}`).get(...range.params);
  const paid = db.prepare(`SELECT COALESCE(SUM(total),0) AS s FROM orders WHERE payment_status = 'paid' AND status != 'cancelled'${range.sql}`).get(...range.params).s;
  const byProduct = db.prepare(`SELECT oi.name, oi.variant_label, SUM(oi.qty) AS qty, SUM(oi.price * oi.qty) AS amount FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status != 'cancelled'${range.sql.replace('created_at', 'o.created_at')} GROUP BY oi.product_id, oi.variant_id ORDER BY qty DESC LIMIT 40`).all(...range.params);
  const PDFDocument = (await import('pdfkit')).default;
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="jaiswal-report.pdf"');
  doc.pipe(res);
  doc.fontSize(18).fillColor('#0f766e').text('Jaiswal Utensils - Sales report');
  doc.fontSize(10).fillColor('#374151').text(`Date range: ${range.from || 'all'} to ${range.to || 'today'} (UTC)`);
  doc.moveDown(1);
  doc.fontSize(11).fillColor('#111827').text(`Orders (excluding cancelled): ${summary.orders}`);
  doc.text(`Gross sales: Rs ${summary.gross}`);
  doc.text(`Discounts: Rs ${summary.discount}`);
  doc.text(`Payments collected: Rs ${paid}`);
  doc.moveDown(1);
  doc.fontSize(12).text('Product sales');
  doc.moveDown(0.4);
  doc.fontSize(10).fillColor('#374151');
  if (!byProduct.length) doc.text('No sales in this range.');
  for (const p of byProduct) doc.text(`${p.name} (${p.variant_label}) - ${p.qty} sold - Rs ${p.amount}`);
  doc.end();
});

// ---------- backup ----------
adminRouter.get('/backup', requirePerm('settings'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can download a backup.' });
  const file = path.join(os.tmpdir(), `ju-backup-${Date.now()}.db`);
  try {
    db.prepare('VACUUM INTO ?').run(file);
  } catch (err) {
    return res.status(500).json({ error: 'Backup failed: ' + err.message });
  }
  log(req, 'backup_download', {});
  res.download(file, `jaiswal-utensils-backup-${new Date().toISOString().slice(0, 10)}.db`, () => {
    try { fs.unlinkSync(file); } catch {}
  });
});

adminRouter.use('/', catalogRouter);

// Fallback for unknown admin API paths
adminRouter.use((req, res) => res.status(404).json({ error: 'Admin API not found.' }));

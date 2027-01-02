import crypto from 'node:crypto';
import { db, nowIso } from './db.js';
import { config, sendEmail, sendWhatsAppOrder } from './services.js';

// ---------- Order status model (shared by customer tracking and owner panel) ----------
export const ORDER_STATUSES = [
  'payment_pending',
  'placed',
  'confirmed',
  'processing',
  'packing',
  'packed',
  'ready_for_dispatch',
  'shipped',
  'out_for_delivery',
  'delivered',
  'cancelled',
  'delivery_failed',
  'customer_unavailable',
  'delivery_rescheduled',
  'shipment_delayed',
  'returned_to_sender',
];

export const STATUS_LABELS = {
  payment_pending: 'Payment pending',
  placed: 'New order (pending confirmation)',
  confirmed: 'Confirmed',
  processing: 'Processing',
  packing: 'Packing in progress',
  packed: 'Packed',
  ready_for_dispatch: 'Ready for dispatch',
  shipped: 'Shipped',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  delivery_failed: 'Delivery attempt failed',
  customer_unavailable: 'Customer unavailable',
  delivery_rescheduled: 'Delivery rescheduled',
  shipment_delayed: 'Shipment delayed',
  returned_to_sender: 'Returned to sender',
};

export const PAYMENT_STATUSES = ['pending', 'cod', 'paid', 'failed', 'refunded'];

// Customer tracking timeline stages. Only stages that apply to the order are shown.
export const TRACK_STAGES = [
  { key: 'placed', label: 'Order placed', text: 'Your order has been placed.' },
  { key: 'confirmed', label: 'Order confirmed', text: 'The shop has confirmed your order.' },
  { key: 'processing', label: 'Processing', text: 'Your order is being processed.' },
  { key: 'packing', label: 'Packing', text: 'Your order is being packed.' },
  { key: 'packed', label: 'Packed', text: 'Your order is packed.' },
  { key: 'ready_for_dispatch', label: 'Ready for dispatch', text: 'Your order is ready for dispatch.' },
  { key: 'shipped', label: 'Shipped', text: 'Your order has been shipped.' },
  { key: 'out_for_delivery', label: 'Out for delivery', text: 'Your order is out for delivery.' },
  { key: 'delivered', label: 'Delivered', text: 'Your order has been delivered.' },
];

export const STATUS_RANK = Object.fromEntries(TRACK_STAGES.map((s, i) => [s.key, i]));

// Which status changes send a customer message, and which template to use.
export const STATUS_NOTIFY = {
  placed: 'order_confirmed',
  confirmed: 'order_confirmed',
  processing: 'order_processing',
  packing: 'order_processing',
  packed: 'order_packed',
  ready_for_dispatch: 'order_packed',
  shipped: 'order_shipped',
  out_for_delivery: 'order_out_for_delivery',
  delivered: 'order_delivered',
  cancelled: 'order_cancelled',
};

// ---------- Settings ----------
const DEFAULT_SETTINGS = {
  store_name: 'Jaiswal Utensils',
  store_phone: '',
  store_whatsapp: '',
  upi_vpa: '9621574734@fam',
  upi_payee_name: 'Jaiswal Utensils',
  store_email: 'jaiswalutensils@gmail.com',
  store_address: 'Jaiswal Utensils, Maharajganj, Uttar Pradesh',
  business_hours: '',
  announcement: '',
  delivery_fee: '50',
  free_delivery_threshold: '999',
  cod_limit: '',
  cancellation_window: 'Orders can be cancelled before they are packed.',
  return_policy:
    'Returns are accepted for wrong, damaged, defective or incorrect size items. Request a return within 2 days of delivery with the order number. Items must be unused and in original packing. Refunds are issued after we receive and check the item.',
  refund_policy:
    'Prepaid refunds go back to the original payment method through the payment gateway. Cash on Delivery refunds are sent by the shop after approval. A refund is complete only after the payment provider or shop confirms it.',
  privacy_policy:
    'We collect only the details needed to deliver your order: name, phone, address and email if you give it. Logged-in activity (viewed products, cart actions and orders) is used to improve the shop. We do not sell customer data. You can ask us to delete your account details by contacting the shop.',
  terms:
    'By placing an order you agree to give correct delivery details and to pay the confirmed amount. Prices and stock are checked again before the order is accepted. Courier delays are outside our control.',
  shipping_policy:
    'Delivery is available in Maharajganj and by courier to other places. For courier orders outside Maharajganj we contact you to confirm the courier charge before dispatch.',
};

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  if (!out.cod_limit) out.cod_limit = String(config.codLimit);
  return out;
}

export function getSetting(key) {
  return getSettings()[key];
}

export function publicSettings() {
  const s = getSettings();
  return {
    storeName: s.store_name,
    whatsapp: s.store_whatsapp,
    email: s.store_email,
    address: s.store_address,
    businessHours: s.business_hours,
    announcement: s.announcement,
    deliveryFee: Number(s.delivery_fee) || 0,
    freeDeliveryThreshold: s.free_delivery_threshold ? Number(s.free_delivery_threshold) : null,
    codLimit: Number(s.cod_limit) || config.codLimit,
    policies: {
      cancellation: s.cancellation_window,
      return: s.return_policy,
      refund: s.refund_policy,
      privacy: s.privacy_policy,
      terms: s.terms,
      shipping: s.shipping_policy,
    },
  };
}

export function saveSettings(values, adminEmail) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = getSettings();
    db.prepare('INSERT INTO settings_history (snapshot, admin_email, created_at) VALUES (?, ?, ?)').run(JSON.stringify(current), adminEmail || null, nowIso());
    const stmt = db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );
    for (const [k, v] of Object.entries(values)) {
      if (!(k in DEFAULT_SETTINGS)) continue;
      let val = String(v ?? '').trim();
      if (val.length > 5000) val = val.slice(0, 5000);
      if (['delivery_fee', 'free_delivery_threshold', 'cod_limit'].includes(k) && val !== '' && !/^\d+$/.test(val)) {
        throw new Error('Numeric settings must be whole numbers.');
      }
      stmt.run(k, val, nowIso());
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return getSettings();
}

// ---------- Message templates ----------
const DEFAULT_TEMPLATES = {
  order_confirmed: {
    name: 'Order confirmed',
    subject: 'Order {{order_no}} confirmed - Jaiswal Utensils',
    body: 'Hello {{customer_name}}, your Jaiswal Utensils order {{order_no}} is confirmed. Total: Rs {{total}} ({{payment_method}}). Track your order: {{tracking_link}}',
  },
  payment_received: {
    name: 'Payment received',
    subject: 'Payment received for order {{order_no}}',
    body: 'Hello {{customer_name}}, we received Rs {{total}} for order {{order_no}}. Thank you. Track your order: {{tracking_link}}',
  },
  order_processing: {
    name: 'Order processing',
    subject: 'Order {{order_no}} is being processed',
    body: 'Hello {{customer_name}}, your order {{order_no}} is being processed. Track your order: {{tracking_link}}',
  },
  order_packed: {
    name: 'Order packed',
    subject: 'Order {{order_no}} is packed',
    body: 'Hello {{customer_name}}, your order {{order_no}} is packed and will be dispatched soon. Track your order: {{tracking_link}}',
  },
  order_shipped: {
    name: 'Order shipped',
    subject: 'Order {{order_no}} has been shipped',
    body: 'Hello {{customer_name}}, your order {{order_no}} has been shipped. Courier: {{courier_name}}, tracking number: {{awb}}. Track your order: {{tracking_link}}',
  },
  order_out_for_delivery: {
    name: 'Order out for delivery',
    subject: 'Order {{order_no}} is out for delivery',
    body: 'Hello {{customer_name}}, your order {{order_no}} is out for delivery. Track your order: {{tracking_link}}',
  },
  order_delivered: {
    name: 'Order delivered',
    subject: 'Order {{order_no}} delivered',
    body: 'Hello {{customer_name}}, your order {{order_no}} has been delivered. Thank you for shopping with Jaiswal Utensils.',
  },
  order_cancelled: {
    name: 'Order cancelled',
    subject: 'Order {{order_no}} cancelled',
    body: 'Hello {{customer_name}}, your order {{order_no}} has been cancelled. Reason: {{reason}}. Contact us at {{shop_email}} for help.',
  },
  return_update: {
    name: 'Return or cancellation request update',
    subject: 'Update on request {{ref_no}} for order {{order_no}}',
    body: 'Hello {{customer_name}}, your request {{ref_no}} for order {{order_no}} is now: {{request_status}}. {{note}}',
  },
  refund_update: {
    name: 'Refund update',
    subject: 'Refund update for order {{order_no}}',
    body: 'Hello {{customer_name}}, refund status for order {{order_no}}: {{refund_status}}. Reference: {{refund_ref}}.',
  },
};

export function ensureTemplates() {
  const ins = db.prepare('INSERT OR IGNORE INTO templates (key, name, subject, body, enabled) VALUES (?, ?, ?, ?, 1)');
  for (const [key, t] of Object.entries(DEFAULT_TEMPLATES)) ins.run(key, t.name, t.subject, t.body);
}

export function renderTemplate(text, vars) {
  return String(text || '').replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

// ---------- Owner notification centre ----------
export function notifyOwner(type, title, body, link) {
  try {
    db.prepare('INSERT INTO owner_notifications (type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?)').run(type, title, body || '', link || '', nowIso());
  } catch (err) {
    console.error('notifyOwner failed', err.message);
  }
}

// ---------- Audit log ----------
export function audit(adminEmail, adminRole, action, details) {
  try {
    db.prepare('INSERT INTO audit_log (admin_email, admin_role, action, details, created_at) VALUES (?, ?, ?, ?, ?)').run(
      adminEmail || null,
      adminRole || null,
      action,
      details ? JSON.stringify(details).slice(0, 2000) : null,
      nowIso()
    );
  } catch {
    /* never break an action because of the log */
  }
}

// ---------- Stock adjustment ----------
export function adjustStock(variantId, delta, type, reason, { orderId = null, adminEmail = null } = {}) {
  const v = db.prepare('SELECT v.*, p.name, p.cod_allowed FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?').get(variantId);
  if (!v) return null;
  const before = v.stock;
  if (v.stock !== null) {
    // Manual adjustments are clamped at zero. Sale deductions use the guarded UPDATE elsewhere.
    const next = type === 'sale' ? Math.max(0, v.stock + delta) : Math.max(0, v.stock + delta);
    db.prepare('UPDATE variants SET stock = ? WHERE id = ?').run(next, variantId);
    db.prepare('INSERT INTO stock_adjustments (variant_id, delta, type, reason, order_id, admin_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      variantId,
      delta,
      type,
      reason || '',
      orderId,
      adminEmail,
      nowIso()
    );
    const after = next;
    checkStockAlerts(variantsRow(variantId), before, after);
  } else if (type === 'manual' || type === 'restock' || type === 'damage' || type === 'return' || type === 'stocktake') {
    // Starting to track stock for a variant that had no count
    db.prepare('UPDATE variants SET stock = ? WHERE id = ?').run(Math.max(0, delta), variantId);
    db.prepare('INSERT INTO stock_adjustments (variant_id, delta, type, reason, order_id, admin_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      variantId,
      delta,
      type,
      reason || '',
      orderId,
      adminEmail,
      nowIso()
    );
    checkStockAlerts(variantsRow(variantId), null, Math.max(0, delta));
  }
  return variantsRow(variantId);
}

function variantsRow(id) {
  return db.prepare('SELECT v.*, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?').get(id);
}

export function checkStockAlerts(v, before, after) {
  if (!v || after === null || after === undefined) return;
  const limit = v.low_stock_limit ?? 2;
  const label = `${v.name} (${v.label})`;
  if (after <= 0 && (before === null || before > 0)) {
    notifyOwner('out_of_stock', 'Out of stock', `${label} is now out of stock.`, '/admin#inventory');
  } else if (after > 0 && after <= limit && (before === null || before > limit)) {
    notifyOwner('low_stock', 'Low stock', `${label}: only ${after} unit${after === 1 ? '' : 's'} left.`, '/admin#inventory');
  } else if (before !== null && before !== undefined && after < before && before - after > 1 && after > limit) {
    notifyOwner('stock_change', 'Stock reduced', `${label}: stock changed from ${before} to ${after}.`, '/admin#inventory');
  }
}

// ---------- Customer notifications ----------
export async function notifyCustomer(order, templateKey, extraVars = {}) {
  if (!order) return;
  const tpl = db.prepare('SELECT * FROM templates WHERE key = ?').get(templateKey);
  if (tpl && !tpl.enabled) return;
  const customer = order.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(order.customer_id) : null;
  const email = order.email || customer?.email || '';
  const vars = {
    order_no: order.order_no,
    customer_name: order.contact_name || 'Customer',
    total: order.total,
    payment_method: paymentLabelText(order),
    tracking_link: `${config.publicUrl}/order.html?order=${encodeURIComponent(order.order_no)}`,
    courier_name: order.courier_name || 'courier',
    awb: order.awb || '',
    reason: order.cancel_reason || extraVars.reason || '',
    shop_email: config.shopEmail,
    ...extraVars,
  };
  const subject = renderTemplate(tpl?.subject || `Update for order ${order.order_no}`, vars);
  const bodyText = renderTemplate(tpl?.body || `Update for order ${order.order_no}: ${vars.tracking_link}`, vars);

  // Prevent duplicate messages for the same status change: one email per order + template key.
  if (email) {
    const dup = db.prepare("SELECT id FROM notifications WHERE order_id = ? AND channel = 'email' AND subject = ? AND status = 'sent'").get(order.id, subject);
    if (!dup) {
      const result = await sendEmail({ to: email, subject, text: bodyText });
      db.prepare('INSERT INTO notifications (channel, to_address, subject, body, status, error, order_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        'email',
        email,
        subject,
        bodyText,
        result.status,
        result.error || null,
        order.id,
        nowIso()
      );
      if (result.status === 'failed') notifyOwner('notification_failed', 'Email not sent', `${subject} to ${email}: ${result.error}`, '/admin#notifications');
    }
  }
  const waTo = `91${String(order.phone).replace(/\D/g, '').slice(-10)}`;
  const dupWa = db.prepare("SELECT id FROM notifications WHERE order_id = ? AND channel = 'whatsapp' AND subject = ? AND status = 'sent'").get(order.id, subject);
  if (!dupWa) {
    const result = await sendWhatsAppOrder({
      to: waTo,
      orderNo: order.order_no,
      items: `${STATUS_LABELS[order.status] || order.status}`,
      total: order.total,
      paymentMethod: paymentLabelText(order),
      link: vars.tracking_link,
    });
    db.prepare('INSERT INTO notifications (channel, to_address, subject, body, status, error, order_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'whatsapp',
      waTo,
      subject,
      bodyText,
      result.status,
      result.error || null,
      order.id,
      nowIso()
    );
    if (result.status === 'failed') notifyOwner('notification_failed', 'WhatsApp not sent', `${subject} to ${waTo}: ${result.error}`, '/admin#notifications');
  }
}

export function paymentLabelText(order) {
  if (order.payment_method === 'cod') return order.payment_status === 'paid' ? 'Cash on Delivery (paid)' : 'Cash on Delivery';
  if (order.payment_method === 'upi') return order.payment_status === 'paid' ? 'UPI (paid)' : 'UPI (payment pending)';
  return order.payment_status === 'paid' ? 'Online (paid)' : 'Online (payment pending)';
}

// ---------- Reference numbers ----------
export function nextRefNo(prefix, table, column) {
  const year = new Date().getFullYear();
  const p = `${prefix}-${year}-`;
  const last = db.prepare(`SELECT ${column} AS v FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`).get(p + '%');
  const seq = last ? Number(String(last.v).slice(p.length)) || 0 : 0;
  return p + String(seq + 1).padStart(4, '0');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
    const expected = Buffer.from(hashHex, 'hex');
    return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
  } catch {
    return false;
  }
}

import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import multer from 'multer';
import { db, nowIso, DB_PATH } from './db.js';
import { cacheInvalidateProducts } from './cache.js';
import { config, sendEmail, razorpayEnabled } from './services.js';
import { getSettings, saveSettings, notifyOwner, audit, hashPassword, verifyPassword, nextRefNo } from './store.js';
import { uploadMedia } from './uploads.js';
import { requirePerm } from './admin.js';

export const catalogRouter = express.Router();

function productOut(p) {
  const variants = db.prepare('SELECT id, product_id, label, price, mrp, stock, active, sku, image, cod_allowed, low_stock_limit FROM variants WHERE product_id = ? ORDER BY id').all(p.id);
  const cat = p.category_id ? db.prepare('SELECT id, name, slug FROM categories WHERE id = ?').get(p.category_id) : null;
  let images = [];
  try { images = JSON.parse(p.images_json || '[]'); } catch { images = []; }
  if (p.image && !images.includes(p.image)) images.unshift(p.image);
  return {
    id: p.id, name: p.name, slug: p.slug, description: p.description, image: p.image, images,
    brand: p.brand || '', model: p.model || '', specifications: p.specifications || '', material: p.material || '',
    colour: p.colour || '', weight: p.weight || '', capacity: p.capacity || '', sku: p.sku || '',
    featured: !!p.featured, new_arrival: !!p.new_arrival, best_seller: !!p.best_seller, archived: !!p.archived,
    active: !!p.active, category: cat || null, category_id: p.category_id,
    delivery_charge: p.delivery_charge, cod_allowed: !!p.cod_allowed, video_url: p.video_url || '', audio_url: p.audio_url || '',
    variants: variants.map((v) => ({
      id: v.id, label: v.label, price: v.price, mrp: v.mrp, stock: v.stock, sku: v.sku || '', image: v.image || '',
      cod_allowed: v.cod_allowed === null || v.cod_allowed === undefined ? !!p.cod_allowed : !!v.cod_allowed,
      low_stock_limit: v.low_stock_limit ?? 2, active: !!v.active,
      in_stock: v.stock === null ? true : v.stock > 0,
    })),
  };
}

function slugify(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'product'; }

function uniqueSlug(base, excludeId) {
  let slug = base;
  let n = 1;
  while (true) {
    const existing = db.prepare('SELECT id FROM products WHERE slug = ?').get(slug);
    if (!existing || existing.id === excludeId) return slug;
    slug = base + '-' + (++n);
  }
}

function readProductBody(body, existing = null) {
  const out = {};
  if (body.name !== undefined || !existing) {
    const name = String(body.name || '').trim();
    if (name.length < 2) return { error: 'Product name is required.' };
    out.name = name;
    out.slug = existing ? existing.slug : uniqueSlug(slugify(name));
  }
  if (body.description !== undefined) out.description = String(body.description || '').trim();
  if (body.image !== undefined) out.image = String(body.image || '').trim();
  if (body.images !== undefined) out.images_json = JSON.stringify(Array.isArray(body.images) ? body.images.map(String) : []);
  if (body.category_id !== undefined) out.category_id = body.category_id ? Number(body.category_id) : null;
  if (body.delivery_charge !== undefined) out.delivery_charge = Math.max(0, Math.round(Number(body.delivery_charge) || 0));
  if (body.cod_allowed !== undefined) out.cod_allowed = body.cod_allowed ? 1 : 0;
  if (body.active !== undefined) out.active = body.active ? 1 : 0;
  if (body.archived !== undefined) out.archived = body.archived ? 1 : 0;
  if (body.featured !== undefined) out.featured = body.featured ? 1 : 0;
  if (body.new_arrival !== undefined) out.new_arrival = body.new_arrival ? 1 : 0;
  if (body.best_seller !== undefined) out.best_seller = body.best_seller ? 1 : 0;
  if (body.brand !== undefined) out.brand = String(body.brand || '').trim();
  if (body.model !== undefined) out.model = String(body.model || '').trim();
  if (body.specifications !== undefined) out.specifications = String(body.specifications || '').trim();
  if (body.material !== undefined) out.material = String(body.material || '').trim();
  if (body.colour !== undefined) out.colour = String(body.colour || '').trim();
  if (body.weight !== undefined) out.weight = String(body.weight || '').trim();
  if (body.capacity !== undefined) out.capacity = String(body.capacity || '').trim();
  if (body.sku !== undefined) out.sku = String(body.sku || '').trim();
  if (body.video_url !== undefined) out.video_url = String(body.video_url || '').trim();
  if (body.audio_url !== undefined) out.audio_url = String(body.audio_url || '').trim();
  return { data: out };
}

// ---------- products ----------
catalogRouter.get('/products', requirePerm('products'), (req, res) => {
  const archived = req.query.archived === '1';
  const rows = db.prepare(`SELECT * FROM products WHERE archived = ? ORDER BY id`).all(archived ? 1 : 0);
  res.json(rows.map(productOut));
});

catalogRouter.get('/products/:id', requirePerm('products'), (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Product not found.' });
  res.json(productOut(p));
});

catalogRouter.post('/products', requirePerm('products'), (req, res) => {
  const parsed = readProductBody(req.body || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;
  const info = db.prepare(
    `INSERT INTO products (category_id, name, slug, description, image, images_json, delivery_charge, cod_allowed, active, brand, model, specifications, material, colour, weight, capacity, sku, featured, new_arrival, best_seller, archived, video_url, audio_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    d.category_id ?? null, d.name, d.slug, d.description ?? '', d.image ?? '', d.images_json ?? '[]',
    d.delivery_charge ?? 50, d.cod_allowed ?? 1, d.active ?? 1, d.brand ?? '', d.model ?? '', d.specifications ?? '',
    d.material ?? '', d.colour ?? '', d.weight ?? '', d.capacity ?? '', d.sku ?? '', d.featured ?? 0,
    d.new_arrival ?? 0, d.best_seller ?? 0, d.archived ?? 0, d.video_url ?? '', d.audio_url ?? ''
  );
  const id = Number(info.lastInsertRowid);
  for (const v of (req.body?.variants || [])) {
    db.prepare('INSERT INTO variants (product_id, label, price, mrp, stock, active, sku, image, cod_allowed, low_stock_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id, String(v.label || '').trim(), Number(v.price), Number(v.mrp), v.stock === null || v.stock === undefined ? null : Number(v.stock),
      v.active === false ? 0 : 1, String(v.sku || '').trim(), String(v.image || '').trim(),
      v.cod_allowed === null || v.cod_allowed === undefined ? null : (v.cod_allowed ? 1 : 0), Number(v.low_stock_limit ?? 2)
    );
  }
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'product_create', { id, name: d.name });
  res.status(201).json(productOut(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
});

catalogRouter.patch('/products/:id', requirePerm('products'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Product not found.' });
  const parsed = readProductBody(req.body || {}, existing);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;
  const fields = Object.keys(d);
  if (fields.length) {
    const sql = 'UPDATE products SET ' + fields.map((f) => f + ' = ?').join(', ') + ', updated_at = ? WHERE id = ?';
    db.prepare(sql).run(...fields.map((f) => d[f]), nowIso(), id);
  }
  if (Array.isArray(req.body?.variants)) {
    const existingIds = db.prepare('SELECT id FROM variants WHERE product_id = ?').all(id).map((r) => r.id);
    const incoming = req.body.variants;
    for (const v of incoming) {
      const vid = v.id ? Number(v.id) : null;
      if (vid && existingIds.includes(vid)) {
        db.prepare('UPDATE variants SET label = ?, price = ?, mrp = ?, stock = ?, active = ?, sku = ?, image = ?, cod_allowed = ?, low_stock_limit = ? WHERE id = ?').run(
          String(v.label || '').trim(), Number(v.price), Number(v.mrp),
          v.stock === null || v.stock === undefined ? null : Number(v.stock),
          v.active === false ? 0 : 1, String(v.sku || '').trim(), String(v.image || '').trim(),
          v.cod_allowed === null || v.cod_allowed === undefined ? null : (v.cod_allowed ? 1 : 0),
          Number(v.low_stock_limit ?? 2), vid
        );
      } else {
        db.prepare('INSERT INTO variants (product_id, label, price, mrp, stock, active, sku, image, cod_allowed, low_stock_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          id, String(v.label || '').trim(), Number(v.price), Number(v.mrp),
          v.stock === null || v.stock === undefined ? null : Number(v.stock),
          v.active === false ? 0 : 1, String(v.sku || '').trim(), String(v.image || '').trim(),
          v.cod_allowed === null || v.cod_allowed === undefined ? null : (v.cod_allowed ? 1 : 0),
          Number(v.low_stock_limit ?? 2)
        );
      }
    }
    // Deactivate variants not in the list (keep historical orders).
    const incomingIds = incoming.map((v) => (v.id ? Number(v.id) : null)).filter(Boolean);
    for (const vid of existingIds) {
      if (!incomingIds.includes(vid)) db.prepare('UPDATE variants SET active = 0 WHERE id = ?').run(vid);
    }
  }
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'product_update', { id, fields });
  res.json(productOut(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
});

catalogRouter.post('/products/:id/duplicate', requirePerm('products'), (req, res) => {
  const id = Number(req.params.id);
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!p) return res.status(404).json({ error: 'Product not found.' });
  const slug = uniqueSlug(slugify(p.name) + '-copy');
  const info = db.prepare(
    `INSERT INTO products (category_id, name, slug, description, image, images_json, delivery_charge, cod_allowed, active, brand, model, specifications, material, colour, weight, capacity, sku, featured, new_arrival, best_seller, archived, video_url, audio_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(p.category_id, p.name + ' (copy)', slug, p.description, p.image, p.images_json, p.delivery_charge, p.cod_allowed, p.brand, p.model, p.specifications, p.material, p.colour, p.weight, p.capacity, p.sku, p.featured, p.new_arrival, p.best_seller, p.video_url, p.audio_url);
  const newId = Number(info.lastInsertRowid);
  const variants = db.prepare('SELECT * FROM variants WHERE product_id = ?').all(id);
  for (const v of variants) {
    db.prepare('INSERT INTO variants (product_id, label, price, mrp, stock, active, sku, image, cod_allowed, low_stock_limit) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)').run(
      newId, v.label, v.price, v.mrp, v.stock, v.sku, v.image, v.cod_allowed, v.low_stock_limit
    );
  }
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'product_duplicate', { from: id, to: newId });
  res.status(201).json(productOut(db.prepare('SELECT * FROM products WHERE id = ?').get(newId)));
});

catalogRouter.post('/products/:id/archive', requirePerm('products'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE products SET archived = 1, active = 0, updated_at = ? WHERE id = ?').run(nowIso(), id);
  db.prepare('UPDATE variants SET active = 0 WHERE product_id = ?').run(id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'product_archive', { id });
  res.json({ ok: true });
});

catalogRouter.post('/products/:id/restore', requirePerm('products'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE products SET archived = 0, active = 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'product_restore', { id });
  res.json({ ok: true });
});

// ---------- categories ----------
catalogRouter.get('/categories', requirePerm('products'), (req, res) => {
  const rows = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.archived = 0) AS product_count FROM categories c ORDER BY c.id').all();
  res.json(rows);
});

catalogRouter.post('/categories', requirePerm('products'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 2) return res.status(400).json({ error: 'Category name is required.' });
  const slug = slugify(name);
  const info = db.prepare('INSERT INTO categories (name, slug, parent_id) VALUES (?, ?, ?)').run(name, slug, req.body?.parent_id ? Number(req.body.parent_id) : null);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'category_create', { id: info.lastInsertRowid, name });
  res.status(201).json(db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(info.lastInsertRowid)));
});

catalogRouter.patch('/categories/:id', requirePerm('products'), (req, res) => {
  const id = Number(req.params.id);
  const name = req.body?.name !== undefined ? String(req.body.name).trim() : null;
  const parentId = req.body?.parent_id !== undefined ? (req.body.parent_id ? Number(req.body.parent_id) : null) : undefined;
  if (name) db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, id);
  if (parentId !== undefined) db.prepare('UPDATE categories SET parent_id = ? WHERE id = ?').run(parentId, id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'category_update', { id });
  res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
});

catalogRouter.delete('/categories/:id', requirePerm('products'), (req, res) => {
  const id = Number(req.params.id);
  const count = db.prepare('SELECT COUNT(*) AS c FROM products WHERE category_id = ?').get(id).c;
  if (count > 0) return res.status(400).json({ error: 'Move or delete the products in this category first.' });
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'category_delete', { id });
  res.json({ ok: true });
});

// ---------- inventory ----------
catalogRouter.get('/inventory', requirePerm('inventory'), (req, res) => {
  const rows = db.prepare(
    `SELECT v.id AS variant_id, v.label, v.price, v.mrp, v.stock, v.low_stock_limit, v.active, v.sku, v.image, p.id AS product_id, p.name AS product_name, p.archived
     FROM variants v JOIN products p ON p.id = v.product_id
     WHERE p.archived = 0 ORDER BY p.name, v.id`
  ).all();
  const recent = db.prepare('SELECT sa.*, v.label, p.name AS product_name FROM stock_adjustments sa JOIN variants v ON v.id = sa.variant_id JOIN products p ON p.id = v.product_id ORDER BY sa.id DESC LIMIT 40').all();
  res.json({ items: rows, adjustments: recent });
});

catalogRouter.post('/inventory/adjust', requirePerm('inventory'), (req, res) => {
  const variantId = Number(req.params.variantId || req.body?.variant_id);
  const mode = String(req.body?.mode || 'add');
  const value = Number(req.body?.value);
  const type = String(req.body?.type || 'manual');
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Please give a reason for the stock change.' });
  if (!Number.isInteger(value)) return res.status(400).json({ error: 'Stock value must be a whole number.' });
  const v = db.prepare('SELECT * FROM variants WHERE id = ?').get(variantId);
  if (!v) return res.status(404).json({ error: 'Variant not found.' });
  const delta = mode === 'set' ? value - (v.stock ?? 0) : value;
  adjustStock(variantId, delta, type, reason, { adminEmail: req.admin.email });
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'stock_adjust', { variant_id: variantId, mode, value, delta, type, reason });
  res.json({ ok: true, variant: db.prepare('SELECT v.*, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?').get(variantId) });
});

catalogRouter.get('/inventory/adjustments', requirePerm('inventory'), (req, res) => {
  const variantId = req.query.variant_id ? Number(req.query.variant_id) : null;
  const sql = variantId ? 'WHERE sa.variant_id = ?' : '';
  const params = variantId ? [variantId] : [];
  res.json(db.prepare(`SELECT sa.*, v.label, p.name AS product_name FROM stock_adjustments sa JOIN variants v ON v.id = sa.variant_id JOIN products p ON p.id = v.product_id ${sql} ORDER BY sa.id DESC LIMIT 100`).all(...params));
});

// ---------- coupons / offers ----------
catalogRouter.get('/coupons', requirePerm('offers'), (req, res) => {
  res.json(db.prepare('SELECT * FROM coupons ORDER BY id DESC').all());
});

catalogRouter.post('/coupons', requirePerm('offers'), (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return res.status(400).json({ error: 'Coupon code must be 3-30 letters, numbers, - or _.' });
  const type = String(req.body?.type || '');
  if (!['percent', 'flat'].includes(type)) return res.status(400).json({ error: 'Coupon type must be percent or flat.' });
  const value = Number(req.body?.value);
  if (!Number.isInteger(value) || value < 1) return res.status(400).json({ error: 'Coupon value must be a positive whole number.' });
  if (type === 'percent' && value > 90) return res.status(400).json({ error: 'Percent discount cannot be more than 90%.' });
  const minOrder = Math.max(0, Number(req.body?.min_order) || 0);
  const maxDiscount = req.body?.max_discount !== undefined && req.body?.max_discount !== '' ? Number(req.body.max_discount) : null;
  const scope = String(req.body?.scope || 'all');
  if (!['all', 'category', 'product'].includes(scope)) return res.status(400).json({ error: 'Coupon scope is not valid.' });
  const scopeId = (scope === 'all') ? null : Number(req.body?.scope_id);
  if (scope !== 'all' && (!scopeId || Number.isNaN(scopeId))) return res.status(400).json({ error: 'Choose the category or product for this coupon.' });
  const startsAt = req.body?.starts_at ? String(req.body.starts_at).trim() : null;
  const expiresAt = req.body?.expires_at ? String(req.body.expires_at).trim() : null;
  const usageLimit = req.body?.usage_limit ? Number(req.body.usage_limit) : null;
  const active = req.body?.active === false ? 0 : 1;
  try {
    const info = db.prepare(
      `INSERT INTO coupons (code, type, value, min_order, max_discount, active, expires_at, scope, scope_id, starts_at, usage_limit, used_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(code, type, value, minOrder, maxDiscount, active, expiresAt, scope, scopeId, startsAt, usageLimit);
    cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'coupon_create', { id: info.lastInsertRowid, code });
    res.status(201).json(db.prepare('SELECT * FROM coupons WHERE id = ?').get(Number(info.lastInsertRowid)));
  } catch (err) {
    res.status(400).json({ error: 'Coupon code already exists.' });
  }
});

catalogRouter.patch('/coupons/:id', requirePerm('offers'), (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT * FROM coupons WHERE id = ?').get(id);
  if (!c) return res.status(404).json({ error: 'Coupon not found.' });
  const fields = [];
  const vals = [];
  const set = (name, value) => { fields.push(name + ' = ?'); vals.push(value); };
  if (req.body?.type !== undefined) set('type', String(req.body.type));
  if (req.body?.value !== undefined) set('value', Number(req.body.value));
  if (req.body?.min_order !== undefined) set('min_order', Math.max(0, Number(req.body.min_order) || 0));
  if (req.body?.max_discount !== undefined) set('max_discount', req.body.max_discount === '' ? null : Number(req.body.max_discount));
  if (req.body?.active !== undefined) set('active', req.body.active ? 1 : 0);
  if (req.body?.expires_at !== undefined) set('expires_at', req.body.expires_at || null);
  if (req.body?.starts_at !== undefined) set('starts_at', req.body.starts_at || null);
  if (req.body?.usage_limit !== undefined) set('usage_limit', req.body.usage_limit ? Number(req.body.usage_limit) : null);
  if (req.body?.scope !== undefined) set('scope', String(req.body.scope));
  if (req.body?.scope_id !== undefined) set('scope_id', req.body.scope_id ? Number(req.body.scope_id) : null);
  if (fields.length) {
    db.prepare('UPDATE coupons SET ' + fields.join(', ') + ', updated_at = ? WHERE id = ?').run(...vals, nowIso(), id);
  }
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'coupon_update', { id });
  res.json(db.prepare('SELECT * FROM coupons WHERE id = ?').get(id));
});

catalogRouter.delete('/coupons/:id', requirePerm('offers'), (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE coupons SET active = 0 WHERE id = ?').run(id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'coupon_deactivate', { id });
  res.json({ ok: true });
});

// ---------- customers ----------
catalogRouter.get('/customers', requirePerm('customers'), (req, res) => {
  const q = String(req.query.q || '').trim();
  const from = req.query.from ? String(req.query.from).slice(0, 10) : null;
  const to = req.query.to ? String(req.query.to).slice(0, 10) : null;
  const auth = String(req.query.auth || '').trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  const perPage = Math.min(200, Math.max(10, Number(req.query.per_page) || 50));
  const conds = [];
  const params = [];
  if (q) { conds.push('(c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)'); const like = `%${q}%`; params.push(like, like, like); }
  if (from) { conds.push('date(c.created_at) >= date(?)'); params.push(from); }
  if (to) { conds.push('date(c.created_at) <= date(?)'); params.push(to); }
  if (auth === 'google') conds.push('c.google_id IS NOT NULL');
  if (auth === 'phone') conds.push('c.phone IS NOT NULL AND c.google_id IS NULL');
  if (auth === 'email') conds.push('c.email IS NOT NULL AND c.google_id IS NULL');
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const base = `FROM customers c ${where}`;
  const total = db.prepare(`SELECT COUNT(*) AS c ${base}`).get(...params).c;
  const sql = `SELECT c.id, c.name, c.email, c.phone, c.google_id, c.created_at,
    (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS order_count,
    (SELECT COALESCE(SUM(total),0) FROM orders o WHERE o.customer_id = c.id AND o.status != 'cancelled') AS total_spent,
    (SELECT MAX(created_at) FROM orders o WHERE o.customer_id = c.id) AS last_order_at
    ${base} ORDER BY c.id DESC LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...params, perPage, (page-1)*perPage);
  res.json({ items: rows, total, page, pages: Math.max(1, Math.ceil(total/perPage)), per_page: perPage });
});

catalogRouter.get('/customers/:id', requirePerm('customers'), (req, res) => {
  const id = Number(req.params.id);
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!customer) return res.status(404).json({ error: 'Customer not found.' });
  const orders = db.prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC').all(id);
  const addresses = db.prepare('SELECT * FROM addresses WHERE customer_id = ? ORDER BY id DESC').all(id);
  const notes = db.prepare('SELECT * FROM customer_notes WHERE customer_id = ? ORDER BY id DESC').all(id);
  const support = db.prepare('SELECT * FROM support_requests WHERE phone = ? ORDER BY id DESC').all(customer.phone);
  const feedback = db.prepare('SELECT * FROM feedback WHERE customer_id = ? ORDER BY id DESC').all(id);
  const reviews = db.prepare('SELECT * FROM reviews WHERE customer_id = ? ORDER BY id DESC').all(id);
  res.json({ customer, orders, addresses, notes, support, feedback, reviews });
});

catalogRouter.post('/customers/:id/notes', requirePerm('customers'), (req, res) => {
  const id = Number(req.params.id);
  const note = String(req.body?.note || '').trim();
  if (note.length < 2) return res.status(400).json({ error: 'Note is too short.' });
  db.prepare('INSERT INTO customer_notes (customer_id, note, admin_email, created_at) VALUES (?, ?, ?, ?)').run(id, note.slice(0, 2000), req.admin.email, nowIso());
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'customer_note', { customer_id: id });
  res.status(201).json({ ok: true });
});

catalogRouter.delete('/customer-notes/:id', requirePerm('customers'), (req, res) => {
  db.prepare('DELETE FROM customer_notes WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- reviews ----------
catalogRouter.get('/reviews', requirePerm('reviews'), (req, res) => {
  const status = String(req.query.status || '').trim();
  const productId = req.query.product_id ? Number(req.query.product_id) : null;
  const rating = req.query.rating ? Number(req.query.rating) : null;
  const conds = [];
  const params = [];
  if (status) { conds.push('r.status = ?'); params.push(status); }
  if (productId) { conds.push('r.product_id = ?'); params.push(productId); }
  if (rating) { conds.push('r.rating = ?'); params.push(rating); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const rows = db.prepare(`SELECT r.*, p.name AS product_name, c.name AS customer_name FROM reviews r JOIN products p ON p.id = r.product_id LEFT JOIN customers c ON c.id = r.customer_id ${where} ORDER BY r.id DESC LIMIT 300`).all(...params);
  res.json(rows);
});

catalogRouter.patch('/reviews/:id', requirePerm('reviews'), (req, res) => {
  const id = Number(req.params.id);
  const r = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
  if (!r) return res.status(404).json({ error: 'Review not found.' });
  const status = String(req.body?.status || '');
  if (!['pending', 'approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  db.prepare('UPDATE reviews SET status = ?, moderated_by = ?, moderated_at = ? WHERE id = ?').run(status, req.admin.email, nowIso(), id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'review_moderate', { id, status });
  res.json(db.prepare('SELECT * FROM reviews WHERE id = ?').get(id));
});

catalogRouter.delete('/reviews/:id', requirePerm('reviews'), (req, res) => {
  db.prepare('DELETE FROM reviews WHERE id = ?').run(Number(req.params.id));
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'review_delete', { id: Number(req.params.id) });
  res.json({ ok: true });
});

// ---------- feedback ----------
catalogRouter.get('/feedback', requirePerm('feedback'), (req, res) => {
  const rating = String(req.query.rating || '').trim();
  const status = String(req.query.status || '').trim();
  const conds = [];
  const params = [];
  if (rating) { conds.push('f.rating = ?'); params.push(rating); }
  if (status) { conds.push('f.status = ?'); params.push(status); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const rows = db.prepare(`SELECT f.*, o.order_no, c.name AS customer_name FROM feedback f LEFT JOIN orders o ON o.id = f.order_id LEFT JOIN customers c ON c.id = f.customer_id ${where} ORDER BY f.id DESC LIMIT 300`).all(...params);
  res.json(rows);
});

catalogRouter.patch('/feedback/:id', requirePerm('feedback'), (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body?.status || '');
  if (!['new', 'reviewed'].includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  db.prepare('UPDATE feedback SET status = ? WHERE id = ?').run(status, id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'feedback_update', { id, status });
  res.json(db.prepare('SELECT * FROM feedback WHERE id = ?').get(id));
});

// ---------- support ----------
catalogRouter.get('/support', requirePerm('requests'), (req, res) => {
  const status = String(req.query.status || '').trim();
  const q = String(req.query.q || '').trim();
  const conds = [];
  const params = [];
  if (status) { conds.push('status = ?'); params.push(status); }
  if (q) { conds.push("(ref_no LIKE ? OR name LIKE ? OR phone LIKE ? OR message LIKE ?)"); const like = `%${q}%`; params.push(like, like, like, like); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  res.json(db.prepare(`SELECT * FROM support_requests ${where} ORDER BY id DESC LIMIT 300`).all(...params));
});

catalogRouter.patch('/support/:id', requirePerm('requests'), (req, res) => {
  const id = Number(req.params.id);
  const r = db.prepare('SELECT * FROM support_requests WHERE id = ?').get(id);
  if (!r) return res.status(404).json({ error: 'Request not found.' });
  const status = req.body?.status !== undefined ? String(req.body.status) : r.status;
  if (!['open', 'in_progress', 'resolved'].includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  const note = req.body?.internal_note !== undefined ? String(req.body.internal_note || '').slice(0, 1000) : r.internal_note;
  db.prepare('UPDATE support_requests SET status = ?, internal_note = ?, updated_at = ? WHERE id = ?').run(status, note, nowIso(), id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'support_update', { id, status });
  res.json(db.prepare('SELECT * FROM support_requests WHERE id = ?').get(id));
});

// ---------- activity ----------
catalogRouter.get('/activity', requirePerm('activity'), (req, res) => {
  const type = String(req.query.type || '').trim();
  const productId = req.query.product_id ? Number(req.query.product_id) : null;
  const customerId = req.query.customer_id ? Number(req.query.customer_id) : null;
  const q = String(req.query.q || '').trim();
  const group = req.query.group === '1';
  const page = Math.max(1, Number(req.query.page) || 1);
  const perPage = Math.min(200, Math.max(10, Number(req.query.per_page) || 50));
  const sort = String(req.query.sort || 'desc');
  const range = { from: req.query.from ? String(req.query.from).slice(0, 10) : null, to: req.query.to ? String(req.query.to).slice(0, 10) : null };
  const conds = [];
  const params = [];
  if (type) { conds.push('a.type = ?'); params.push(type); }
  if (productId) { conds.push('a.product_id = ?'); params.push(productId); }
  if (customerId) { conds.push('a.customer_id = ?'); params.push(customerId); }
  if (range.from) { conds.push('date(a.created_at) >= date(?)'); params.push(range.from); }
  if (range.to) { conds.push('date(a.created_at) <= date(?)'); params.push(range.to); }
  if (q) {
    conds.push('(c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR a.display_name LIKE ? OR a.phone LIKE ? OR a.email LIKE ?)');
    const like = '%' + q + '%';
    params.push(like, like, like, like, like, like);
  }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  if (group) {
    const rows = db.prepare(`SELECT a.type, a.product_id, p.name AS product_name, COUNT(*) AS count, MIN(a.created_at) AS first_at, MAX(a.created_at) AS last_at
      FROM activity a LEFT JOIN products p ON p.id = a.product_id LEFT JOIN customers c ON c.id = a.customer_id ${where} GROUP BY a.type, a.product_id ORDER BY count DESC LIMIT 100`).all(...params);
    return res.json({ grouped: true, items: rows });
  }
  const total = db.prepare(`SELECT COUNT(*) AS c FROM activity a LEFT JOIN customers c ON c.id = a.customer_id ${where}`).get(...params).c;
  const orderBy = sort === 'asc' ? 'a.id ASC' : 'a.id DESC';
  const rows = db.prepare(`SELECT a.*, p.name AS product_name, c.name AS customer_name FROM activity a LEFT JOIN products p ON p.id = a.product_id LEFT JOIN customers c ON c.id = a.customer_id ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...params, perPage, (page-1)*perPage);
  res.json({ grouped: false, items: rows, total, page, pages: Math.max(1, Math.ceil(total/perPage)), per_page: perPage });
});

// ---------- templates ----------
catalogRouter.get('/templates', requirePerm('templates'), (req, res) => {
  res.json(db.prepare('SELECT * FROM templates ORDER BY key').all());
});

catalogRouter.put('/templates/:key', requirePerm('templates'), (req, res) => {
  const key = String(req.params.key);
  const t = db.prepare('SELECT * FROM templates WHERE key = ?').get(key);
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  const subject = String(req.body?.subject || t.subject).trim().slice(0, 200);
  const body = String(req.body?.body || t.body).trim().slice(0, 4000);
  const enabled = req.body?.enabled === undefined ? t.enabled : (req.body.enabled ? 1 : 0);
  db.prepare('UPDATE templates SET subject = ?, body = ?, enabled = ?, updated_at = ? WHERE key = ?').run(subject, body, enabled, nowIso(), key);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'template_update', { key, enabled });
  res.json(db.prepare('SELECT * FROM templates WHERE key = ?').get(key));
});

catalogRouter.post('/templates/:key/preview', requirePerm('templates'), (req, res) => {
  const t = db.prepare('SELECT * FROM templates WHERE key = ?').get(String(req.params.key));
  if (!t) return res.status(404).json({ error: 'Template not found.' });
  const vars = req.body?.vars || {};
  res.json({ subject: renderTemplate(t.subject, vars), body: renderTemplate(t.body, vars) });
});

// ---------- settings ----------
catalogRouter.get('/settings', requirePerm('settings'), (req, res) => {
  const s = getSettings();
  const history = db.prepare('SELECT id, admin_email, created_at FROM settings_history ORDER BY id DESC LIMIT 20').all();
  res.json({ settings: s, defaults: Object.keys(s), history });
});

catalogRouter.put('/settings', requirePerm('settings'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can change settings.' });
  try {
    const updated = saveSettings(req.body?.values || {}, req.admin.email);
    cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'settings_update', { keys: Object.keys(req.body?.values || {}) });
    res.json({ ok: true, settings: updated });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

catalogRouter.post('/settings/rollback', requirePerm('settings'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can roll back settings.' });
  const id = Number(req.body?.history_id);
  const row = db.prepare('SELECT * FROM settings_history WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'History entry not found.' });
  let snap = {};
  try { snap = JSON.parse(row.snapshot); } catch { return res.status(400).json({ error: 'Could not read the saved settings.' }); }
  try {
    const updated = saveSettings(snap, req.admin.email);
    cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'settings_rollback', { history_id: id });
    res.json({ ok: true, settings: updated });
  } catch (err) {
    res.status(400).json({ error: String(err.message || err) });
  }
});

// ---------- staff ----------
catalogRouter.get('/staff', requirePerm('staff'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can manage staff.' });
  res.json(db.prepare('SELECT id, email, name, role, active, created_at, last_login_at FROM admin_users ORDER BY id').all());
});

catalogRouter.post('/staff', requirePerm('staff'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can create staff.' });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const password = String(req.body?.password || '');
  const role = String(req.body?.role || 'staff');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (password.length < 10) return res.status(400).json({ error: 'Password must have at least 10 characters.' });
  if (!['owner', 'manager', 'staff'].includes(role)) return res.status(400).json({ error: 'Unknown role.' });
  if (role === 'owner') return res.status(400).json({ error: 'Owner accounts cannot be created from this screen.' });
  try {
    const info = db.prepare('INSERT INTO admin_users (email, name, password_hash, role, active) VALUES (?, ?, ?, ?, 1)').run(email, name || 'Staff', hashPassword(password), role);
    cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'staff_create', { id: info.lastInsertRowid, email, role });
    res.status(201).json(db.prepare('SELECT id, email, name, role, active, created_at FROM admin_users WHERE id = ?').get(Number(info.lastInsertRowid)));
  } catch (err) {
    res.status(400).json({ error: 'An account with this email already exists.' });
  }
});

catalogRouter.patch('/staff/:id', requirePerm('staff'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can change staff.' });
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  if (u.role === 'owner' && req.admin.id === undefined) {}
  if (req.body?.active !== undefined) db.prepare('UPDATE admin_users SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, id);
  if (req.body?.role !== undefined && ['manager', 'staff'].includes(req.body.role)) db.prepare('UPDATE admin_users SET role = ? WHERE id = ?').run(req.body.role, id);
  if (req.body?.name !== undefined) db.prepare('UPDATE admin_users SET name = ? WHERE id = ?').run(String(req.body.name).trim().slice(0, 80), id);
  if (req.body?.password) {
    const pw = String(req.body.password);
    if (pw.length < 10) return res.status(400).json({ error: 'Password must have at least 10 characters.' });
    db.prepare('UPDATE admin_users SET password_hash = ? WHERE id = ?').run(hashPassword(pw), id);
  }
  if (req.body?.active === false && u.id === req.admin.id) return res.status(400).json({ error: 'You cannot deactivate your own account.' });
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'staff_update', { id });
  res.json(db.prepare('SELECT id, email, name, role, active, created_at, last_login_at FROM admin_users WHERE id = ?').get(id));
});

catalogRouter.delete('/staff/:id', requirePerm('staff'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can remove staff.' });
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM admin_users WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  if (u.role === 'owner') return res.status(400).json({ error: 'Owner accounts cannot be removed.' });
  if (u.id === req.admin.id) return res.status(400).json({ error: 'You cannot remove your own account.' });
  db.prepare('DELETE FROM admin_users WHERE id = ?').run(id);
  db.prepare('DELETE FROM sessions WHERE admin_user_id = ?').run(id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'staff_delete', { id, email: u.email });
  res.json({ ok: true });
});

// ---------- audit ----------
catalogRouter.get('/audit', requirePerm('settings'), (req, res) => {
  const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 100));
  res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit));
});

// ---------- active sessions ----------
catalogRouter.get('/sessions', requirePerm('settings'), (req, res) => {
  res.json(db.prepare("SELECT s.id, s.customer_id, s.is_admin, s.admin_role, s.created_at, s.expires_at, a.email FROM sessions s LEFT JOIN admin_users a ON a.id = s.admin_user_id WHERE s.is_admin = 1 OR s.expires_at > datetime('now') ORDER BY s.created_at DESC LIMIT 100").all());
});

catalogRouter.delete('/sessions/:id', requirePerm('settings'), (req, res) => {
  if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the owner can end sessions.' });
  db.prepare('DELETE FROM sessions WHERE id = ?').run(req.params.id);
  cacheInvalidateProducts();
  audit(req.admin.email, req.admin.role, 'session_end', { session: req.params.id });
  res.json({ ok: true });
});

// ---------- uploads ----------
catalogRouter.post('/upload', requirePerm('upload'), uploadMedia, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Please choose a file to upload.' });
  res.json({ ok: true, url: '/uploads/' + req.file.filename, filename: req.file.filename, mimetype: req.file.mimetype, size: req.file.size });
});

// ---------- public store info ----------
catalogRouter.get('/config', requirePerm('dashboard'), (req, res) => {
  res.json({ setupCode: config.setupCode, emailEnabled: !!config.resendKey, whatsappEnabled: !!config.whatsappToken, razorpayEnabled: razorpayEnabled() });
});


// ---------- product engagement analytics ----------
catalogRouter.get('/engagement', requirePerm('activity'), (req, res) => {
  const from = req.query.from ? String(req.query.from).slice(0, 10) : null;
  const to = req.query.to ? String(req.query.to).slice(0, 10) : null;
  const dateConds = [];
  const dateParams = [];
  if (from) { dateConds.push('date(a.created_at) >= date(?)'); dateParams.push(from); }
  if (to) { dateConds.push('date(a.created_at) <= date(?)'); dateParams.push(to); }
  const dateSql = dateConds.length ? ' AND ' + dateConds.join(' AND ') : '';

  const products = db.prepare('SELECT id, name FROM products WHERE archived = 0').all();
  const metrics = products.map((p) => {
    const views = db.prepare(`SELECT COUNT(*) AS c, COUNT(DISTINCT session_id) AS u FROM activity a WHERE a.product_id = ? AND a.type = 'product_view'${dateSql}`).get(p.id, ...dateParams);
    const carts = db.prepare(`SELECT COUNT(*) AS c FROM activity a WHERE a.product_id = ? AND a.type = 'add_to_cart'${dateSql}`).get(p.id, ...dateParams).c;
    const removes = db.prepare(`SELECT COUNT(*) AS c FROM activity a WHERE a.product_id = ? AND a.type = 'remove_from_cart'${dateSql}`).get(p.id, ...dateParams).c;
    const rev = db.prepare("SELECT COUNT(*) AS c, COALESCE(AVG(rating),0) AS avg FROM reviews WHERE product_id = ? AND status = 'approved'").get(p.id);
    const conv = views.c > 0 ? Math.round((carts / views.c) * 1000) / 10 : 0;
    return {
      product_id: p.id,
      product_name: p.name,
      views: views.c,
      unique_sessions: views.u,
      add_to_cart: carts,
      cart_removals: removes,
      reviews: rev.c,
      avg_rating: Math.round(rev.avg * 10) / 10,
      conversion_pct: conv,
      wishlist: null,
      likes: null,
    };
  }).filter((m) => m.views > 0 || m.add_to_cart > 0 || m.reviews > 0);

  const ranking = (key, desc = true) => [...metrics].sort((a, b) => desc ? (b[key] || 0) - (a[key] || 0) : (a[key] || 0) - (b[key] || 0)).slice(0, 10);

  res.json({
    range: { from, to },
    metrics,
    rankings: {
      most_viewed: ranking('views'),
      most_added_to_cart: ranking('add_to_cart'),
      most_reviewed: ranking('reviews'),
      highest_rated: metrics.filter((m) => m.reviews > 0).sort((a, b) => b.avg_rating - a.avg_rating).slice(0, 10),
      high_interest_low_conversion: metrics.filter((m) => m.views >= 5).sort((a, b) => a.conversion_pct - b.conversion_pct).slice(0, 10),
    },
    unsupported: ['wishlist', 'likes'],
  });
});

// ---------- security & access logs ----------
catalogRouter.get('/security/logs', requirePerm('settings'), (req, res) => {
  const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 100));
  const auditRows = db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
  const loginRows = db.prepare('SELECT * FROM login_attempts ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ audit: auditRows, logins: loginRows });
});

// ---------- website configuration ----------
catalogRouter.get('/website-config', requirePerm('settings'), (req, res) => {
  const get = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || null;
  res.json({
    payments: {
      upi_vpa: get('upi_vpa') || config.upiVpa || '',
      upi_payee_name: get('upi_payee_name') || config.upiName || '',
      razorpay_configured: razorpayEnabled(),
      email_configured: !!config.resendKey && !!config.mailFrom,
      whatsapp_configured: !!config.whatsappToken && !!config.whatsappPhoneId && !!config.whatsappTemplate,
      sms_configured: (config.smsProvider === 'fast2sms' && !!config.fast2smsKey) || (config.smsProvider === 'msg91' && !!config.msg91AuthKey && !!config.msg91TemplateId),
    },
    auth: {
      google_configured: !!config.googleClientId && !!config.googleClientSecret,
      otp_configured: (config.smsProvider === 'fast2sms' && !!config.fast2smsKey) || (config.smsProvider === 'msg91' && !!config.msg91AuthKey && !!config.msg91TemplateId),
    },
    communication: {
      email: { configured: !!config.resendKey && !!config.mailFrom, last_error: null },
      sms: { configured: (config.smsProvider === 'fast2sms' && !!config.fast2smsKey) || (config.smsProvider === 'msg91' && !!config.msg91AuthKey), provider: config.smsProvider || 'none' },
      whatsapp: { configured: !!config.whatsappToken && !!config.whatsappPhoneId && !!config.whatsappTemplate },
    },
    last_test: get('config_last_test') || null,
  });
});

catalogRouter.put('/website-config', requirePerm('settings'), (req, res) => {
  const upsert = (key, value) => {
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, String(value ?? ''), nowIso());
  };
  if (req.body?.upi_vpa !== undefined) upsert('upi_vpa', String(req.body.upi_vpa).trim());
  if (req.body?.upi_payee_name !== undefined) upsert('upi_payee_name', String(req.body.upi_payee_name).trim());
  // store a settings history snapshot
  db.prepare('INSERT INTO settings_history (snapshot, admin_email, created_at) VALUES (?, ?, ?)').run(JSON.stringify(req.body || {}), req.admin.email, nowIso());
  audit(req.admin.email, req.admin.role, 'website_config_update', req.body || {});
  res.json({ ok: true });
});

catalogRouter.post('/website-config/test', requirePerm('settings'), async (req, res) => {
  const channel = String(req.body?.channel || '');
  const to = String(req.body?.to || '').trim();
  if (!to) return res.status(400).json({ error: 'Destination is required.' });
  if (channel === 'email') {
    const { sendEmail } = await import('./services.js');
    const r = await sendEmail({ to, subject: 'Jaiswal Utensils test message', text: 'This is a test message from the owner portal.' });
    db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('config_last_test', ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(JSON.stringify({ channel, status: r.status, error: r.error, at: nowIso() }), nowIso());
    return res.json(r);
  }
  return res.status(400).json({ error: 'Unsupported test channel.' });
});

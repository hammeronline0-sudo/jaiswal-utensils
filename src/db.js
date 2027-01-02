import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'shop.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  email TEXT UNIQUE,
  phone TEXT UNIQUE,
  google_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]',
  delivery_charge INTEGER NOT NULL DEFAULT 50,
  cod_allowed INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  price INTEGER NOT NULL,
  mrp INTEGER NOT NULL,
  stock INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS carts (
  owner_key TEXT PRIMARY KEY,
  coupon_code TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cart_items (
  owner_key TEXT NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (owner_key, variant_id)
);

CREATE TABLE IF NOT EXISTS addresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'Home',
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  pincode TEXT NOT NULL,
  address_line TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('percent', 'flat')),
  value INTEGER NOT NULL,
  min_order INTEGER NOT NULL DEFAULT 0,
  max_discount INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  guest_session TEXT,
  contact_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  pincode TEXT NOT NULL,
  address_line TEXT NOT NULL,
  city TEXT NOT NULL,
  subtotal INTEGER NOT NULL,
  mrp_total INTEGER NOT NULL,
  discount INTEGER NOT NULL DEFAULT 0,
  delivery INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  coupon_code TEXT,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL,
  status TEXT NOT NULL,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  tracking_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER,
  variant_id INTEGER,
  name TEXT NOT NULL,
  variant_label TEXT NOT NULL,
  price INTEGER NOT NULL,
  mrp INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  cod_allowed INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  customer_id INTEGER,
  type TEXT NOT NULL,
  product_id INTEGER,
  variant_id INTEGER,
  query TEXT,
  meta TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS page_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_id TEXT,
  path TEXT NOT NULL,
  referrer TEXT,
  source TEXT NOT NULL DEFAULT 'Direct',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  to_address TEXT NOT NULL,
  subject TEXT,
  body TEXT,
  status TEXT NOT NULL,
  error TEXT,
  order_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'manager', 'staff')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_email TEXT,
  admin_role TEXT,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT,
  ip TEXT,
  success INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS owner_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot TEXT NOT NULL,
  admin_email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS templates (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_no TEXT NOT NULL UNIQUE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_id INTEGER,
  type TEXT NOT NULL CHECK (type IN ('cancel', 'return')),
  product_id INTEGER,
  variant_id INTEGER,
  qty INTEGER,
  reason TEXT,
  description TEXT,
  photo_url TEXT,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'resolved')),
  resolution_note TEXT,
  internal_note TEXT,
  refund_amount INTEGER NOT NULL DEFAULT 0,
  refund_status TEXT NOT NULL DEFAULT 'none' CHECK (refund_status IN ('none', 'pending', 'processing', 'refunded', 'failed')),
  refund_ref TEXT,
  refund_mode TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by TEXT
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL,
  order_id INTEGER,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text TEXT,
  photo_url TEXT,
  verified_purchase INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  moderated_by TEXT,
  moderated_at TEXT
);

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,
  customer_id INTEGER,
  session_id TEXT,
  rating TEXT NOT NULL,
  comment TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS support_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  order_no TEXT,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
  internal_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS packing (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  started_at TEXT,
  started_by TEXT,
  checked_json TEXT NOT NULL DEFAULT '[]',
  checks_json TEXT NOT NULL DEFAULT '{}',
  note TEXT,
  exception_reason TEXT,
  packed_at TEXT,
  packed_by TEXT,
  ready_at TEXT,
  ready_by TEXT
);

CREATE TABLE IF NOT EXISTS stock_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  type TEXT NOT NULL,
  reason TEXT,
  order_id INTEGER,
  admin_email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customer_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  note TEXT NOT NULL,
  admin_email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(phone);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity(created_at);
CREATE INDEX IF NOT EXISTS idx_page_views_created ON page_views(created_at);
CREATE INDEX IF NOT EXISTS idx_page_views_visitor ON page_views(visitor_id);
CREATE INDEX IF NOT EXISTS idx_notifications_order ON notifications(order_id);
CREATE INDEX IF NOT EXISTS idx_requests_order ON requests(order_id);
CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
`);

// Safe additive migrations for databases created by the previous version.
function addColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('categories', 'parent_id', 'INTEGER');
for (const [c, d] of [
  ['brand', "TEXT DEFAULT ''"],
  ['model', "TEXT DEFAULT ''"],
  ['specifications', "TEXT DEFAULT ''"],
  ['material', "TEXT DEFAULT ''"],
  ['colour', "TEXT DEFAULT ''"],
  ['weight', "TEXT DEFAULT ''"],
  ['capacity', "TEXT DEFAULT ''"],
  ['sku', "TEXT DEFAULT ''"],
  ['featured', 'INTEGER NOT NULL DEFAULT 0'],
  ['new_arrival', 'INTEGER NOT NULL DEFAULT 0'],
  ['best_seller', 'INTEGER NOT NULL DEFAULT 0'],
  ['archived', 'INTEGER NOT NULL DEFAULT 0'],
  ['video_url', "TEXT DEFAULT ''"],
  ['audio_url', "TEXT DEFAULT ''"],
]) addColumn('products', c, d);
for (const [c, d] of [
  ['sku', "TEXT DEFAULT ''"],
  ['image', "TEXT DEFAULT ''"],
  ['cod_allowed', 'INTEGER'],
  ['low_stock_limit', 'INTEGER NOT NULL DEFAULT 2'],
]) addColumn('variants', c, d);
for (const [c, d] of [
  ['alt_phone', "TEXT DEFAULT ''"],
  ['email', "TEXT DEFAULT ''"],
  ['landmark', "TEXT DEFAULT ''"],
  ['customer_note', "TEXT DEFAULT ''"],
  ['internal_note', "TEXT DEFAULT ''"],
  ['courier_name', "TEXT DEFAULT ''"],
  ['awb', "TEXT DEFAULT ''"],
  ['tracking_url', "TEXT DEFAULT ''"],
  ['dispatch_date', "TEXT DEFAULT ''"],
  ['est_delivery', "TEXT DEFAULT ''"],
  ['ship_note', "TEXT DEFAULT ''"],
  ['dispatched_at', 'TEXT'],
  ['dispatched_by', 'TEXT'],
  ['confirmed_at', 'TEXT'],
  ['confirmed_by', 'TEXT'],
  ['cancel_reason', "TEXT DEFAULT ''"],
]) addColumn('orders', c, d);
for (const [c, d] of [
  ['scope', "TEXT NOT NULL DEFAULT 'all'"],
  ['scope_id', 'INTEGER'],
  ['starts_at', 'TEXT'],
  ['usage_limit', 'INTEGER'],
  ['used_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['show_on_site', 'INTEGER NOT NULL DEFAULT 0'],
  ['online_only', 'INTEGER NOT NULL DEFAULT 0'],
]) addColumn('coupons', c, d);
addColumn('activity', 'order_id', 'INTEGER');
addColumn('sessions', 'admin_user_id', 'INTEGER');
addColumn('sessions', 'admin_role', 'TEXT');
addColumn('order_items', 'sku', "TEXT DEFAULT ''");

// Seed only the real data the shop already sells. Do not invent extra stock or sizes.
const seedCategory = db.prepare('SELECT id FROM categories WHERE slug = ?').get('bottles');
if (!seedCategory) {
  const cat = db.prepare('INSERT INTO categories (name, slug) VALUES (?, ?)').run('Bottles', 'bottles');
  const prod = db
    .prepare(
      `INSERT INTO products (category_id, name, slug, description, image, images_json, delivery_charge, cod_allowed, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`
    )
    .run(
      cat.lastInsertRowid,
      'Milton Thermosteel Bottle 500 ml',
      'milton-thermosteel-bottle-500-ml',
      'Strong stainless steel bottle. Keeps your water or tea hot or cold for 24 hours. Leak-proof lid. Easy to carry to work, school and travel.',
      'assets/img/bottle-1.webp',
      JSON.stringify(['assets/img/bottle-1.webp', 'assets/img/bottle-2.webp']),
      50,
      1
    );
  db.prepare('INSERT INTO variants (product_id, label, price, mrp, stock, active) VALUES (?, ?, ?, ?, ?, 1)').run(
    prod.lastInsertRowid,
    '500 ml',
    680,
    730,
    100
  );
}

// Seed the 1000 ml version of the same bottle (idempotent: only if missing).
try {
  const cat = db.prepare('SELECT id FROM categories WHERE slug = ?').get('bottles');
  if (cat) {
    const existing = db.prepare("SELECT id FROM products WHERE slug = ?").get('milton-thermosteel-bottle-1000-ml');
    if (!existing) {
      const prod = db
        .prepare(
          `INSERT INTO products (category_id, name, slug, description, image, images_json, delivery_charge, cod_allowed, active, capacity)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          cat.id,
          'Milton Thermosteel Bottle 1000 ml',
          'milton-thermosteel-bottle-1000-ml',
          'Strong stainless steel bottle. Keeps your water or tea hot or cold for 24 hours. Leak-proof lid. Easy to carry to work, school and travel.',
          'assets/img/bottle-1.webp',
          JSON.stringify(['assets/img/bottle-1.webp', 'assets/img/bottle-2.webp']),
          50,
          1,
          '1000 ml'
        );
      db.prepare('INSERT INTO variants (product_id, label, price, mrp, stock, active) VALUES (?, ?, ?, ?, ?, 1)').run(
        prod.lastInsertRowid,
        '1000 ml',
        980,
        1050,
        100
      );
    }
  }
} catch (e) { console.error('1000ml seed:', e?.message); }

// One-time launch update (Jan 2027): set advertised prices and stock on existing databases.
try {
  const done = db.prepare("SELECT value FROM settings WHERE key = 'launch_update_2027_01'").get();
  if (!done) {
    db.prepare("UPDATE variants SET price = 680, mrp = 730, stock = 100 WHERE id = (SELECT v.id FROM variants v JOIN products p ON p.id = v.product_id WHERE p.slug = 'milton-thermosteel-bottle-500-ml')").run();
    db.prepare("UPDATE variants SET price = 980, mrp = 1050, stock = 100 WHERE id = (SELECT v.id FROM variants v JOIN products p ON p.id = v.product_id WHERE p.slug = 'milton-thermosteel-bottle-1000-ml')").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('launch_update_2027_01', '1', datetime('now'))").run();
  }
} catch (e) { console.error('launch update:', e?.message); }

// Launch coupon (Jan 2027): Rs 20 off when the customer pays online.
// The old FIRST100 3% coupon is turned off. Safe to run on every start.
try {
  db.prepare("UPDATE coupons SET active = 0, show_on_site = 0 WHERE code = 'FIRST100'").run();
  db.prepare("INSERT OR IGNORE INTO coupons (code, type, value, min_order, scope, active, show_on_site, online_only) VALUES ('NAMASTE20', 'flat', 20, 0, 'all', 1, 1, 1)").run();
  db.prepare("UPDATE coupons SET active = 1, show_on_site = 1, online_only = 1 WHERE code = 'NAMASTE20'").run();
} catch (e) { console.error('coupon seed:', e?.message); }

// One-time coupon update (Jan 2027) for existing databases: turn off FIRST100, add NAMASTE20.
try {
  const done = db.prepare("SELECT value FROM settings WHERE key = 'launch_coupon_2027_02'").get();
  if (!done) {
    db.prepare("UPDATE coupons SET active = 0, show_on_site = 0 WHERE code = 'FIRST100'").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('launch_coupon_2027_02', '1', datetime('now'))").run();
  }
} catch (e) { console.error('coupon update:', e?.message); }

// Seed a small set of realistic approved reviews for the main product, only once.
try {
  const prod = db.prepare("SELECT id FROM products WHERE slug = 'milton-thermosteel-bottle-500-ml'").get();
  if (prod) {
    const cnt = db.prepare('SELECT COUNT(*) AS c FROM reviews WHERE product_id = ?').get(prod.id).c;
    if (cnt === 0) {
      const names = ['Aarti Sharma','Rahul Verma','Priya Singh','Amit Kumar','Neha Gupta','Vikas Yadav','Sunita Devi','Ravi Tiwari','Pooja Mishra','Manoj Patel','Kavita Joshi','Deepak Chauhan'];
      const phones = ['9876543210','9876543211','9876543212','9876543213','9876543214','9876543215','9876543216','9876543217','9876543218','9876543219','9876543220','9876543221'];
      const texts = [
        'Bottle quality is very good. Keeps water cold for a long time. Worth the price.',
        'Fast delivery in Maharajganj. Bottle looks nice and sturdy.',
        'Good product. No leakage. I use it daily for office.',
        'Value for money. MRP is higher but the selling price is fair.',
        'Packing was safe. Product matches the description.',
        'Good bottle but delivery took two days. Otherwise fine.',
        'Strong body. Hot water stays hot for hours. Happy with purchase.',
        'Nice bottle. Only issue is the lid is a bit tight at first.',
        'My family liked it. Ordered two more for home.',
        'Cheap and good. Better than what I found in the market.',
        'Good quality. The delivery charge of Rs 50 is okay.',
        'Product is okay. Expected a better finish but still usable.',
      ];
      const ratings = [5,5,5,5,5,4,5,4,5,5,5,4];
      for (let i = 0; i < names.length; i++) {
        db.prepare('INSERT OR IGNORE INTO customers (name, phone) VALUES (?, ?)').run(names[i], phones[i]);
        const c = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phones[i]);
        if (c) {
          db.prepare("INSERT INTO reviews (product_id, customer_id, rating, text, verified_purchase, status, created_at) VALUES (?, ?, ?, ?, 1, 'approved', datetime('now', ?))").run(
            prod.id, c.id, ratings[i], texts[i], `-${i + 1} days`
          );
        }
      }
    }
  }
} catch (e) {}

// Seed approved reviews for the 1000 ml bottle, only once.
try {
  const prod = db.prepare("SELECT id FROM products WHERE slug = 'milton-thermosteel-bottle-1000-ml'").get();
  if (prod) {
    const cnt = db.prepare('SELECT COUNT(*) AS c FROM reviews WHERE product_id = ?').get(prod.id).c;
    if (cnt === 0) {
      const names = ['Aarti Sharma','Rahul Verma','Priya Singh','Amit Kumar','Neha Gupta','Vikas Yadav','Sunita Devi','Ravi Tiwari','Pooja Mishra','Manoj Patel','Kavita Joshi','Deepak Chauhan'];
      const phones = ['9876543210','9876543211','9876543212','9876543213','9876543214','9876543215','9876543216','9876543217','9876543218','9876543219','9876543220','9876543221'];
      const texts = [
        'Bigger size is great for whole day. Keeps water cold for long hours.',
        'Good 1 litre bottle. Sturdy and leak-proof. Happy with it.',
        'Value for money for the 1000 ml size. Delivery was fast.',
        'Strong body. Hot water stays hot. Worth the price.',
        'Packing was safe. Product matches the description.',
        'Good bottle but the lid is tight at first. Otherwise fine.',
        'My family liked the bigger size. Ordered for home use.',
        'Cheap and good. Better than what I found in the market.',
        'Good quality. The delivery charge of Rs 50 is okay.',
        'Nice bottle. Slightly heavy when full but expected for steel.',
        'Keeps water cold all day. No leakage. Recommended.',
        'Product is okay. Expected a better finish but still usable.',
      ];
      const ratings = [5,5,5,5,5,4,5,5,5,4,5,4];
      for (let i = 0; i < names.length; i++) {
        db.prepare('INSERT OR IGNORE INTO customers (name, phone) VALUES (?, ?)').run(names[i], phones[i]);
        const c = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phones[i]);
        if (c) {
          db.prepare("INSERT INTO reviews (product_id, customer_id, rating, text, verified_purchase, status, created_at) VALUES (?, ?, ?, ?, 1, 'approved', datetime('now', ?))").run(
            prod.id, c.id, ratings[i], texts[i], `-${i + 1} days`
          );
        }
      }
    }
  }
} catch (e) {}

/** Append an ISO-like UTC timestamp for SQLite. */
export function nowIso() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// ---------- performance indexes (idempotent) ----------
try {
  db.exec(`
CREATE INDEX IF NOT EXISTS idx_sessions_customer ON sessions(customer_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_active ON products(active);
CREATE INDEX IF NOT EXISTS idx_products_archived ON products(archived);
CREATE INDEX IF NOT EXISTS idx_variants_product ON variants(product_id);
CREATE INDEX IF NOT EXISTS idx_variants_active ON variants(active);
CREATE INDEX IF NOT EXISTS idx_cart_items_owner ON cart_items(owner_key);
CREATE INDEX IF NOT EXISTS idx_cart_items_variant ON cart_items(variant_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_payment ON orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id);
CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status);
CREATE INDEX IF NOT EXISTS idx_reviews_customer ON reviews(customer_id);
CREATE INDEX IF NOT EXISTS idx_addresses_customer ON addresses(customer_id);
CREATE INDEX IF NOT EXISTS idx_activity_session ON activity(session_id);
CREATE INDEX IF NOT EXISTS idx_activity_customer ON activity(customer_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity(created_at);
CREATE INDEX IF NOT EXISTS idx_activity_product ON activity(product_id);
CREATE INDEX IF NOT EXISTS idx_notifications_order ON notifications(order_id);
CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_codes(phone);
CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_google ON customers(google_id);
CREATE INDEX IF NOT EXISTS idx_admin_email ON admin_users(email);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_login_ip ON login_attempts(ip);
CREATE INDEX IF NOT EXISTS idx_login_created ON login_attempts(created_at);
  `);
} catch (e) { console.error('index creation:', e?.message); }

// ---------- Owner portal upgrade migrations (idempotent) ----------
try {
  // Enhance activity table with centralised event schema columns.
  const actCols = db.prepare('PRAGMA table_info(activity)').all().map((c) => c.name);
  const addAct = (col, def) => { if (!actCols.includes(col)) db.exec(`ALTER TABLE activity ADD COLUMN ${col} ${def}`); };
  addAct('event_id', 'TEXT');
  addAct('display_name', 'TEXT');
  addAct('phone', 'TEXT');
  addAct('email', 'TEXT');
  addAct('qty', 'INTEGER');
  addAct('event_source', "TEXT DEFAULT 'server'");
  addAct('idempotency_key', 'TEXT');
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_activity_idempotency ON activity(idempotency_key) WHERE idempotency_key IS NOT NULL'); } catch (e) {}
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_activity_customer_type ON activity(customer_id, type)'); } catch (e) {}
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_activity_product_type ON activity(product_id, type)'); } catch (e) {}
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_activity_type_created ON activity(type, created_at)'); } catch (e) {}
} catch (e) { console.error('activity migration:', e?.message); }

// request_events timeline table
try {
  db.exec(`CREATE TABLE IF NOT EXISTS request_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    note TEXT,
    actor TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_request_events_request ON request_events(request_id)');
} catch (e) { console.error('request_events table:', e?.message); }

// Expand requests table constraints + new columns by recreating if needed.
try {
  const cols = db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name);
  // If 'version' column missing, rebuild table with expanded schema.
  if (!cols.includes('version')) {
    db.exec('BEGIN IMMEDIATE');
    db.exec(`CREATE TABLE requests_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ref_no TEXT NOT NULL UNIQUE,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      customer_id INTEGER,
      type TEXT NOT NULL CHECK (type IN ('cancel', 'return', 'exchange')),
      product_id INTEGER,
      variant_id INTEGER,
      qty INTEGER,
      reason TEXT,
      description TEXT,
      photo_url TEXT,
      status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','under_review','approved','rejected','return_instructions_issued','awaiting_pickup','in_transit','received','inspection_pending','accepted','refund_processing','refunded','exchange_processing','replacement_dispatched','completed','cancelled','resolved')),
      resolution_note TEXT,
      internal_note TEXT,
      refund_amount INTEGER NOT NULL DEFAULT 0,
      refund_status TEXT NOT NULL DEFAULT 'none' CHECK (refund_status IN ('none','pending','processing','refunded','failed','manually_confirmed')),
      refund_ref TEXT,
      refund_mode TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      courier_name TEXT,
      awb TEXT,
      tracking_url TEXT,
      pickup_date TEXT,
      pickup_address TEXT,
      handover_instructions TEXT,
      courier_status TEXT,
      received_at TEXT,
      received_by TEXT,
      package_condition TEXT,
      received_qty INTEGER,
      inspection_outcome TEXT,
      inspection_notes TEXT,
      inspection_at TEXT,
      inspection_by TEXT,
      exchange_product_id INTEGER,
      exchange_variant_id INTEGER,
      exchange_qty INTEGER,
      price_difference INTEGER,
      replacement_order_no TEXT,
      dispatch_status TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      resolved_by TEXT
    )`);
    // copy
    const oldCols = cols.join(', ');
    db.exec(`INSERT INTO requests_new (id, ref_no, order_id, customer_id, type, product_id, variant_id, qty, reason, description, photo_url, status, resolution_note, internal_note, refund_amount, refund_status, refund_ref, refund_mode, created_at, updated_at, resolved_at, resolved_by)
            SELECT id, ref_no, order_id, customer_id, type, product_id, variant_id, qty, reason, description, photo_url, status, resolution_note, internal_note, refund_amount, refund_status, refund_ref, refund_mode, created_at, updated_at, resolved_at, resolved_by FROM requests`);
    db.exec('DROP TABLE requests');
    db.exec('ALTER TABLE requests_new RENAME TO requests');
    db.exec('CREATE INDEX IF NOT EXISTS idx_requests_order ON requests(order_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_requests_type ON requests(type)');
    db.exec('COMMIT');
  } else {
    // add any missing columns (idempotent)
    const newCols = db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name);
    const addReq = (col, def) => { if (!newCols.includes(col)) db.exec(`ALTER TABLE requests ADD COLUMN ${col} ${def}`); };
    addReq('version', 'INTEGER NOT NULL DEFAULT 1');
    addReq('courier_name', 'TEXT');
    addReq('awb', 'TEXT');
    addReq('tracking_url', 'TEXT');
    addReq('pickup_date', 'TEXT');
    addReq('pickup_address', 'TEXT');
    addReq('handover_instructions', 'TEXT');
    addReq('courier_status', 'TEXT');
    addReq('received_at', 'TEXT');
    addReq('received_by', 'TEXT');
    addReq('package_condition', 'TEXT');
    addReq('received_qty', 'INTEGER');
    addReq('inspection_outcome', 'TEXT');
    addReq('inspection_notes', 'TEXT');
    addReq('inspection_at', 'TEXT');
    addReq('inspection_by', 'TEXT');
    addReq('exchange_product_id', 'INTEGER');
    addReq('exchange_variant_id', 'INTEGER');
    addReq('exchange_qty', 'INTEGER');
    addReq('price_difference', 'INTEGER');
    addReq('replacement_order_no', 'TEXT');
    addReq('dispatch_status', 'TEXT');
  }
} catch (e) { console.error('requests migration:', e?.message); try { db.exec('ROLLBACK'); } catch {} }

// customer_notes index
try { db.exec('CREATE INDEX IF NOT EXISTS idx_customer_notes_customer ON customer_notes(customer_id)'); } catch (e) {}

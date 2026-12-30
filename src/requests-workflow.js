import { db, nowIso } from './db.js';
import { notifyCustomer, adjustStock, audit } from './store.js';
import { config, razorpayEnabled, razorpayRefund } from './services.js';

function orderDetail(orderNo) {
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(String(orderNo).toUpperCase());
  if (!order) return null;
  order.items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(order.id);
  order.events = db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id').all(order.id);
  return order;
}

function addEvent(orderId, status, note) {
  db.prepare('INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)').run(orderId, status, note || null, nowIso());
}

function log(req, action, details) {
  try { audit(req.admin?.email, req.admin?.role, action, details); } catch {}
}

function versionCheck(r, body) {
  const v = Number(body?.version);
  if (!v) return true;
  return v === (r.version || 1);
}

function bumpVersion(id) {
  db.prepare('UPDATE requests SET version = version + 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
}

function requestEvent(requestId, status, note, actor) {
  db.prepare('INSERT INTO request_events (request_id, status, note, actor, created_at) VALUES (?, ?, ?, ?, ?)').run(requestId, status, note || null, actor || null, nowIso());
}

const ALLOWED = {
  cancel: {
    requested: ['start_review','approve','reject','cancel'],
    under_review: ['approve','reject','request_info','cancel'],
    approved: ['complete','cancel'],
  },
  return: {
    requested: ['start_review','approve','reject','cancel'],
    under_review: ['approve','reject','request_info','cancel'],
    approved: ['issue_instructions','save_courier','mark_awaiting_pickup','reject','cancel'],
    return_instructions_issued: ['mark_awaiting_pickup','mark_picked_up','save_courier','cancel'],
    awaiting_pickup: ['mark_picked_up','cancel'],
    in_transit: ['receive','cancel'],
    received: ['inspect','cancel'],
    inspection_pending: ['inspect','cancel'],
    accepted: ['start_refund','complete','cancel'],
    refund_processing: ['refund_success','refund_failed','complete'],
    refunded: ['complete'],
    manually_confirmed: ['complete'],
  },
  exchange: {
    requested: ['start_review','approve','reject','cancel'],
    under_review: ['approve','reject','request_info','cancel'],
    approved: ['save_courier','mark_awaiting_pickup','cancel'],
    return_instructions_issued: ['mark_awaiting_pickup','mark_picked_up','save_courier','cancel'],
    awaiting_pickup: ['mark_picked_up','cancel'],
    in_transit: ['receive','cancel'],
    received: ['inspect','cancel'],
    inspection_pending: ['inspect','cancel'],
    accepted: ['create_replacement','cancel'],
    exchange_processing: ['dispatch_replacement','cancel'],
    replacement_dispatched: ['complete','cancel'],
  },
};

function canTransition(type, status, action) {
  const m = ALLOWED[type] || {};
  const allowed = m[status] || [];
  return allowed.includes(action);
}

export function register(adminRouter) {
  // Require an authenticated admin for every request under /requests.
  adminRouter.use('/requests', (req, res, next) => {
    if (!req.admin) return res.status(401).json({ error: 'Owner login is required.' });
    next();
  });
  // Enhanced list with pagination + filters
  adminRouter.get('/requests', (req, res) => {
    const type = String(req.query.type || '').trim();
    const status = String(req.query.status || '').trim();
    const q = String(req.query.q || '').trim();
    const from = req.query.from ? String(req.query.from).slice(0,10) : null;
    const to = req.query.to ? String(req.query.to).slice(0,10) : null;
    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = Math.min(100, Math.max(5, Number(req.query.per_page) || 25));
    const conds = []; const params = [];
    if (type) { conds.push('r.type = ?'); params.push(type); }
    if (status) { conds.push('r.status = ?'); params.push(status); }
    if (q) { conds.push('(r.ref_no LIKE ? OR o.order_no LIKE ? OR o.contact_name LIKE ? OR o.phone LIKE ?)'); const like='%'+q+'%'; params.push(like,like,like,like); }
    if (from) { conds.push('date(r.created_at) >= date(?)'); params.push(from); }
    if (to) { conds.push('date(r.created_at) <= date(?)'); params.push(to); }
    const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
    const base = `FROM requests r JOIN orders o ON o.id = r.order_id LEFT JOIN products p ON p.id = r.product_id LEFT JOIN variants v ON v.id = r.variant_id LEFT JOIN customers c ON c.id = r.customer_id ${where}`;
    const total = db.prepare(`SELECT COUNT(*) AS c ${base}`).get(...params).c;
    const rows = db.prepare(`SELECT r.*, o.order_no, o.contact_name, o.phone, o.total AS order_total, o.payment_method, o.payment_status, p.name AS product_name, v.label AS variant_label, c.email AS customer_email ${base} ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(...params, perPage, (page-1)*perPage);
    res.json({ items: rows, total, page, pages: Math.max(1, Math.ceil(total/perPage)), per_page: perPage });
  });

  adminRouter.get('/requests/:id', (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    const events = db.prepare('SELECT * FROM request_events WHERE request_id = ? ORDER BY id').all(r.id);
    const exchangeProduct = r.exchange_variant_id ? db.prepare('SELECT v.*, p.name AS product_name FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id = ?').get(r.exchange_variant_id) : null;
    const refundable = (order?.total || 0) - (r.refund_status === 'refunded' || r.refund_status === 'manually_confirmed' ? (r.refund_amount || 0) : 0);
    res.json({ ...r, order, events, exchangeProduct, refundable_balance: Math.max(0, refundable) });
  });

  adminRouter.patch('/requests/:id', (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    const note = req.body?.internal_note !== undefined ? String(req.body.internal_note || '').slice(0, 1000) : r.internal_note;
    db.prepare('UPDATE requests SET internal_note = ?, updated_at = ? WHERE id = ?').run(note, nowIso(), r.id);
    log(req, 'request_note', { ref_no: r.ref_no });
    res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
  });

  adminRouter.get('/requests/:id/events', (req, res) => {
    res.json(db.prepare('SELECT * FROM request_events WHERE request_id = ? ORDER BY id').all(Number(req.params.id)));
  });

  // Generic transition endpoint
  adminRouter.post('/requests/:id/transition', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) {
      const cur = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
      return res.status(409).json({ error: 'This request was changed by someone else. Refreshing.', current: cur });
    }
    const action = String(req.body?.action || '');
    const note = String(req.body?.note || '').trim().slice(0, 500);
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    if (!canTransition(r.type, r.status, action)) {
      return res.status(400).json({ error: `Action '${action}' is not allowed from status '${r.status}'.` });
    }

    // start_review
    if (action === 'start_review') {
      db.prepare("UPDATE requests SET status = 'under_review', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'under_review', note || 'Under review', req.admin.email);
      bumpVersion(r.id);
      log(req, 'request_start_review', { ref_no: r.ref_no });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // approve
    if (action === 'approve') {
      db.prepare("UPDATE requests SET status = 'approved', resolution_note = ?, resolved_by = ?, updated_at = ? WHERE id = ?").run(note || 'Approved', req.admin.email, nowIso(), r.id);
      requestEvent(r.id, 'approved', note || 'Approved', req.admin.email);
      if (r.type === 'cancel') {
        if (!['cancelled','delivered'].includes(order.status)) {
          db.prepare("UPDATE orders SET status = 'cancelled', cancel_reason = ?, updated_at = ? WHERE id = ?").run(r.reason || 'Customer cancellation', nowIso(), order.id);
          addEvent(order.id, 'cancelled', 'Cancellation approved (' + req.admin.email + ')');
          // restore stock
          for (const it of order.items) if (it.variant_id) adjustStock(it.variant_id, it.qty, 'return', 'Cancellation ' + r.ref_no, { orderId: order.id, adminEmail: req.admin.email });
        }
        db.prepare("UPDATE requests SET status = 'resolved', resolved_at = ?, resolved_by = ?, updated_at = ? WHERE id = ?").run(nowIso(), req.admin.email, nowIso(), r.id);
        requestEvent(r.id, 'resolved', 'Resolved after approval', req.admin.email);
      }
      bumpVersion(r.id);
      await notifyCustomer(orderDetail(order.order_no), 'return_update', { ref_no: r.ref_no, request_status: 'approved', note: note || 'Your request is approved.' });
      log(req, 'request_approve', { ref_no: r.ref_no, type: r.type });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // reject
    if (action === 'reject') {
      if (!note) return res.status(400).json({ error: 'Please give a reason for rejection.' });
      db.prepare("UPDATE requests SET status = 'rejected', resolution_note = ?, resolved_at = ?, resolved_by = ?, updated_at = ? WHERE id = ?").run(note, nowIso(), req.admin.email, nowIso(), r.id);
      requestEvent(r.id, 'rejected', note, req.admin.email);
      bumpVersion(r.id);
      await notifyCustomer(orderDetail(order.order_no), 'return_update', { ref_no: r.ref_no, request_status: 'rejected', note });
      log(req, 'request_reject', { ref_no: r.ref_no, type: r.type });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // request_info
    if (action === 'request_info') {
      db.prepare("UPDATE requests SET status = 'under_review', resolution_note = ?, updated_at = ? WHERE id = ?").run(note || r.resolution_note, nowIso(), r.id);
      requestEvent(r.id, 'under_review', note || 'More information requested', req.admin.email);
      bumpVersion(r.id);
      await notifyCustomer(orderDetail(order.order_no), 'return_update', { ref_no: r.ref_no, request_status: 'under_review', note: note || 'We need more information about your request.' });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // cancel (withdraw)
    if (action === 'cancel') {
      db.prepare("UPDATE requests SET status = 'cancelled', resolution_note = ?, resolved_at = ?, resolved_by = ?, updated_at = ? WHERE id = ?").run(note || 'Cancelled', nowIso(), req.admin.email, nowIso(), r.id);
      requestEvent(r.id, 'cancelled', note || 'Cancelled', req.admin.email);
      bumpVersion(r.id);
      log(req, 'request_cancel', { ref_no: r.ref_no });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // complete
    if (action === 'complete') {
      db.prepare("UPDATE requests SET status = 'completed', resolved_at = COALESCE(resolved_at, ?), resolved_by = COALESCE(resolved_by, ?), updated_at = ? WHERE id = ?").run(nowIso(), req.admin.email, nowIso(), r.id);
      requestEvent(r.id, 'completed', note || 'Completed', req.admin.email);
      bumpVersion(r.id);
      await notifyCustomer(orderDetail(order.order_no), 'return_update', { ref_no: r.ref_no, request_status: 'completed', note: note || 'Your request is completed.' });
      log(req, 'request_complete', { ref_no: r.ref_no });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // issue_instructions (alias handled by courier endpoint)
    if (action === 'issue_instructions') {
      db.prepare("UPDATE requests SET status = 'return_instructions_issued', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'return_instructions_issued', note || 'Return instructions issued', req.admin.email);
      bumpVersion(r.id);
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // mark_awaiting_pickup
    if (action === 'mark_awaiting_pickup') {
      db.prepare("UPDATE requests SET status = 'awaiting_pickup', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'awaiting_pickup', note || 'Awaiting pickup', req.admin.email);
      bumpVersion(r.id);
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // mark_picked_up
    if (action === 'mark_picked_up') {
      db.prepare("UPDATE requests SET status = 'in_transit', courier_status = 'picked_up', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'in_transit', note || 'Picked up by courier', req.admin.email);
      bumpVersion(r.id);
      await notifyCustomer(orderDetail(order.order_no), 'return_update', { ref_no: r.ref_no, request_status: 'in_transit', note: 'Your return has been picked up.' });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // refund_success / refund_failed
    if (action === 'refund_success') {
      db.prepare("UPDATE requests SET status = 'completed', refund_status = 'refunded', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'refunded', note || 'Refund completed', req.admin.email);
      bumpVersion(r.id);
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    if (action === 'refund_failed') {
      db.prepare("UPDATE requests SET refund_status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'refund_failed', note || 'Refund failed', req.admin.email);
      bumpVersion(r.id);
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // create_replacement
    if (action === 'create_replacement') {
      db.prepare("UPDATE requests SET status = 'exchange_processing', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'exchange_processing', note || 'Replacement processing', req.admin.email);
      bumpVersion(r.id);
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    // dispatch_replacement
    if (action === 'dispatch_replacement') {
      db.prepare("UPDATE requests SET status = 'replacement_dispatched', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
      requestEvent(r.id, 'replacement_dispatched', note || 'Replacement dispatched', req.admin.email);
      bumpVersion(r.id);
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    return res.status(400).json({ error: 'Unknown action.' });
  });

  // Courier details save
  adminRouter.post('/requests/:id/courier', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) return res.status(409).json({ error: 'Version mismatch.', current: r });
    if (!['approved','return_instructions_issued','awaiting_pickup'].includes(r.status)) return res.status(400).json({ error: 'Courier details can be saved after approval.' });
    const courier = String(req.body?.courier_name || '').trim().slice(0,80);
    const awb = String(req.body?.awb || '').trim().slice(0,80);
    const url = String(req.body?.tracking_url || '').trim().slice(0,500);
    const pickupDate = String(req.body?.pickup_date || '').trim().slice(0,40);
    const pickupAddress = String(req.body?.pickup_address || '').trim().slice(0,500);
    const handover = String(req.body?.handover_instructions || '').trim().slice(0,500);
    const cstatus = String(req.body?.courier_status || 'booked').trim().slice(0,40);
    if (url && !/^https?:\/\//.test(url)) return res.status(400).json({ error: 'Tracking URL must start with http:// or https://.' });
    db.prepare(`UPDATE requests SET courier_name = ?, awb = ?, tracking_url = ?, pickup_date = ?, pickup_address = ?, handover_instructions = ?, courier_status = ?, status = 'return_instructions_issued', updated_at = ? WHERE id = ?`)
      .run(courier, awb, url, pickupDate, pickupAddress, handover, cstatus, nowIso(), r.id);
    requestEvent(r.id, 'return_instructions_issued', `Courier ${courier} ${awb}`.trim(), req.admin.email);
    bumpVersion(r.id);
    const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    await notifyCustomer(order, 'return_update', { ref_no: r.ref_no, request_status: 'return_instructions_issued', note: `Return pickup arranged. Courier: ${courier}, tracking: ${awb}. ${handover}` });
    log(req, 'request_courier', { ref_no: r.ref_no, courier, awb });
    res.json(updated);
  });

  // Receive returned item
  adminRouter.post('/requests/:id/receive', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) return res.status(409).json({ error: 'Version mismatch.', current: r });
    if (!['in_transit','awaiting_pickup','return_instructions_issued','approved'].includes(r.status)) return res.status(400).json({ error: 'Item cannot be received from current status.' });
    const condition = String(req.body?.package_condition || '').trim().slice(0,200);
    const receivedQty = Number(req.body?.received_qty ?? r.qty ?? 0);
    const notes = String(req.body?.notes || '').trim().slice(0,500);
    if (r.received_at) return res.status(409).json({ error: 'This return has already been received.' });
    db.prepare(`UPDATE requests SET status = 'inspection_pending', received_at = ?, received_by = ?, package_condition = ?, received_qty = ?, inspection_notes = ?, updated_at = ? WHERE id = ?`)
      .run(nowIso(), req.admin.email, condition, receivedQty, notes, nowIso(), r.id);
    requestEvent(r.id, 'received', `Received: ${condition}`, req.admin.email);
    bumpVersion(r.id);
    const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    await notifyCustomer(order, 'return_update', { ref_no: r.ref_no, request_status: 'received', note: 'Your returned item has been received and is being inspected.' });
    log(req, 'request_receive', { ref_no: r.ref_no });
    res.json(updated);
  });

  // Inspect returned item
  adminRouter.post('/requests/:id/inspect', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) return res.status(409).json({ error: 'Version mismatch.', current: r });
    if (r.status !== 'inspection_pending' && r.status !== 'received') return res.status(400).json({ error: 'Inspection can only be done after receipt.' });
    if (r.inspection_outcome) return res.status(409).json({ error: 'Inspection already recorded.' });
    const outcome = String(req.body?.outcome || '').trim();
    if (!['resellable','damaged','partial','rejected'].includes(outcome)) return res.status(400).json({ error: 'Invalid inspection outcome.' });
    const acceptedQty = Number(req.body?.accepted_qty ?? (outcome === 'rejected' || outcome === 'damaged' ? 0 : (r.received_qty || r.qty || 0)));
    const notes = String(req.body?.notes || '').trim().slice(0,500);
    const accepted = acceptedQty > 0;
    // adjust stock for accepted qty
    if (accepted && r.variant_id) {
      adjustStock(r.variant_id, acceptedQty, 'return', `Return accepted: ${r.ref_no}`, { orderId: r.order_id, adminEmail: req.admin.email });
    }
    const newStatus = (outcome === 'rejected' || outcome === 'damaged') ? 'rejected' : 'accepted';
    db.prepare(`UPDATE requests SET status = ?, inspection_outcome = ?, inspection_notes = ?, inspection_at = ?, inspection_by = ?, received_qty = COALESCE(received_qty, qty), updated_at = ? WHERE id = ?`)
      .run(newStatus, outcome, notes, nowIso(), req.admin.email, nowIso(), r.id);
    requestEvent(r.id, newStatus, `Inspection: ${outcome} (accepted ${acceptedQty})`, req.admin.email);
    bumpVersion(r.id);
    const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    await notifyCustomer(order, 'return_update', { ref_no: r.ref_no, request_status: newStatus, note: `Inspection result: ${outcome}.` });
    log(req, 'request_inspect', { ref_no: r.ref_no, outcome, acceptedQty });
    res.json(updated);
  });

  // Refund processing
  adminRouter.post('/requests/:id/refund', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) return res.status(409).json({ error: 'Version mismatch.', current: r });
    if (['refunded','manually_confirmed','processing'].includes(r.refund_status)) return res.status(409).json({ error: 'A refund for this request is already processing or complete.' });
    const amount = Number(req.body?.amount ?? r.refund_amount ?? 0);
    if (!Number.isInteger(amount) || amount < 1) return res.status(400).json({ error: 'Please enter a refund amount.' });
    const mode = String(req.body?.mode || '');
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    const alreadyRefunded = (r.refund_status === 'refunded' || r.refund_status === 'manually_confirmed') ? (r.refund_amount || 0) : 0;
    const refundable = (order?.total || 0) - alreadyRefunded;
    if (amount > refundable) return res.status(400).json({ error: `Refund cannot exceed the refundable balance of Rs ${refundable}.` });

    if (mode === 'gateway') {
      if (!order.razorpay_payment_id) return res.status(400).json({ error: 'This order has no verified online payment to refund. Use the manual refund option.' });
      if (!razorpayEnabled()) return res.status(503).json({ error: 'Razorpay keys are not configured on the server.' });
      try {
        const refund = await razorpayRefund(order.razorpay_payment_id, Math.round(amount * 100), { request: r.ref_no, order_no: order.order_no });
        const refundStatus = ['processed','pending','created'].includes(refund.status) ? (refund.status === 'processed' ? 'refunded' : 'processing') : 'processing';
        db.prepare('UPDATE requests SET refund_amount = ?, refund_status = ?, refund_mode = ?, refund_ref = ?, status = ?, updated_at = ? WHERE id = ?')
          .run(amount, refundStatus, 'gateway', refund.id || '', refundStatus === 'refunded' ? 'completed' : 'refund_processing', nowIso(), r.id);
        if (refundStatus === 'refunded') db.prepare("UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
        addEvent(order.id, 'refund_' + refundStatus, `Gateway refund of Rs ${amount} (${refund.id}) by ${req.admin.email}`);
        requestEvent(r.id, refundStatus === 'refunded' ? 'refunded' : 'refund_processing', `Gateway refund ${refund.id}`, req.admin.email);
        bumpVersion(r.id);
        await notifyCustomer(orderDetail(order.order_no), 'refund_update', { refund_status: refundStatus, refund_ref: refund.id || '-' });
        log(req, 'refund_gateway', { ref_no: r.ref_no, amount, refund_id: refund.id, provider_status: refund.status });
        return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
      } catch (err) {
        db.prepare("UPDATE requests SET refund_status = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), r.id);
        requestEvent(r.id, 'refund_failed', String(err.message || err), req.admin.email);
        bumpVersion(r.id);
        return res.status(502).json({ error: 'Razorpay refund failed: ' + String(err.message || err) });
      }
    }
    if (mode === 'manual') {
      const ref = String(req.body?.ref || '').trim().slice(0,120);
      if (ref.length < 3) return res.status(400).json({ error: 'Please enter the refund reference (cash receipt no, UPI reference or bank transfer no).' });
      db.prepare("UPDATE requests SET refund_amount = ?, refund_status = 'manually_confirmed', refund_mode = 'manual', refund_ref = ?, status = 'completed', updated_at = ? WHERE id = ?").run(amount, ref, nowIso(), r.id);
      db.prepare("UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?").run(nowIso(), order.id);
      addEvent(order.id, 'refunded', `Manual refund of Rs ${amount}, reference ${ref} (${req.admin.email})`);
      requestEvent(r.id, 'manually_confirmed', `Manual refund ref ${ref}`, req.admin.email);
      bumpVersion(r.id);
      await notifyCustomer(orderDetail(order.order_no), 'refund_update', { refund_status: 'manually_confirmed', refund_ref: ref });
      log(req, 'refund_manual', { ref_no: r.ref_no, amount, ref });
      return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
    }
    return res.status(400).json({ error: 'Choose gateway or manual refund.' });
  });

  // Exchange: create replacement (check stock & price diff)
  adminRouter.post('/requests/:id/exchange-create', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) return res.status(409).json({ error: 'Version mismatch.', current: r });
    if (r.type !== 'exchange') return res.status(400).json({ error: 'Not an exchange request.' });
    if (!['accepted','approved'].includes(r.status)) return res.status(400).json({ error: 'Exchange can be created after item inspection/acceptance.' });
    const repVariantId = Number(req.body?.replacement_variant_id || r.exchange_variant_id);
    const rep = db.prepare('SELECT v.*, p.name AS product_name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.active = 1').get(repVariantId);
    if (!rep) return res.status(400).json({ error: 'Replacement variant not found.' });
    const qty = Number(req.body?.qty || r.exchange_qty || r.qty || 1);
    if (rep.stock !== null && rep.stock < qty) return res.status(409).json({ error: `Only ${rep.stock} units of replacement available.` });
    const originalItem = r.variant_id ? db.prepare('SELECT price FROM variants WHERE id = ?').get(r.variant_id) : null;
    const priceDiff = (rep.price - (originalItem?.price || 0)) * qty;
    db.prepare("UPDATE requests SET status = 'exchange_processing', exchange_variant_id = ?, exchange_qty = ?, price_difference = ?, updated_at = ? WHERE id = ?")
      .run(repVariantId, qty, priceDiff, nowIso(), r.id);
    requestEvent(r.id, 'exchange_processing', `Replacement: ${rep.product_name} (${rep.label}) qty ${qty}, price diff Rs ${priceDiff}`, req.admin.email);
    bumpVersion(r.id);
    const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    await notifyCustomer(order, 'return_update', { ref_no: r.ref_no, request_status: 'exchange_processing', note: `Replacement arranged. Price difference: Rs ${priceDiff}.` });
    log(req, 'exchange_create', { ref_no: r.ref_no, repVariantId, qty, priceDiff });
    res.json(updated);
  });

  // Exchange dispatch (replacement shipped)
  adminRouter.post('/requests/:id/exchange-dispatch', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    if (!versionCheck(r, req.body)) return res.status(409).json({ error: 'Version mismatch.', current: r });
    if (r.status !== 'exchange_processing') return res.status(400).json({ error: 'Replacement must be created first.' });
    const courier = String(req.body?.courier_name || '').trim().slice(0,80);
    const awb = String(req.body?.awb || '').trim().slice(0,80);
    const url = String(req.body?.tracking_url || '').trim().slice(0,500);
    if (!courier || !awb) return res.status(400).json({ error: 'Courier name and tracking number are required.' });
    if (url && !/^https?:\/\//.test(url)) return res.status(400).json({ error: 'Tracking URL must start with http:// or https://.' });
    // decrement replacement stock
    const qty = r.exchange_qty || r.qty || 1;
    if (r.exchange_variant_id) adjustStock(r.exchange_variant_id, -qty, 'sale', `Exchange replacement ${r.ref_no}`, { orderId: r.order_id, adminEmail: req.admin.email });
    db.prepare("UPDATE requests SET status = 'replacement_dispatched', courier_name = ?, awb = ?, tracking_url = ?, updated_at = ? WHERE id = ?").run(courier, awb, url, nowIso(), r.id);
    requestEvent(r.id, 'replacement_dispatched', `Replacement shipped ${courier} ${awb}`, req.admin.email);
    bumpVersion(r.id);
    const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id);
    const order = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id = ?').get(r.order_id).order_no);
    await notifyCustomer(order, 'return_update', { ref_no: r.ref_no, request_status: 'replacement_dispatched', note: `Replacement shipped. Courier: ${courier}, tracking: ${awb}.` });
    log(req, 'exchange_dispatch', { ref_no: r.ref_no, courier, awb });
    res.json(updated);
  });

  // Legacy resolve endpoint (backward compat)
  adminRouter.post('/requests/:id/resolve', async (req, res) => {
    const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(Number(req.params.id));
    if (!r) return res.status(404).json({ error: 'Request not found.' });
    const action = String(req.body?.action || '');
    const note = String(req.body?.note || '').trim().slice(0,500);
    if (action === 'approve') {
      req.body = { ...req.body, action: 'approve', version: r.version, note };
      // delegate by calling transition logic inline: reuse by forwarding
    }
    // Simple delegation: map actions
    if (action === 'approve' || action === 'reject' || action === 'resolve') {
      const mapped = action === 'resolve' ? 'complete' : action;
      // set body and re-run transition handler by direct db? Instead, replicate minimal:
      if (mapped === 'approve') {
        db.prepare("UPDATE requests SET status='approved', resolution_note=?, resolved_by=?, updated_at=? WHERE id=?").run(note, req.admin.email, nowIso(), r.id);
        requestEvent(r.id,'approved',note||'Approved',req.admin.email);
        if (r.type==='cancel') {
          if (r.order_id) {
            const o = orderDetail(db.prepare('SELECT order_no FROM orders WHERE id=?').get(r.order_id).order_no);
            if (o && !['cancelled','delivered'].includes(o.status)) {
              db.prepare("UPDATE orders SET status='cancelled', cancel_reason=?, updated_at=? WHERE id=?").run(r.reason||'Customer cancellation', nowIso(), r.order_id);
              addEvent(r.order_id,'cancelled','Cancellation approved ('+req.admin.email+')');
            }
          }
          db.prepare("UPDATE requests SET status='resolved', resolved_at=?, resolved_by=?, updated_at=? WHERE id=?").run(nowIso(), req.admin.email, nowIso(), r.id);
          requestEvent(r.id,'resolved','Resolved after approval',req.admin.email);
        }
        bumpVersion(r.id);
        return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
      }
      if (mapped === 'reject') {
        if (!note) return res.status(400).json({ error: 'Please give a reason.' });
        db.prepare("UPDATE requests SET status='rejected', resolution_note=?, resolved_at=?, resolved_by=?, updated_at=? WHERE id=?").run(note, nowIso(), req.admin.email, nowIso(), r.id);
        requestEvent(r.id,'rejected',note,req.admin.email);
        bumpVersion(r.id);
        return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
      }
      if (mapped === 'complete') {
        db.prepare("UPDATE requests SET status='completed', resolved_at=COALESCE(resolved_at,?), resolved_by=COALESCE(resolved_by,?), updated_at=? WHERE id=?").run(nowIso(), req.admin.email, nowIso(), r.id);
        requestEvent(r.id,'completed',note||'Completed',req.admin.email);
        bumpVersion(r.id);
        return res.json(db.prepare('SELECT * FROM requests WHERE id = ?').get(r.id));
      }
    }
    return res.status(400).json({ error: 'Unknown action.' });
  });
}

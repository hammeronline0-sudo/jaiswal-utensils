(function () {
  'use strict';
  window.$ = window.$ || ((id) => document.getElementById(id));
  const $ = window.$;
  const J = window.JU;
  const api = J.api;
  const state = { admin: null, setupCode: null, current: 'dashboard', data: {} };
  window.ADM = state;

  function money(n) { return J.money(n); }
  function esc(v) { return J.escapeHtml(v); }
  function toast(t, k) { J.toast(t, k); }

  async function call(path, opts) {
    try { return await api(path, opts); }
    catch (e) { toast(e.message || 'Request failed', 'error'); throw e; }
  }

  function modal(html) {
    const root = $('modal-root');
    root.innerHTML = '<div class="modal-backdrop" onclick="ADM.closeModal(event)">' +
      '<div class="modal" onclick="event.stopPropagation()">' + html + '</div></div>';
  }
  state.closeModal = function (e) { if (!e || e.target.classList.contains('modal-backdrop')) $('modal-root').innerHTML = ''; };

  function labelCells(headers, rowHtml) {
    try {
      const tpl = document.createElement('template');
      tpl.innerHTML = '<table><tbody>' + rowHtml + '</tbody></table>';
      const tr = tpl.content.querySelector('tr');
      if (!tr) return rowHtml;
      Array.from(tr.children).forEach((td, i) => { if (headers[i] !== undefined) td.setAttribute('data-label', headers[i]); });
      return tpl.innerHTML.replace(/^<table><tbody>/, '').replace(/<\/tbody><\/table>$/, '');
    } catch (e) { return rowHtml; }
  }

  function table(headers, rows, renderRow) {
    return '<div class="table-wrap"><table class="admin-table"><thead><tr>' +
      headers.map((h) => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
      (rows.length ? rows.map((r) => labelCells(headers, renderRow(r))).join('') : '<tr class="empty-row"><td colspan="' + headers.length + '" class="muted center">No records</td></tr>') +
      '</tbody></table></div>';
  }

  function badge(text, kind) {
    return '<span class="badge ' + (kind || '') + '">' + esc(text) + '</span>';
  }

  function statusBadge(s) {
    const kind = s === 'delivered' ? 'green' : s === 'cancelled' ? 'red' : s === 'payment_pending' ? 'amber' : s === 'shipped' ? 'blue' : '';
    return '<span class="badge ' + kind + '">' + esc(J.statusLabel({ status: s })) + '</span>';
  }

  const SECTIONS = [
    { key: 'dashboard', label: 'Dashboard', perm: 'dashboard' },
    { key: 'traffic', label: 'Website traffic', perm: 'traffic' },
    { key: 'notifications', label: 'Notifications', perm: 'notifications' },
    { key: 'orders', label: 'Orders', perm: 'orders' },
    { key: 'requests', label: 'Cancel / return requests', perm: 'requests_view' },
    { key: 'payments', label: 'Payments & refunds', perm: 'payments' },
    { key: 'products', label: 'Products', perm: 'products' },
    { key: 'inventory', label: 'Stock / Inventory', perm: 'inventory' },
    { key: 'categories', label: 'Categories', perm: 'products' },
    { key: 'settings', label: 'Store settings', perm: 'settings' },
    { key: 'staff', label: 'Staff & security', perm: 'staff' },
    { key: 'audit', label: 'Audit log', perm: 'settings' },
  ];

  function navHtml() {
    return '<aside class="admin-sidebar"><div class="admin-brand">Jaiswal Utensils<br><small>Owner admin</small></div>' +
      '<nav>' + SECTIONS.map((s) => '<button class="side-link" data-sec="' + s.key + '">' + esc(s.label) + '</button>').join('') + '</nav>' +
      '<div class="side-foot"><a href="/">View shop</a></div></aside>';
  }

  function shell() {
    const main = document.querySelector('main.wrap');
    main.innerHTML = '<div class="admin-shell">' + navHtml() + '<section class="admin-main">' +
      '<div class="admin-topbar"><div class="admin-title" id="sec-title">Dashboard</div>' +
      '<div class="topbar-right"><button class="bell" id="bell-btn" type="button">Notifications <span class="bell-count" id="bell-count">0</span></button>' +
      '<span class="muted small" id="admin-email"></span><button class="btn ghost small" id="logout-main" type="button">Log out</button></div></div>' +
      '<div id="sec-body" class="sec-body"></div></section></div>';
    document.querySelectorAll('.side-link').forEach((b) => b.addEventListener('click', () => loadSection(b.dataset.sec)));
    if (state.admin) $('admin-email').textContent = state.admin.email + ' (' + state.admin.role + ')';
    $('logout-main').addEventListener('click', logout);
    $('bell-btn').addEventListener('click', () => loadSection('notifications'));
    pollNotifications();
    setInterval(pollNotifications, 20000);
  }

  async function pollNotifications() {
    if (!state.admin) return;
    try {
      const d = await api('/api/admin/notifications?unread=1');
      const el = $('bell-count');
      if (el) el.textContent = d.unread;
      if (d.unread > 0) el.classList.add('has');
      else el.classList.remove('has');
    } catch (e) {}
  }

  async function boot() {
    $('loading').hidden = false;
    try {
      const me = await api('/api/admin/me');
      state.admin = me;
      $('loading').hidden = true;
      $('panel').hidden = false;
      $('admin-email').textContent = me.email + ' (' + me.role + ')';
      $('logout-btn').hidden = false;
      shell();
      loadSection('dashboard');
    } catch (e) {
      $('loading').hidden = true;
      // show login or setup
      await showLogin();
    }
  }

  async function showLogin() {
    try {
      const st = await api('/api/admin/setup-status');
      if (st.needs_setup) {
        $('login-form').hidden = true;
        showSetup();
        return;
      }
    } catch (e) {}
    $('login-form').hidden = false;
    $('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('login-email').value.trim();
      const password = $('login-password').value;
      try {
        const r = await api('/api/admin/login', { method: 'POST', body: { email, password } });
        state.admin = r.admin;
        $('login-form').hidden = true;
        $('panel').hidden = false;
        $('admin-email').textContent = r.admin.email + ' (' + r.admin.role + ')';
        $('logout-btn').hidden = false;
        shell();
        loadSection('dashboard');
      } catch (err) {
        J.showMsg($('login-msg'), err.message, false);
      }
    }, { once: true });
  }

  function showSetup() {
    const main = document.querySelector('main.wrap');
    main.innerHTML = '<div class="panel" style="max-width:480px;margin:40px auto"><h3 class="form-title">First-time owner setup</h3>' +
      '<p class="form-sub">No owner account exists yet. Enter the setup code printed in the server console, then choose your email and password.</p>' +
      '<div class="field"><label>Setup code</label><input id="setup-code" placeholder="Code from server console"></div>' +
      '<div class="field"><label>Email</label><input id="setup-email" type="email"></div>' +
      '<div class="field"><label>Name</label><input id="setup-name" placeholder="Owner name"></div>' +
      '<div class="field"><label>Password (at least 10 characters)</label><input id="setup-password" type="password"></div>' +
      '<button class="btn" id="setup-btn" type="button">Create owner account</button><div class="form-msg" id="setup-msg"></div></div>';
    $('setup-btn').addEventListener('click', async () => {
      try {
        await api('/api/admin/setup', { method: 'POST', body: {
          code: $('setup-code').value.trim(),
          email: $('setup-email').value.trim(),
          name: $('setup-name').value.trim(),
          password: $('setup-password').value,
        }});
        J.showMsg($('setup-msg'), 'Owner account created. Please log in.', true);
        setTimeout(() => location.reload(), 1200);
      } catch (e) { J.showMsg($('setup-msg'), e.message, false); }
    });
  }

  async function logout() {
    try { await api('/api/admin/logout', { method: 'POST' }); } catch (e) {}
    location.reload();
  }

  async function loadSection(key) {
    state.current = key;
    document.querySelectorAll('.side-link').forEach((b) => b.classList.toggle('active', b.dataset.sec === key));
    const sec = SECTIONS.find((s) => s.key === key);
    $('sec-title').textContent = sec ? sec.label : key;
    const body = $('sec-body');
    body.innerHTML = '<p class="loading">Loading...</p>';
    const fn = window.ADM.sections && window.ADM.sections[key];
    if (typeof fn === 'function') { try { await fn(body); } catch (e) { body.innerHTML = '<div class="notice error">' + esc(e.message) + '</div>'; } }
    else body.innerHTML = '<div class="notice">Section not built yet.</div>';
  }
  state.loadSection = loadSection;

  state.sections = {};

  // ---------- dashboard ----------
  state.sections.dashboard = async function (body) {
    const d = await call('/api/admin/summary');
    const cards = [
      ['Orders', d.statusCounts ? Object.values(d.statusCounts).reduce((a, b) => a + b, 0) : 0],
      ['Today orders', d.today.c],
      ['Today sales', money(d.today.s)],
      ['Today page views', d.trafficToday ? d.trafficToday.page_views : 0],
      ['Today visitors', d.trafficToday ? d.trafficToday.visitors : 0],
      ['Collected', money(d.sales.collected)],
      ['Net (collected - refunds)', money(d.sales.net)],
      ['COD due', money(d.codDue || 0)],
      ['Pending payments', d.pendingPay],
      ['Open orders', d.statusCounts ? (d.statusCounts.placed || 0) + (d.statusCounts.processing || 0) + (d.statusCounts.packing || 0) + (d.statusCounts.packed || 0) : 0],
      ['Customers', d.customers],
      ['Low stock', d.lowStock.length],
      ['Out of stock', d.outOfStock],
      ['Pending requests', d.pendingRequests],
      ['Pending reviews', d.pendingReviews],
      ['Open support', d.openSupport],
      ['Failed messages', d.failedNotifications],
    ];
    body.innerHTML = '<div class="stat-grid">' + cards.map(([l, v]) => '<div class="stat-card"><div class="stat-value">' + esc(v) + '</div><div class="stat-label">' + esc(l) + '</div></div>').join('') + '</div>' +
      '<h3 class="mt">Orders by status</h3>' + table(['Status', 'Count'], Object.entries(d.statusCounts || {}), ([s, c]) => '<tr><td>' + esc(J.statusLabel({ status: s })) + '</td><td>' + c + '</td></tr>') +
      '<h3 class="mt">Low stock</h3>' + (d.lowStock.length ? table(['Product', 'Variant', 'Stock', 'Limit'], d.lowStock, (r) => '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.label) + '</td><td>' + esc(r.stock) + '</td><td>' + esc(r.low_stock_limit) + '</td></tr>') : '<p class="muted">No low stock.</p>') +
      '<h3 class="mt">Top viewed</h3>' + table(['Product', 'Views'], d.topViewed || [], (r) => '<tr><td>' + esc(r.name) + '</td><td>' + r.views + '</td></tr>') +
      '<h3 class="mt">Top searches</h3>' + table(['Search', 'Times'], d.topSearches || [], (r) => '<tr><td>' + esc(r.query) + '</td><td>' + r.c + '</td></tr>');
  };

  // ---------- tasks ----------
  state.sections.tasks = async function (body) {
    const d = await call('/api/admin/tasks');
    const renderOrders = (list, title) => '<h3 class="mt">' + esc(title) + ' (' + (list || []).length + ')</h3>' +
      table(['Order', 'Customer', 'Amount', 'Status', 'Date'], (list || []).slice(0, 20), (o) => '<tr><td><a href="#order/' + esc(o.order_no) + '" data-ord="' + esc(o.order_no) + '">' + esc(o.order_no) + '</a></td><td>' + esc(o.contact_name) + '</td><td>' + money(o.total) + '</td><td>' + statusBadge(o.status) + '</td><td class="small">' + esc(o.created_at) + '</td></tr>');
    body.innerHTML = renderOrders(d.to_confirm, 'To confirm') + renderOrders(d.to_pack, 'To pack') + renderOrders(d.to_dispatch, 'To dispatch') +
      renderOrders(d.out_for_delivery, 'Out for delivery') + renderOrders(d.payment_exceptions, 'Payment exceptions') +
      '<h3 class="mt">Requests (' + (d.requests || []).length + ')</h3>' + table(['Ref', 'Type', 'Order', 'Customer', 'Date'], d.requests || [], (r) => '<tr><td>' + esc(r.ref_no) + '</td><td>' + esc(r.type) + '</td><td>' + esc(r.order_no) + '</td><td>' + esc(r.contact_name) + '</td><td class="small">' + esc(r.created_at) + '</td></tr>') +
      '<h3 class="mt">Low stock (' + (d.low_stock || []).length + ')</h3>' + table(['Product', 'Variant', 'Stock', 'Limit'], d.low_stock || [], (r) => '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.label) + '</td><td>' + esc(r.stock) + '</td><td>' + esc(r.low_stock_limit) + '</td></tr>') +
      '<p class="mt">Pending reviews: ' + (d.reviews || 0) + ' | Open support: ' + (d.support || 0) + ' | Failed messages: ' + (d.failed_notifications || 0) + '</p>';
    body.querySelectorAll('[data-ord]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openOrder(a.dataset.ord); }));
  };

  // ---------- notifications ----------
  state.sections.notifications = async function (body) {
    const d = await call('/api/admin/notifications');
    body.innerHTML = '<div class="row-between"><h3>Notifications</h3><div><button class="btn ghost small" id="mark-all-read">Mark all read</button></div></div>' +
      '<div class="field" style="max-width:240px"><label>Filter by type</label><select id="notif-type"><option value="">All</option>' + (d.types || []).map((t) => '<option value="' + esc(t) + '">' + esc(t) + '</option>').join('') + '</select></div>' +
      table(['', 'Type', 'Title', 'Body', 'Date'], d.items || [], (n) => '<tr class="' + (n.is_read ? '' : 'unread') + '"><td>' + (n.is_read ? '' : '●') + '</td><td>' + esc(n.type) + '</td><td>' + esc(n.title) + '</td><td class="small">' + esc(n.body || '') + '</td><td class="small">' + esc(n.created_at) + '</td></tr>');
    $('mark-all-read').addEventListener('click', async () => { await call('/api/admin/notifications/read-all', { method: 'POST' }); loadSection('notifications'); });
    $('notif-type').addEventListener('change', async (e) => {
      const t = e.target.value;
      const dd = await call('/api/admin/notifications' + (t ? '?type=' + encodeURIComponent(t) : ''));
      // re-render list only
      const tbl = body.querySelector('table');
      if (tbl) tbl.outerHTML = table(['', 'Type', 'Title', 'Body', 'Date'], dd.items || [], (n) => '<tr class="' + (n.is_read ? '' : 'unread') + '"><td>' + (n.is_read ? '' : '●') + '</td><td>' + esc(n.type) + '</td><td>' + esc(n.title) + '</td><td class="small">' + esc(n.body || '') + '</td><td class="small">' + esc(n.created_at) + '</td></tr>').replace('<div class="table-wrap">', '').replace('</div>', '');
    });
  };

  async function openOrder(orderNo) {
    loadSection('orders');
    setTimeout(async () => {
      try { if (window.ADM.showOrderDetail) await window.ADM.showOrderDetail(orderNo); } catch (e) {}
    }, 300);
  }
  state.openOrder = openOrder;

  state.toast = toast;
  state.loadSection = loadSection;
  state.openOrder = openOrder;
  window.ADM.sections = state.sections;
  window.ADM.call = call;
  window.ADM.modal = modal;
  window.ADM.table = table;
  window.ADM.esc = esc;
  window.ADM.money = money;
  window.ADM.statusBadge = statusBadge;
  window.ADM.toast = toast;
  window.ADM.loadSection = loadSection;
  window.ADM.openOrder = openOrder;

  document.addEventListener('DOMContentLoaded', boot);
})();

(function () {
  const $ = window.$ || ((id) => document.getElementById(id));
  const J = window.JU;
  const S = window.ADM;
  const call = S.call;
  const modal = S.modal;
  const table = S.table;
  const esc = S.esc;
  const money = S.money;
  const statusBadge = S.statusBadge;

  function openOrderDetail(orderNo) { S.openOrder(orderNo); }
  function loadSection(k) { S.loadSection(k); }

  async function showOrderDetail(orderNo) {
    const o = await call('/api/admin/orders/' + encodeURIComponent(orderNo));
    const items = table(['', 'Item', 'Qty', 'Price', 'Amount', 'SKU'], o.items || [], (it) => '<tr><td><img src="' + esc(it.variant_image || it.product_image || '') + '" style="width:40px;height:40px;object-fit:cover;border-radius:6px" onerror="this.style.display=\'none\'"></td><td>' + esc(it.name) + '<br><small>' + esc(it.variant_label) + '</small></td><td>' + esc(it.qty) + '</td><td>' + money(it.price) + '</td><td>' + money(it.price * it.qty) + '</td><td>' + esc(it.sku || '-') + '</td></tr>');
    const events = (o.events || []).map((e) => '<li><strong>' + esc(J.statusLabel({ status: e.status })) + '</strong> <span class="small muted">' + esc(e.created_at) + '</span><br><span class="small">' + esc(e.note || '') + '</span></li>').join('');
    const packing = o.packing;
    const checked = new Set((packing && packing.checked) || []);
    const checks = (packing && packing.checks) || {};
    const checklistItems = (o.items || []).map((it) => '<label class="check-row"><input type="checkbox" data-item="' + it.id + '"' + (checked.has(String(it.id)) ? ' checked' : '') + '> ' + esc(it.name) + ' (' + esc(it.variant_label) + ') x ' + esc(it.qty) + '</label>').join('');
    const checksHtml = ['product_condition', 'packaging', 'accessories', 'slip'].map((k) => '<label class="check-row"><input type="checkbox" data-check="' + k + '"' + (checks[k] ? ' checked' : '') + '> ' + ({ product_condition: 'Product condition checked', packaging: 'Packaging checked', accessories: 'Required accessories included', slip: 'Invoice / packing slip included' }[k]) + '</label>').join('');
    const courierHtml = '<div class="form-grid">' +
      '<div class="field"><label>Courier company</label><input id="courier-name" value="' + esc(o.courier_name || '') + '"></div>' +
      '<div class="field"><label>AWB / tracking number</label><input id="awb" value="' + esc(o.awb || '') + '"></div>' +
      '<div class="field"><label>Tracking URL</label><input id="tracking-url" value="' + esc(o.tracking_url || '') + '"></div>' +
      '<div class="field"><label>Dispatch date</label><input id="dispatch-date" value="' + esc(o.dispatch_date || '') + '"></div>' +
      '<div class="field"><label>Estimated delivery</label><input id="est-delivery" value="' + esc(o.est_delivery || '') + '"></div>' +
      '<div class="field"><label>Shipping note</label><input id="ship-note" value="' + esc(o.ship_note || '') + '"></div></div>';

    const body = document.getElementById('sec-body');
    body.innerHTML = '<div class="order-detail">' +
      '<div class="row-between"><h2>' + esc(o.order_no) + '</h2><div class="row">' +
      '<button class="btn ghost small" id="back-orders">Back</button>' +
      '<button class="btn ghost small" id="print-invoice">Invoice PDF</button>' +
      '<button class="btn ghost small" id="print-slip">Packing slip PDF</button></div></div>' +
      '<div class="detail-grid">' +
      '<div class="panel"><h3>Customer</h3><p><strong>' + esc(o.contact_name) + '</strong><br>Phone: +91 ' + esc(o.phone) + (o.alt_phone ? '<br>Alt: +91 ' + esc(o.alt_phone) : '') + (o.email ? '<br>Email: ' + esc(o.email) : '') + '</p><p>' + esc(o.address_line) + (o.landmark ? '<br>Landmark: ' + esc(o.landmark) : '') + '<br>' + esc(o.city) + ' - ' + esc(o.pincode) + '</p>' + (o.customer_note ? '<p>Customer note: ' + esc(o.customer_note) + '</p>' : '') + '</div>' +
      '<div class="panel"><h3>Payment</h3><p>' + esc(o.payment_label) + '<br>Status: ' + statusBadge(o.payment_status) + '<br>Method: ' + esc(o.payment_method) + '<br>Total: ' + money(o.total) + '</p><p>Subtotal ' + money(o.subtotal) + ' | Discount ' + money(o.discount) + ' | Delivery ' + money(o.delivery) + '</p>' + (o.coupon_code ? '<p>Coupon: ' + esc(o.coupon_code) + '</p>' : '') + '</div>' +
      '<div class="panel"><h3>Status & actions</h3><p>Current: ' + statusBadge(o.status) + '</p>' +
      '<div class="field"><label>Change status</label><select id="status-select">' + ['payment_pending', 'placed', 'confirmed', 'processing', 'packing', 'packed', 'ready_for_dispatch', 'shipped', 'out_for_delivery', 'delivered', 'cancelled', 'delivery_failed', 'customer_unavailable', 'delivery_rescheduled', 'shipment_delayed', 'returned_to_sender'].map((s) => '<option value="' + s + '"' + (o.status === s ? ' selected' : '') + '>' + esc(J.statusLabel({ status: s })) + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>Payment status</label><select id="pay-select">' + ['pending', 'cod', 'paid', 'failed', 'refunded'].map((s) => '<option value="' + s + '"' + (o.payment_status === s ? ' selected' : '') + '>' + esc(s) + '</option>').join('') + '</select></div>' +
      '<div class="field"><label>Internal note (owner only)</label><textarea id="internal-note" rows="3">' + esc(o.internal_note || '') + '</textarea></div>' +
      '<div class="field"><label>Tracking note</label><textarea id="tracking-note" rows="2">' + esc(o.tracking_note || '') + '</textarea></div>' +
      '<div class="field"><label>Cancel reason (if cancelling)</label><input id="cancel-reason" value="' + esc(o.cancel_reason || '') + '"></div>' +
      '<div class="check-row"><input type="checkbox" id="confirm-delivered"> I confirm this order was delivered.</div>' +
      '<div class="row"><button class="btn small" id="save-status">Save status</button>' +
      '<button class="btn ghost small" id="confirm-order-btn">Confirm order</button>' +
      '<button class="btn ghost small" id="cancel-order-btn">Cancel order</button></div></div></div>' +
      '<div class="panel"><h3>Products</h3>' + items + '</div>' +
      '<div class="panel"><h3>Packing checklist</h3>' + checklistItems + checksHtml +
      '<div class="field mt"><label>Packing note</label><textarea id="pack-note" rows="2">' + esc(packing?.note || '') + '</textarea></div>' +
      '<div class="field"><label>Exception reason (if skipping checks)</label><input id="pack-exception" value="' + esc(packing?.exception_reason || '') + '"></div>' +
      '<div class="row"><button class="btn small" id="pack-start">Start packing</button><button class="btn small" id="pack-finish">Mark packed</button><button class="btn ghost small" id="pack-ready">Ready for dispatch</button></div>' +
      '<p class="small muted">Packed by: ' + esc(packing?.packed_by || '-') + ' ' + esc(packing?.packed_at || '') + '</p></div>' +
      '<div class="panel"><h3>Courier & dispatch</h3>' + courierHtml +
      '<div class="row mt"><button class="btn small" id="dispatch-btn">Mark shipped</button><button class="btn ghost small" id="save-courier">Save courier details</button></div></div>' +
      '<div class="panel"><h3>Timeline</h3><ul class="timeline">' + events + '</ul></div>' +
      '<div class="panel"><h3>Requests for this order</h3>' + ((o.requests || []).length ? table(['Ref', 'Type', 'Status', 'Reason', 'Created'], o.requests, (r) => '<tr><td>' + esc(r.ref_no) + '</td><td>' + esc(r.type) + '</td><td>' + esc(r.status) + '</td><td>' + esc(r.reason || '') + '</td><td class="small">' + esc(r.created_at) + '</td></tr>') : '<p class="muted">No requests.</p>') + '</div>' +
      '</div>';

    $('back-orders').addEventListener('click', () => loadSection('orders'));
    $('print-invoice').addEventListener('click', () => window.open('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/invoice.pdf', '_blank'));
    $('print-slip').addEventListener('click', () => window.open('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/packing-slip.pdf', '_blank'));

    $('save-status').addEventListener('click', async () => {
      try {
        await call('/api/admin/orders/' + encodeURIComponent(o.order_no), { method: 'PATCH', body: {
          status: $('status-select').value,
          payment_status: $('pay-select').value,
          tracking_note: $('tracking-note').value,
          internal_note: $('internal-note').value,
          cancel_reason: $('cancel-reason').value,
          confirm_delivered: $('confirm-delivered').checked,
        }});
        S.toast('Order updated', 'ok');
        showOrderDetail(o.order_no);
      } catch (e) {}
    });
    $('confirm-order-btn').addEventListener('click', async () => {
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/confirm', { method: 'POST' }); S.toast('Order confirmed', 'ok'); showOrderDetail(o.order_no); } catch (e) {}
    });
    $('cancel-order-btn').addEventListener('click', async () => {
      const reason = prompt('Reason for cancellation:');
      if (!reason) return;
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/cancel', { method: 'POST', body: { reason } }); S.toast('Order cancelled', 'ok'); showOrderDetail(o.order_no); } catch (e) {}
    });

    const collectChecks = () => {
      const checked = [];
      body.querySelectorAll('input[data-item]:checked').forEach((cb) => checked.push(cb.dataset.item));
      const checks = {};
      body.querySelectorAll('input[data-check]').forEach((cb) => { checks[cb.dataset.check] = cb.checked; });
      return { checked, checks };
    };
    body.querySelectorAll('input[data-item], input[data-check]').forEach((cb) => cb.addEventListener('change', async () => {
      const { checked, checks } = collectChecks();
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/packing/update', { method: 'POST', body: { checked, checks, note: $('pack-note').value, exception_reason: $('pack-exception').value } }); } catch (e) {}
    }));
    $('pack-start').addEventListener('click', async () => {
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/packing/start', { method: 'POST' }); S.toast('Packing started', 'ok'); showOrderDetail(o.order_no); } catch (e) {}
    });
    $('pack-finish').addEventListener('click', async () => {
      const { checked, checks } = collectChecks();
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/packing/update', { method: 'POST', body: { checked, checks, note: $('pack-note').value, exception_reason: $('pack-exception').value } }); } catch (e) {}
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/packing/finish', { method: 'POST', body: { exception_reason: $('pack-exception').value } }); S.toast('Marked packed', 'ok'); showOrderDetail(o.order_no); } catch (e) {}
    });
    $('pack-ready').addEventListener('click', async () => {
      try { await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/packing/ready', { method: 'POST' }); S.toast('Ready for dispatch', 'ok'); showOrderDetail(o.order_no); } catch (e) {}
    });

    $('save-courier').addEventListener('click', async () => {
      try {
        await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/tracking', { method: 'POST', body: {
          courier_name: $('courier-name').value, awb: $('awb').value, tracking_url: $('tracking-url').value,
          dispatch_date: $('dispatch-date').value, est_delivery: $('est-delivery').value, ship_note: $('ship-note').value,
        }});
        S.toast('Courier details saved', 'ok');
      } catch (e) {}
    });
    $('dispatch-btn').addEventListener('click', async () => {
      try {
        await call('/api/admin/orders/' + encodeURIComponent(o.order_no) + '/dispatch', { method: 'POST', body: {
          courier_name: $('courier-name').value, awb: $('awb').value, tracking_url: $('tracking-url').value,
          dispatch_date: $('dispatch-date').value, est_delivery: $('est-delivery').value, ship_note: $('ship-note').value,
        }});
        S.toast('Marked shipped', 'ok'); showOrderDetail(o.order_no);
      } catch (e) {}
    });
  }

  // ---------- orders list ----------
  S.sections.orders = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Orders</h3><div class="row">' +
      '<input id="oq" placeholder="Search order, name, phone, email">' +
      '<select id="os"><option value="">All statuses</option>' + ['payment_pending', 'placed', 'confirmed', 'processing', 'packing', 'packed', 'ready_for_dispatch', 'shipped', 'out_for_delivery', 'delivered', 'cancelled', 'delivery_failed', 'customer_unavailable', 'delivery_rescheduled', 'shipment_delayed', 'returned_to_sender'].map((s) => '<option value="' + s + '">' + esc(J.statusLabel({ status: s })) + '</option>').join('') + '</select>' +
      '<select id="op"><option value="">All payments</option>' + ['pending', 'cod', 'paid', 'failed', 'refunded'].map((s) => '<option value="' + s + '">' + esc(s) + '</option>').join('') + '</select>' +
      '<select id="osort"><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="highest">Highest value</option><option value="lowest">Lowest value</option></select>' +
      '<button class="btn small" id="o-search">Search</button></div></div><div id="orders-table"></div><div id="orders-pager" class="row mt"></div>';
    async function load(page) {
      const params = new URLSearchParams();
      const q = $('oq').value.trim(); if (q) params.set('q', q);
      const st = $('os').value; if (st) params.set('status', st);
      const pm = $('op').value; if (pm) params.set('payment', pm);
      params.set('sort', $('osort').value); params.set('page', page || 1); params.set('per_page', '25');
      const d = await call('/api/admin/orders?' + params.toString());
      $('orders-table').innerHTML = table(['Order', 'Customer', 'Phone', 'Items', 'Total', 'Payment', 'Status', 'Date'], d.orders, (o) => '<tr><td><a href="#" data-ord="' + esc(o.order_no) + '">' + esc(o.order_no) + '</a></td><td>' + esc(o.contact_name) + '</td><td>' + esc(o.phone) + '</td><td>' + (o.items || []).length + '</td><td>' + money(o.total) + '</td><td>' + esc(o.payment_status) + '</td><td>' + statusBadge(o.status) + '</td><td class="small">' + esc(o.created_at) + '</td></tr>');
      $('orders-table').querySelectorAll('[data-ord]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); showOrderDetail(a.dataset.ord); }));
      const pager = $('orders-pager');
      pager.innerHTML = '';
      for (let i = 1; i <= d.pages; i++) {
        const b = document.createElement('button'); b.className = 'btn ghost small'; b.textContent = i;
        if (i === d.page) b.disabled = true;
        b.addEventListener('click', () => load(i));
        pager.appendChild(b);
      }
    }
    $('o-search').addEventListener('click', () => load(1));
    load(1);
  };

  // ---------- requests ----------
  S.sections.requests = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Cancel & return requests</h3><div class="row"><select id="rq-type"><option value="">All types</option><option value="cancel">Cancel</option><option value="return">Return</option><option value="exchange">Exchange</option></select><select id="rq-status"><option value="">All statuses</option><option value="requested">Requested</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="resolved">Resolved</option></select><button class="btn small" id="rq-search">Filter</button></div></div><div id="rq-table"></div>';
    async function load() {
      const params = new URLSearchParams();
      if ($('rq-type').value) params.set('type', $('rq-type').value);
      if ($('rq-status').value) params.set('status', $('rq-status').value);
      const res = await call('/api/admin/requests?' + params.toString());
      const rows = Array.isArray(res) ? res : (res.items || []);
      $('rq-table').innerHTML = table(['Ref', 'Type', 'Order', 'Customer', 'Reason', 'Status', 'Created', 'Actions'], rows, (r) =>
        '<tr><td>' + esc(r.ref_no) + '</td><td>' + esc(r.type) + '</td><td>' + esc(r.order_no) + '</td><td>' + esc(r.contact_name) + '<br><small>' + esc(r.phone) + '</small></td><td>' + esc(r.reason || '') + '</td><td>' + esc(r.status) + '</td><td class="small">' + esc(r.created_at) + '</td><td class="row">' +
        '<button class="btn ghost small" data-act="approve" data-id="' + r.id + '">Approve</button>' +
        '<button class="btn ghost small" data-act="reject" data-id="' + r.id + '">Reject</button>' +
        '<button class="btn ghost small" data-act="resolve" data-id="' + r.id + '">Resolve</button>' +
        '<button class="btn ghost small" data-act="refund" data-id="' + r.id + '">Refund</button></td></tr>');
      $('rq-table').querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => handleRequestAction(Number(b.dataset.id), b.dataset.act)));
    }
    async function handleRequestAction(id, act) {
      if (act === 'refund') { refundDialog(id); return; }
      const action = act === 'approve' ? 'approve' : act === 'reject' ? 'reject' : 'resolve';
      const note = prompt('Note for the customer (optional):') || '';
      try { await call('/api/admin/requests/' + id + '/resolve', { method: 'POST', body: { action, note } }); S.toast('Updated', 'ok'); load(); } catch (e) {}
    }
    async function refundDialog(id) {
      modal('<h3>Refund</h3><div class="field"><label>Amount (Rs)</label><input id="rf-amount" type="number"></div>' +
        '<div class="field"><label>Mode</label><select id="rf-mode"><option value="gateway">Gateway (Razorpay)</option><option value="manual">Manual (cash / UPI / bank)</option></select></div>' +
        '<div class="field"><label>Reference (for manual)</label><input id="rf-ref" placeholder="Receipt / UPI ref"></div>' +
        '<div class="row"><button class="btn" id="rf-go">Refund</button><button class="btn ghost" onclick="ADM.closeModal()">Cancel</button></div>');
      $('rf-go').addEventListener('click', async () => {
        try {
          await call('/api/admin/requests/' + id + '/refund', { method: 'POST', body: { amount: Number($('rf-amount').value), mode: $('rf-mode').value, ref: $('rf-ref').value } });
          S.toast('Refund recorded', 'ok'); S.closeModal(); load();
        } catch (e) {}
      });
    }
    $('rq-search').addEventListener('click', load);
    load();
  };

  // ---------- payments ----------
  S.sections.payments = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Payments & refunds</h3><div class="row"><select id="pf"><option value="">All</option><option value="paid">Paid</option><option value="pending">Pending</option><option value="failed">Failed</option><option value="cod">COD</option><option value="refund_pending">Refund pending</option><option value="refunded">Refunded</option></select><button class="btn small" id="pf-go">Filter</button></div></div><div id="pay-table"></div>';
    async function load() {
      const f = $('pf').value;
      const rows = await call('/api/admin/payments' + (f ? '?filter=' + encodeURIComponent(f) : ''));
      $('pay-table').innerHTML = table(['Order', 'Customer', 'Amount', 'Method', 'Status', 'Transaction', 'Date'], rows, (o) => '<tr><td>' + esc(o.order_no) + '</td><td>' + esc(o.contact_name) + '</td><td>' + money(o.total) + '</td><td>' + esc(o.payment_method) + '</td><td>' + esc(o.payment_status) + '</td><td class="small">' + esc(o.razorpay_payment_id || '-') + '</td><td class="small">' + esc(o.created_at) + '</td></tr>');
    }
    $('pf-go').addEventListener('click', load);
    load();
  };
  window.ADM = window.ADM || {};
  window.ADM.showOrderDetail = showOrderDetail;
})();

(function () {
  const $ = window.$ || ((id) => document.getElementById(id));
  const J = window.JU;
  const S = window.ADM;
  const call = S.call;
  const modal = S.modal;
  const table = S.table;
  const esc = S.esc;
  const money = S.money;

  // ---------- products ----------
  S.sections.products = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Products</h3><div class="row"><button class="btn small" id="add-product">Add product</button><button class="btn ghost small" id="show-archived">Archived</button></div></div><div id="prod-table"></div>';
    let showArchived = false;
    async function load() {
      const rows = await call('/api/admin/products' + (showArchived ? '?archived=1' : ''));
      $('prod-table').innerHTML = table(['Image', 'Name', 'Category', 'Price', 'Variants', 'Stock', 'Status', 'Actions'], rows, (p) => {
        const prices = p.variants.map((v) => v.price);
        const min = prices.length ? Math.min(...prices) : '-';
        const stock = p.variants.map((v) => (v.stock === null ? 'n/a' : v.stock)).join(', ');
        return '<tr><td><img src="' + esc(p.image || (p.images[0] || '')) + '" style="width:44px;height:44px;object-fit:cover;border-radius:6px" onerror="this.style.display=\'none\'"></td>' +
          '<td>' + esc(p.name) + '<br><small>' + esc(p.brand || '') + ' ' + esc(p.sku || '') + '</small></td>' +
          '<td>' + esc(p.category?.name || '-') + '</td><td>' + money(min) + '</td><td>' + p.variants.length + '</td><td class="small">' + esc(stock) + '</td>' +
          '<td>' + (p.archived ? 'Archived' : (p.active ? 'Active' : 'Hidden')) + '</td>' +
          '<td class="row"><button class="btn ghost small" data-edit="' + p.id + '">Edit</button>' +
          '<button class="btn ghost small" data-dup="' + p.id + '">Duplicate</button>' +
          (p.archived ? '<button class="btn ghost small" data-restore="' + p.id + '">Restore</button>' : '<button class="btn ghost small" data-archive="' + p.id + '">Archive</button>') + '</td></tr>';
      });
      $('prod-table').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => productForm(Number(b.dataset.edit))));
      $('prod-table').querySelectorAll('[data-dup]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/products/' + b.dataset.dup + '/duplicate', { method: 'POST' }); S.toast('Duplicated', 'ok'); load(); }));
      $('prod-table').querySelectorAll('[data-archive]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/products/' + b.dataset.archive + '/archive', { method: 'POST' }); load(); }));
      $('prod-table').querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/products/' + b.dataset.restore + '/restore', { method: 'POST' }); load(); }));
    }
    $('add-product').addEventListener('click', () => productForm(null));
    $('show-archived').addEventListener('click', () => { showArchived = !showArchived; $('show-archived').textContent = showArchived ? 'Active' : 'Archived'; load(); });
    load();
  };

  async function productForm(id) {
    const p = id ? await call('/api/admin/products/' + id) : null;
    const cats = await call('/api/admin/categories');
    const catOpts = cats.map((c) => '<option value="' + c.id + '"' + (p && p.category_id === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('');
    const variants = p ? p.variants : [{ label: '', price: '', mrp: '', stock: null, sku: '', image: '', cod_allowed: null, low_stock_limit: 2, active: true }];
    const vRows = variants.map((v, i) => variantRow(v, i)).join('');
    modal('<h3>' + (id ? 'Edit product' : 'Add product') + '</h3>' +
      '<div class="form-grid">' +
      '<div class="field"><label>Name</label><input id="pf-name" value="' + esc(p?.name || '') + '"></div>' +
      '<div class="field"><label>Category</label><select id="pf-cat"><option value="">None</option>' + catOpts + '</select></div>' +
      '<div class="field"><label>Brand</label><input id="pf-brand" value="' + esc(p?.brand || '') + '"></div>' +
      '<div class="field"><label>Model</label><input id="pf-model" value="' + esc(p?.model || '') + '"></div>' +
      '<div class="field"><label>SKU</label><input id="pf-sku" value="' + esc(p?.sku || '') + '"></div>' +
      '<div class="field"><label>Delivery charge (Rs)</label><input id="pf-delivery" type="number" value="' + esc(p?.delivery_charge ?? 50) + '"></div>' +
      '<div class="field"><label>Main image URL or path</label><input id="pf-image" value="' + esc(p?.image || '') + '"></div>' +
      '<div class="field"><label>Gallery images (one URL per line)</label><textarea id="pf-images" rows="3">' + esc((p?.images || []).join('\\n')) + '</textarea></div>' +
      '<div class="field"><label>Video URL</label><input id="pf-video" value="' + esc(p?.video_url || '') + '"></div>' +
      '<div class="field"><label>Audio URL</label><input id="pf-audio" value="' + esc(p?.audio_url || '') + '"></div>' +
      '<div class="field"><label>Material</label><input id="pf-material" value="' + esc(p?.material || '') + '"></div>' +
      '<div class="field"><label>Colour</label><input id="pf-colour" value="' + esc(p?.colour || '') + '"></div>' +
      '<div class="field"><label>Weight</label><input id="pf-weight" value="' + esc(p?.weight || '') + '"></div>' +
      '<div class="field"><label>Capacity</label><input id="pf-capacity" value="' + esc(p?.capacity || '') + '"></div>' +
      '<div class="field span2"><label>Description</label><textarea id="pf-desc" rows="3">' + esc(p?.description || '') + '</textarea></div>' +
      '<div class="field span2"><label>Specifications</label><textarea id="pf-specs" rows="3">' + esc(p?.specifications || '') + '</textarea></div>' +
      '<div class="field"><label><input type="checkbox" id="pf-active" ' + (p?.active !== false ? 'checked' : '') + '> Active</label></div>' +
      '<div class="field"><label><input type="checkbox" id="pf-cod" ' + (p?.cod_allowed !== false ? 'checked' : '') + '> COD allowed</label></div>' +
      '<div class="field"><label><input type="checkbox" id="pf-featured" ' + (p?.featured ? 'checked' : '') + '> Featured</label></div>' +
      '<div class="field"><label><input type="checkbox" id="pf-new" ' + (p?.new_arrival ? 'checked' : '') + '> New arrival</label></div>' +
      '<div class="field"><label><input type="checkbox" id="pf-best" ' + (p?.best_seller ? 'checked' : '') + '> Best seller</label></div>' +
      '</div>' +
      '<h3 class="mt">Variants / sizes</h3><div id="variant-rows">' + vRows + '</div>' +
      '<button class="btn ghost small mt" id="add-variant" type="button">Add variant</button>' +
      '<div class="row mt"><button class="btn" id="pf-save" type="button">Save product</button><button class="btn ghost" onclick="ADM.closeModal()">Cancel</button></div>');
    $('add-variant').addEventListener('click', () => {
      const wrap = document.createElement('div');
      wrap.innerHTML = variantRow({ label: '', price: '', mrp: '', stock: null, sku: '', image: '', cod_allowed: null, low_stock_limit: 2, active: true }, document.querySelectorAll('.variant-row').length);
      $('variant-rows').appendChild(wrap.firstElementChild);
    });
    $('pf-save').addEventListener('click', async () => {
      const images = $('pf-images').value.split('\\n').map((s) => s.trim()).filter(Boolean);
      const variants = [];
      document.querySelectorAll('.variant-row').forEach((row) => {
        variants.push({
          id: row.dataset.id || undefined,
          label: row.querySelector('.v-label').value.trim(),
          price: Number(row.querySelector('.v-price').value),
          mrp: Number(row.querySelector('.v-mrp').value),
          stock: row.querySelector('.v-stock').value === '' ? null : Number(row.querySelector('.v-stock').value),
          sku: row.querySelector('.v-sku').value.trim(),
          image: row.querySelector('.v-image').value.trim(),
          cod_allowed: row.querySelector('.v-cod').checked ? 1 : 0,
          low_stock_limit: Number(row.querySelector('.v-limit').value) || 2,
          active: row.querySelector('.v-active').checked,
        });
      });
      const body = {
        name: $('pf-name').value.trim(),
        category_id: $('pf-cat').value ? Number($('pf-cat').value) : null,
        brand: $('pf-brand').value.trim(),
        model: $('pf-model').value.trim(),
        sku: $('pf-sku').value.trim(),
        delivery_charge: Number($('pf-delivery').value),
        image: $('pf-image').value.trim(),
        images,
        video_url: $('pf-video').value.trim(),
        audio_url: $('pf-audio').value.trim(),
        material: $('pf-material').value.trim(),
        colour: $('pf-colour').value.trim(),
        weight: $('pf-weight').value.trim(),
        capacity: $('pf-capacity').value.trim(),
        description: $('pf-desc').value.trim(),
        specifications: $('pf-specs').value.trim(),
        active: $('pf-active').checked,
        cod_allowed: $('pf-cod').checked,
        featured: $('pf-featured').checked,
        new_arrival: $('pf-new').checked,
        best_seller: $('pf-best').checked,
        variants,
      };
      try {
        if (id) await call('/api/admin/products/' + id, { method: 'PATCH', body });
        else await call('/api/admin/products', { method: 'POST', body });
        S.toast('Product saved', 'ok'); S.closeModal(); S.loadSection('products');
      } catch (e) {}
    });
  }

  function variantRow(v, i) {
    return '<div class="variant-row" data-id="' + (v.id || '') + '">' +
      '<div class="form-grid">' +
      '<div class="field"><label>Size / variant</label><input class="v-label" value="' + esc(v.label || '') + '"></div>' +
      '<div class="field"><label>Price (Rs)</label><input class="v-price" type="number" value="' + esc(v.price ?? '') + '"></div>' +
      '<div class="field"><label>MRP (Rs)</label><input class="v-mrp" type="number" value="' + esc(v.mrp ?? '') + '"></div>' +
      '<div class="field"><label>Stock (blank = not tracked)</label><input class="v-stock" type="number" value="' + (v.stock === null || v.stock === undefined ? '' : esc(v.stock)) + '"></div>' +
      '<div class="field"><label>SKU</label><input class="v-sku" value="' + esc(v.sku || '') + '"></div>' +
      '<div class="field"><label>Image URL</label><input class="v-image" value="' + esc(v.image || '') + '"></div>' +
      '<div class="field"><label>Low stock limit</label><input class="v-limit" type="number" value="' + esc(v.low_stock_limit ?? 2) + '"></div>' +
      '<div class="field"><label><input type="checkbox" class="v-cod" ' + (v.cod_allowed ? 'checked' : '') + '> COD allowed</label></div>' +
      '<div class="field"><label><input type="checkbox" class="v-active" ' + (v.active !== false ? 'checked' : '') + '> Active</label></div>' +
      '<div class="field"><button class="btn ghost small" type="button" onclick="this.closest(\'.variant-row\').remove()">Remove</button></div>' +
      '</div></div>';
  }

  // ---------- categories ----------
  S.sections.categories = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Categories</h3><button class="btn small" id="add-cat">Add category</button></div><div id="cat-table"></div>';
    async function load() {
      const rows = await call('/api/admin/categories');
      $('cat-table').innerHTML = table(['Name', 'Slug', 'Products', 'Actions'], rows, (c) => '<tr><td>' + esc(c.name) + '</td><td>' + esc(c.slug) + '</td><td>' + (c.product_count || 0) + '</td><td class="row"><button class="btn ghost small" data-edit="' + c.id + '">Edit</button><button class="btn ghost small" data-del="' + c.id + '">Delete</button></td></tr>');
      $('cat-table').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => editCat(Number(b.dataset.edit))));
      $('cat-table').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Delete this category?')) return; try { await call('/api/admin/categories/' + b.dataset.del, { method: 'DELETE' }); S.toast('Deleted', 'ok'); load(); } catch (e) {} }));
    }
    async function editCat(id) {
      const c = id ? await call('/api/admin/categories/' + id).catch(() => null) : null;
      const name = prompt('Category name:', c ? c.name : '');
      if (!name) return;
      if (id) await call('/api/admin/categories/' + id, { method: 'PATCH', body: { name } });
      else await call('/api/admin/categories', { method: 'POST', body: { name } });
      load();
    }
    $('add-cat').addEventListener('click', () => editCat(null));
    load();
  };

  // ---------- inventory ----------
  S.sections.inventory = async function (body) {
    body.innerHTML = '<h3>Inventory</h3><div id="inv-table"></div><h3 class="mt">Recent adjustments</h3><div id="adj-table"></div>';
    async function load() {
      const d = await call('/api/admin/inventory');
      $('inv-table').innerHTML = table(['Product', 'Variant', 'Stock', 'Limit', 'SKU', 'Actions'], d.items, (r) => '<tr><td>' + esc(r.product_name) + '</td><td>' + esc(r.label) + '</td><td>' + (r.stock === null ? 'Not tracked' : esc(r.stock)) + '</td><td>' + esc(r.low_stock_limit) + '</td><td class="small">' + esc(r.sku || '-') + '</td><td><button class="btn ghost small" data-adj="' + r.variant_id + '">Adjust</button></td></tr>');
      $('inv-table').querySelectorAll('[data-adj]').forEach((b) => b.addEventListener('click', () => adjustStock(Number(b.dataset.adj))));
      const adj = await call('/api/admin/inventory/adjustments');
      $('adj-table').innerHTML = table(['Date', 'Product', 'Variant', 'Change', 'Type', 'Reason', 'By'], adj, (a) => '<tr><td class="small">' + esc(a.created_at) + '</td><td>' + esc(a.product_name) + '</td><td>' + esc(a.label) + '</td><td>' + (a.delta > 0 ? '+' : '') + esc(a.delta) + '</td><td>' + esc(a.type) + '</td><td class="small">' + esc(a.reason || '') + '</td><td class="small">' + esc(a.admin_email || '') + '</td></tr>');
    }
    function adjustStock(variantId) {
      modal('<h3>Adjust stock</h3>' +
        '<div class="field"><label>Mode</label><select id="am"><option value="add">Add to stock</option><option value="set">Set stock to</option></select></div>' +
        '<div class="field"><label>Amount</label><input id="av" type="number"></div>' +
        '<div class="field"><label>Type</label><select id="at"><option value="restock">Restock</option><option value="damage">Damage</option><option value="stocktake">Stocktake</option><option value="manual">Manual</option></select></div>' +
        '<div class="field"><label>Reason (required)</label><textarea id="ar" rows="2"></textarea></div>' +
        '<div class="row"><button class="btn" id="ag">Save</button><button class="btn ghost" onclick="ADM.closeModal()">Cancel</button></div>');
      $('ag').addEventListener('click', async () => {
        try {
          await call('/api/admin/inventory/adjust', { method: 'POST', body: { variant_id: variantId, mode: $('am').value, value: Number($('av').value), type: $('at').value, reason: $('ar').value } });
          S.toast('Stock updated', 'ok'); S.closeModal(); load();
        } catch (e) { S.toast((e && e.message) || 'Could not update stock.', 'error'); }
      });
    }
    load();
  };

  // ---------- coupons ----------
  S.sections.coupons = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Coupons & offers</h3><button class="btn small" id="add-coupon">Add coupon</button></div><div id="cp-table"></div>';
    async function load() {
      const rows = await call('/api/admin/coupons');
      $('cp-table').innerHTML = table(['Code', 'Type', 'Value', 'Min order', 'Max discount', 'Scope', 'Starts', 'Expires', 'Usage', 'Active', 'Actions'], rows, (c) => '<tr>' +
        '<td><strong>' + esc(c.code) + '</strong></td><td>' + esc(c.type) + '</td><td>' + esc(c.value) + (c.type === 'percent' ? '%' : '') + '</td><td>' + money(c.min_order) + '</td><td>' + (c.max_discount ? money(c.max_discount) : '-') + '</td><td>' + esc(c.scope) + (c.scope_id ? ' #' + c.scope_id : '') + '</td><td class="small">' + esc(c.starts_at || '-') + '</td><td class="small">' + esc(c.expires_at || '-') + '</td><td>' + esc(c.used_count) + (c.usage_limit ? '/' + c.usage_limit : '') + '</td><td>' + (c.active ? 'Yes' : 'No') + '</td>' +
        '<td><button class="btn ghost small" data-edit="' + c.id + '">Edit</button></td></tr>');
      $('cp-table').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => couponForm(Number(b.dataset.edit))));
    }
    async function couponForm(id) {
      const c = id ? await call('/api/admin/coupons/' + id).catch(() => null) : null;
      // simple prompt-based edit for compactness
      const code = prompt('Coupon code:', c ? c.code : '');
      if (!code) return;
      const type = prompt('Type (percent/flat):', c ? c.type : 'flat');
      const value = prompt('Value:', c ? c.value : '');
      const min = prompt('Minimum order (Rs):', c ? c.min_order : '0');
      const scope = prompt('Scope (all/category/product):', c ? c.scope : 'all');
      const scopeId = scope !== 'all' ? prompt('Scope id (category or product id):', c ? c.scope_id : '') : '';
      const starts = prompt('Starts at (YYYY-MM-DD, blank = now):', c ? (c.starts_at || '') : '');
      const expires = prompt('Expires at (YYYY-MM-DD, blank = never):', c ? (c.expires_at || '') : '');
      const limit = prompt('Usage limit (blank = unlimited):', c ? (c.usage_limit || '') : '');
      const active = confirm('Active? OK = yes');
      const body = { code, type, value: Number(value), min_order: Number(min) || 0, scope, scope_id: scopeId ? Number(scopeId) : null, starts_at: starts || null, expires_at: expires || null, usage_limit: limit ? Number(limit) : null, active };
      try {
        if (id) await call('/api/admin/coupons/' + id, { method: 'PATCH', body });
        else await call('/api/admin/coupons', { method: 'POST', body });
        S.toast('Coupon saved', 'ok'); load();
      } catch (e) {}
    }
    $('add-coupon').addEventListener('click', () => couponForm(null));
    load();
  };

  // ---------- customers ----------
  S.sections.customers = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Customers</h3><input id="cq" placeholder="Search name, email or phone"><button class="btn small" id="cq-go">Search</button></div><div id="cust-table"></div>';
    async function load() {
      const q = $('cq').value.trim();
      const res = await call('/api/admin/customers' + (q ? '?q=' + encodeURIComponent(q) : ''));
      const rows = Array.isArray(res) ? res : (res.items || []);
      $('cust-table').innerHTML = table(['Name', 'Email', 'Phone', 'Orders', 'Total spent', 'Joined', 'Actions'], rows, (c) => '<tr><td>' + esc(c.name || '-') + '</td><td class="small">' + esc(c.email || '-') + '</td><td>' + esc(c.phone || '-') + '</td><td>' + (c.order_count || 0) + '</td><td>' + money(c.total_spent) + '</td><td class="small">' + esc(c.created_at) + '</td><td><button class="btn ghost small" data-open="' + c.id + '">Open</button></td></tr>');
      $('cust-table').querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openCustomer(Number(b.dataset.open))));
    }
    async function openCustomer(id) {
      const d = await call('/api/admin/customers/' + id);
      const c = d.customer;
      modal('<h3>' + esc(c.name || 'Customer') + '</h3>' +
        '<p class="small">Phone +91 ' + esc(c.phone) + (c.email ? ' | Email ' + esc(c.email) : '') + ' | Joined ' + esc(c.created_at) + '</p>' +
        '<h4>Orders</h4>' + table(['Order', 'Date', 'Status', 'Total'], d.orders, (o) => '<tr><td>' + esc(o.order_no) + '</td><td class="small">' + esc(o.created_at) + '</td><td>' + esc(o.status) + '</td><td>' + money(o.total) + '</td></tr>') +
        '<h4 class="mt">Saved addresses</h4>' + table(['Label', 'Name', 'Phone', 'Address'], d.addresses, (a) => '<tr><td>' + esc(a.label) + '</td><td>' + esc(a.name) + '</td><td>' + esc(a.phone) + '</td><td class="small">' + esc(a.address_line) + ', ' + esc(a.city) + ' - ' + esc(a.pincode) + '</td></tr>') +
        '<h4 class="mt">Support history</h4>' + table(['Ref', 'Category', 'Status', 'Date'], d.support, (s) => '<tr><td>' + esc(s.ref_no) + '</td><td>' + esc(s.category) + '</td><td>' + esc(s.status) + '</td><td class="small">' + esc(s.created_at) + '</td></tr>') +
        '<h4 class="mt">Feedback</h4>' + table(['Date', 'Rating', 'Comment'], d.feedback, (f) => '<tr><td class="small">' + esc(f.created_at) + '</td><td>' + esc(f.rating) + '</td><td class="small">' + esc(f.comment || '') + '</td></tr>') +
        '<h4 class="mt">Reviews</h4>' + table(['Rating', 'Status', 'Text', 'Date'], d.reviews, (r) => '<tr><td>' + esc(r.rating) + '</td><td>' + esc(r.status) + '</td><td class="small">' + esc(r.text || '') + '</td><td class="small">' + esc(r.created_at) + '</td></tr>') +
        '<h4 class="mt">Internal notes</h4>' + table(['Date', 'By', 'Note'], d.notes, (n) => '<tr><td class="small">' + esc(n.created_at) + '</td><td class="small">' + esc(n.admin_email) + '</td><td>' + esc(n.note) + '</td></tr>') +
        '<div class="field mt"><label>Add internal note</label><textarea id="cust-note" rows="2"></textarea></div>' +
        '<button class="btn small" id="save-cust-note">Save note</button>');
      $('save-cust-note').addEventListener('click', async () => {
        const note = $('cust-note').value.trim();
        if (!note) return;
        await call('/api/admin/customers/' + id + '/notes', { method: 'POST', body: { note } });
        S.toast('Note saved', 'ok'); S.closeModal();
      });
    }
    $('cq-go').addEventListener('click', load);
    load();
  };
})();

(function () {
  const $ = window.$ || ((id) => document.getElementById(id));
  const J = window.JU;
  const S = window.ADM;
  const call = S.call;
  const modal = S.modal;
  const table = S.table;
  const esc = S.esc;
  const money = S.money;

  // ---------- reviews ----------
  S.sections.reviews = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Product reviews</h3><div class="row"><select id="rv-status"><option value="">All</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select><button class="btn small" id="rv-go">Filter</button></div></div><div id="rv-table"></div>';
    async function load() {
      const st = $('rv-status').value;
      const rows = await call('/api/admin/reviews' + (st ? '?status=' + st : ''));
      $('rv-table').innerHTML = table(['Product', 'Customer', 'Rating', 'Review', 'Photo', 'Verified', 'Status', 'Date', 'Actions'], rows, (r) => '<tr>' +
        '<td>' + esc(r.product_name) + '</td><td>' + esc(r.customer_name || 'Customer') + '</td><td>' + esc(r.rating) + '/5</td>' +
        '<td class="small">' + esc(r.text || '') + '</td><td>' + (r.photo_url ? '<a href="' + esc(r.photo_url) + '" target="_blank">photo</a>' : '-') + '</td>' +
        '<td>' + (r.verified_purchase ? 'Yes' : 'No') + '</td><td>' + esc(r.status) + '</td><td class="small">' + esc(r.created_at) + '</td>' +
        '<td class="row"><button class="btn ghost small" data-appr="' + r.id + '">Approve</button><button class="btn ghost small" data-rej="' + r.id + '">Reject</button><button class="btn ghost small" data-del="' + r.id + '">Delete</button></td></tr>');
      $('rv-table').querySelectorAll('[data-appr]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/reviews/' + b.dataset.appr, { method: 'PATCH', body: { status: 'approved' } }); S.toast('Approved', 'ok'); load(); }));
      $('rv-table').querySelectorAll('[data-rej]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/reviews/' + b.dataset.rej, { method: 'PATCH', body: { status: 'rejected' } }); S.toast('Rejected', 'ok'); load(); }));
      $('rv-table').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Delete this review?')) return; await call('/api/admin/reviews/' + b.dataset.del, { method: 'DELETE' }); load(); }));
    }
    $('rv-go').addEventListener('click', load);
    load();
  };

  // ---------- feedback ----------
  S.sections.feedback = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Shopping & payment feedback</h3><div class="row"><select id="fb-rating"><option value="">All ratings</option><option>excellent</option><option>good</option><option>average</option><option>confusing</option><option>poor</option><option>other</option></select><select id="fb-status"><option value="">All</option><option value="new">New</option><option value="reviewed">Reviewed</option></select><button class="btn small" id="fb-go">Filter</button></div></div><div id="fb-table"></div>';
    async function load() {
      const params = new URLSearchParams();
      if ($('fb-rating').value) params.set('rating', $('fb-rating').value);
      if ($('fb-status').value) params.set('status', $('fb-status').value);
      const rows = await call('/api/admin/feedback?' + params.toString());
      $('fb-table').innerHTML = table(['Date', 'Order', 'Customer', 'Rating', 'Comment', 'Status', 'Actions'], rows, (f) => '<tr><td class="small">' + esc(f.created_at) + '</td><td>' + esc(f.order_no || '-') + '</td><td>' + esc(f.customer_name || '-') + '</td><td>' + esc(f.rating) + '</td><td class="small">' + esc(f.comment || '') + '</td><td>' + esc(f.status) + '</td><td><button class="btn ghost small" data-mark="' + f.id + '">Mark reviewed</button></td></tr>');
      $('fb-table').querySelectorAll('[data-mark]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/feedback/' + b.dataset.mark, { method: 'PATCH', body: { status: 'reviewed' } }); load(); }));
    }
    $('fb-go').addEventListener('click', load);
    load();
  };

  // ---------- support ----------
  S.sections.support = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Customer support requests</h3><div class="row"><select id="sp-status"><option value="">All</option><option value="open">Open</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option></select><input id="sp-q" placeholder="Search"><button class="btn small" id="sp-go">Filter</button></div></div><div id="sp-table"></div>';
    async function load() {
      const params = new URLSearchParams();
      if ($('sp-status').value) params.set('status', $('sp-status').value);
      if ($('sp-q').value.trim()) params.set('q', $('sp-q').value.trim());
      const rows = await call('/api/admin/support?' + params.toString());
      $('sp-table').innerHTML = table(['Ref', 'Name', 'Phone', 'Email', 'Order', 'Category', 'Message', 'Status', 'Date', 'Actions'], rows, (r) => '<tr>' +
        '<td>' + esc(r.ref_no) + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.phone) + '</td><td class="small">' + esc(r.email || '-') + '</td><td>' + esc(r.order_no || '-') + '</td><td>' + esc(r.category) + '</td><td class="small">' + esc(r.message) + '</td><td>' + esc(r.status) + '</td><td class="small">' + esc(r.created_at) + '</td>' +
        '<td class="row"><button class="btn ghost small" data-st="in_progress" data-id="' + r.id + '">In progress</button><button class="btn ghost small" data-st="resolved" data-id="' + r.id + '">Resolve</button></td></tr>');
      $('sp-table').querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', async () => {
        await call('/api/admin/support/' + b.dataset.id, { method: 'PATCH', body: { status: b.dataset.st } });
        S.toast('Updated', 'ok'); load();
      }));
    }
    $('sp-go').addEventListener('click', load);
    load();
  };

  // ---------- activity ----------
  S.sections.activity = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Customer activity & product interest</h3><div class="row"><select id="ac-type"><option value="">All types</option><option value="product_view">Product viewed</option><option value="search">Searched</option><option value="add_to_cart">Added to cart</option><option value="remove_from_cart">Removed from cart</option><option value="buy_now">Buy now clicked</option><option value="checkout_start">Checkout started</option><option value="order_completed">Order completed</option></select><input id="ac-product" placeholder="Product id"><label><input type="checkbox" id="ac-group"> Group</label><button class="btn small" id="ac-go">Filter</button></div></div><div id="ac-table"></div>';
    async function load() {
      const params = new URLSearchParams();
      if ($('ac-type').value) params.set('type', $('ac-type').value);
      if ($('ac-product').value.trim()) params.set('product_id', $('ac-product').value.trim());
      if ($('ac-group').checked) params.set('group', '1');
      const d = await call('/api/admin/activity?' + params.toString());
      if (d.grouped) {
        $('ac-table').innerHTML = table(['Type', 'Product', 'Count', 'First', 'Last'], d.items, (r) => '<tr><td>' + esc(r.type) + '</td><td>' + esc(r.product_name || (r.product_id || '-')) + '</td><td>' + esc(r.count) + '</td><td class="small">' + esc(r.first_at) + '</td><td class="small">' + esc(r.last_at) + '</td></tr>');
      } else {
        $('ac-table').innerHTML = table(['Date', 'Type', 'Customer', 'Product', 'Query', 'Order'], d.items, (r) => '<tr><td class="small">' + esc(r.created_at) + '</td><td>' + esc(r.type) + '</td><td class="small">' + esc(r.customer_name || (r.customer_id ? '#' + r.customer_id : 'Anonymous')) + '</td><td>' + esc(r.product_name || (r.product_id || '-')) + '</td><td class="small">' + esc(r.query || '') + '</td><td>' + esc(r.order_id || '-') + '</td></tr>');
      }
    }
    $('ac-go').addEventListener('click', load);
    load();
  };

  // ---------- engagement ----------
  S.sections.engagement = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Product engagement analytics</h3><div class="row"><label>From</label><input id="eg-from" type="date"><label>To</label><input id="eg-to" type="date"><button class="btn small" id="eg-run">Run</button></div></div><div id="eg-out" class="mt"></div>';
    async function run() {
      const params = new URLSearchParams();
      if ($('eg-from').value) params.set('from', $('eg-from').value);
      if ($('eg-to').value) params.set('to', $('eg-to').value);
      const d = await call('/api/admin/engagement?' + params.toString());
      const m = d.metrics || [];
      const r = d.rankings || {};
      $('eg-out').innerHTML =
        '<h4>Most viewed</h4>' + table(['Product','Views','Unique sessions','Add to cart','Conversion %'], r.most_viewed || [], (x) => '<tr><td>'+esc(x.product_name)+'</td><td>'+x.views+'</td><td>'+x.unique_sessions+'</td><td>'+x.add_to_cart+'</td><td>'+x.conversion_pct+'</td></tr>') +
        '<h4 class="mt">Most added to cart</h4>' + table(['Product','Add to cart','Views'], r.most_added_to_cart || [], (x) => '<tr><td>'+esc(x.product_name)+'</td><td>'+x.add_to_cart+'</td><td>'+x.views+'</td></tr>') +
        '<h4 class="mt">Most reviewed</h4>' + table(['Product','Reviews','Avg rating'], r.most_reviewed || [], (x) => '<tr><td>'+esc(x.product_name)+'</td><td>'+x.reviews+'</td><td>'+x.avg_rating+'</td></tr>') +
        '<h4 class="mt">Highest rated</h4>' + table(['Product','Avg rating','Reviews'], r.highest_rated || [], (x) => '<tr><td>'+esc(x.product_name)+'</td><td>'+x.avg_rating+'</td><td>'+x.reviews+'</td></tr>') +
        '<h4 class="mt">High interest, low conversion</h4>' + table(['Product','Views','Conversion %'], r.high_interest_low_conversion || [], (x) => '<tr><td>'+esc(x.product_name)+'</td><td>'+x.views+'</td><td>'+x.conversion_pct+'</td></tr>') +
        '<p class="muted small mt">Wishlist and likes are not supported yet: shown as not available.</p>';
    }
    $('eg-run').addEventListener('click', run);
    run();
  };

  // ---------- traffic ----------
  S.sections.traffic = async function (body) {
    body.innerHTML = '<div class="row-between"><h3>Website traffic</h3><div class="row"><label>From</label><input id="tr-from" type="date"><label>To</label><input id="tr-to" type="date"><button class="btn small" id="tr-run">Run</button></div></div><div id="tr-out" class="mt"></div>';
    async function run() {
      const params = new URLSearchParams();
      if ($('tr-from').value) params.set('from', $('tr-from').value);
      if ($('tr-to').value) params.set('to', $('tr-to').value);
      const d = await call('/api/admin/traffic?' + params.toString());
      const t = d.totals || {};
      const td = d.today || {};
      $('tr-out').innerHTML =
        '<div class="stat-grid">' +
        '<div class="stat"><span class="small muted">Page views (selected range)</span><strong>' + (t.page_views || 0) + '</strong></div>' +
        '<div class="stat"><span class="small muted">Visitors (selected range)</span><strong>' + (t.visitors || 0) + '</strong></div>' +
        '<div class="stat"><span class="small muted">Page views today</span><strong>' + (td.page_views || 0) + '</strong></div>' +
        '<div class="stat"><span class="small muted">Visitors today</span><strong>' + (td.visitors || 0) + '</strong></div>' +
        '</div>' +
        '<h4 class="mt">Pages</h4>' + table(['Page', 'Views', 'Visitors'], d.pages || [], (x) => '<tr><td>' + esc(x.path) + '</td><td>' + x.views + '</td><td>' + x.visitors + '</td></tr>') +
        '<h4 class="mt">Where traffic comes from</h4>' + table(['Source', 'Views', 'Visitors'], d.sources || [], (x) => '<tr><td>' + esc(x.source) + '</td><td>' + x.views + '</td><td>' + x.visitors + '</td></tr>');
    }
    $('tr-run').addEventListener('click', run);
    run();
  };

  // ---------- websiteConfig ----------
  S.sections.websiteConfig = async function (body) {
    const d = await call('/api/admin/website-config');
    const p = d.payments || {};
    body.innerHTML = '<h3>Website configuration</h3>' +
      '<div class="panel"><h4>Payments & UPI</h4>' +
      '<div class="field"><label>Merchant UPI ID</label><input id="wc-vpa" value="' + esc(p.upi_vpa || '') + '"></div>' +
      '<div class="field"><label>Merchant display name</label><input id="wc-name" value="' + esc(p.upi_payee_name || '') + '"></div>' +
      '<p class="small muted">Razorpay: ' + (p.razorpay_configured ? 'configured' : 'not configured') + ' | Email: ' + (p.email_configured ? 'configured' : 'not configured') + ' | WhatsApp: ' + (p.whatsapp_configured ? 'configured' : 'not configured') + ' | SMS: ' + (p.sms_configured ? 'configured' : 'not configured') + '</p>' +
      '<div class="row"><button class="btn small" id="wc-save">Save</button><button class="btn ghost small" id="wc-test">Send test email</button></div>' +
      '<div class="field"><label>Test email destination</label><input id="wc-test-to" placeholder="email@example.com"></div>' +
      '</div>' +
      '<div class="panel mt"><h4>Authentication</h4><p class="small">Google login: ' + (d.auth.google_configured ? 'configured' : 'not configured') + ' | OTP login: ' + (d.auth.otp_configured ? 'configured' : 'not configured') + '</p></div>' +
      '<div class="panel mt"><h4>Communication providers</h4>' +
      '<p class="small">Email: ' + (d.communication.email.configured ? 'configured' : 'not configured') + ' | SMS: ' + (d.communication.sms.configured ? 'configured (' + esc(d.communication.sms.provider) + ')' : 'not configured') + ' | WhatsApp: ' + (d.communication.whatsapp.configured ? 'configured' : 'not configured') + '</p></div>';
    $('wc-save').addEventListener('click', async () => {
      await call('/api/admin/website-config', { method: 'PUT', body: { upi_vpa: $('wc-vpa').value, upi_payee_name: $('wc-name').value } });
      S.toast('Saved', 'ok');
    });
    $('wc-test').addEventListener('click', async () => {
      try {
        const r = await call('/api/admin/website-config/test', { method: 'POST', body: { channel: 'email', to: $('wc-test-to').value } });
        S.toast('Test result: ' + r.status, r.status === 'sent' ? 'ok' : 'error');
      } catch (e) {}
    });
  };

  // ---------- security ----------
  S.sections.security = async function (body) {
    const d = await call('/api/admin/security/logs');
    body.innerHTML = '<h3>Security & access logs</h3>' +
      '<h4>Audit log</h4>' + table(['Time','Actor','Role','Action','Details'], d.audit || [], (r) => '<tr><td class="small">' + esc(r.created_at) + '</td><td>' + esc(r.admin_email || '-') + '</td><td>' + esc(r.admin_role || '-') + '</td><td>' + esc(r.action) + '</td><td class="small">' + esc(r.details || '') + '</td></tr>') +
      '<h4 class="mt">Login attempts</h4>' + table(['Time','Email','IP','Success'], d.logins || [], (r) => '<tr><td class="small">' + esc(r.created_at) + '</td><td>' + esc(r.email || '-') + '</td><td>' + esc(r.ip || '-') + '</td><td>' + (r.success ? 'Yes' : 'No') + '</td></tr>');
  };

  // ---------- reports ----------
  S.sections.reports = async function (body) {
    body.innerHTML = '<h3>Reports</h3>' +
      '<div class="row"><label>From</label><input id="rp-from" type="date"><label>To</label><input id="rp-to" type="date"><button class="btn small" id="rp-run">Run</button></div>' +
      '<div id="rp-out" class="mt"></div>' +
      '<div class="row mt"><a class="btn ghost small" id="rp-csv" href="#" target="_blank">Download CSV (sales)</a>' +
      '<a class="btn ghost small" id="rp-csvp" href="#" target="_blank">Download CSV (products)</a>' +
      '<a class="btn ghost small" id="rp-csvi" href="#" target="_blank">Download CSV (inventory)</a>' +
      '<a class="btn ghost small" id="rp-pdf" href="#" target="_blank">Download PDF</a></div>';
    async function run() {
      const from = $('rp-from').value; const to = $('rp-to').value;
      const params = new URLSearchParams(); if (from) params.set('from', from); if (to) params.set('to', to);
      const d = await call('/api/admin/reports?' + params.toString());
      const s = d.summary;
      $('rp-out').innerHTML = '<div class="stat-grid">' +
        [['Orders (excl. cancelled)', s.orders], ['Gross sales', money(s.gross)], ['Discounts', money(s.discounts)], ['Collected', money(s.collected)], ['Refunded', money(s.refunded)], ['Net', money(s.net)]].map(([l, v]) => '<div class="stat-card"><div class="stat-value">' + esc(v) + '</div><div class="stat-label">' + esc(l) + '</div></div>').join('') + '</div>' +
        '<h4 class="mt">Daily sales</h4>' + table(['Day', 'Orders', 'Total'], d.daily || [], (r) => '<tr><td>' + esc(r.day) + '</td><td>' + r.orders + '</td><td>' + money(r.total) + '</td></tr>') +
        '<h4 class="mt">By payment method</h4>' + table(['Method', 'Status', 'Count', 'Amount'], d.byPayment || [], (r) => '<tr><td>' + esc(r.payment_method) + '</td><td>' + esc(r.payment_status) + '</td><td>' + r.c + '</td><td>' + money(r.amount) + '</td></tr>') +
        '<h4 class="mt">Product sales</h4>' + table(['Product', 'Variant', 'Qty', 'Amount'], (d.byProduct || []).slice(0, 40), (r) => '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.variant_label) + '</td><td>' + esc(r.qty) + '</td><td>' + money(r.amount) + '</td></tr>') +
        '<h4 class="mt">Low stock</h4>' + table(['Product', 'Variant', 'Stock', 'Limit'], d.lowStock || [], (r) => '<tr><td>' + esc(r.name) + '</td><td>' + esc(r.label) + '</td><td>' + esc(r.stock) + '</td><td>' + esc(r.low_stock_limit) + '</td></tr>');
      const qs = params.toString();
      $('rp-csv').href = '/api/admin/reports.csv?' + qs;
      $('rp-csvp').href = '/api/admin/reports.csv?type=products&' + qs;
      $('rp-csvi').href = '/api/admin/reports.csv?type=inventory&' + qs;
      $('rp-pdf').href = '/api/admin/reports.pdf?' + qs;
    }
    $('rp-run').addEventListener('click', run);
    run();
  };
})();

(function () {
  const $ = window.$ || ((id) => document.getElementById(id));
  const J = window.JU;
  const S = window.ADM;
  const call = S.call;
  const modal = S.modal;
  const table = S.table;
  const esc = S.esc;

  // ---------- templates ----------
  S.sections.templates = async function (body) {
    const rows = await call('/api/admin/templates');
    body.innerHTML = '<h3>Message templates</h3>' + table(['Key', 'Name', 'Enabled', 'Actions'], rows, (t) => '<tr><td>' + esc(t.key) + '</td><td>' + esc(t.name) + '</td><td>' + (t.enabled ? 'Yes' : 'No') + '</td><td><button class="btn ghost small" data-edit="' + esc(t.key) + '">Edit</button></td></tr>');
    body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', async () => {
      const t = rows.find((x) => x.key === b.dataset.edit);
      modal('<h3>Edit template: ' + esc(t.key) + '</h3>' +
        '<div class="field"><label>Subject</label><input id="tpl-subject" value="' + esc(t.subject) + '"></div>' +
        '<div class="field"><label>Body (use {{order_no}}, {{customer_name}}, {{total}}, {{tracking_link}}, {{courier_name}}, {{awb}}, {{reason}}, {{ref_no}}, {{request_status}}, {{note}}, {{refund_status}}, {{refund_ref}}, {{shop_phone}})</label><textarea id="tpl-body" rows="6">' + esc(t.body) + '</textarea></div>' +
        '<div class="field"><label><input type="checkbox" id="tpl-enabled" ' + (t.enabled ? 'checked' : '') + '> Enabled</label></div>' +
        '<div class="row"><button class="btn small" id="tpl-save">Save</button><button class="btn ghost small" id="tpl-preview">Preview</button><button class="btn ghost" onclick="ADM.closeModal()">Cancel</button></div>' +
        '<div id="tpl-preview-out" class="mt small"></div>');
      $('tpl-save').addEventListener('click', async () => {
        try { await call('/api/admin/templates/' + encodeURIComponent(t.key), { method: 'PUT', body: { subject: $('tpl-subject').value, body: $('tpl-body').value, enabled: $('tpl-enabled').checked } }); S.toast('Saved', 'ok'); S.closeModal(); S.loadSection('templates'); } catch (e) {}
      });
      $('tpl-preview').addEventListener('click', async () => {
        try {
          const r = await call('/api/admin/templates/' + encodeURIComponent(t.key) + '/preview', { method: 'POST', body: { vars: { order_no: 'JU-2026-000001', customer_name: 'Customer', total: 750, tracking_link: 'https://example.com/order.html?order=JU-2026-000001', courier_name: 'Delhivery', awb: 'ABC123', reason: 'Test', ref_no: 'REQ-2026-0001', request_status: 'approved', note: 'Approved.', refund_status: 'processing', refund_ref: 'rfnd_1', shop_email: 'jaiswalutensils@gmail.com' } } });
          $('tpl-preview-out').innerHTML = '<strong>Subject:</strong> ' + esc(r.subject) + '<br><strong>Body:</strong> ' + esc(r.body);
        } catch (e) {}
      });
    }));
  };

  // ---------- settings ----------
  S.sections.settings = async function (body) {
    const d = await call('/api/admin/settings');
    const s = d.settings;
    const fields = [
      ['store_name', 'Business name'], ['store_phone', 'Phone'], ['store_whatsapp', 'WhatsApp number'], ['store_email', 'Email'],
      ['store_address', 'Address'], ['business_hours', 'Business hours'], ['announcement', 'Announcement bar'],
      ['delivery_fee', 'Delivery fee (Rs)'], ['free_delivery_threshold', 'Free delivery above (Rs, blank = none)'],
      ['cod_limit', 'COD limit (Rs)'], ['cancellation_window', 'Cancellation policy'], ['return_policy', 'Return policy'],
      ['refund_policy', 'Refund policy'], ['privacy_policy', 'Privacy policy'], ['terms', 'Terms & conditions'],
      ['shipping_policy', 'Shipping policy'],
    ];
    body.innerHTML = '<div class="row-between"><h3>Master settings</h3>' + (S.admin.role === 'owner' ? '<button class="btn small" id="set-save">Save settings</button>' : '<span class="muted small">Only the owner can change settings.</span>') + '</div>' +
      '<div class="form-grid mt">' + fields.map(([k, label]) => {
        const val = s[k] ?? '';
        const isLong = ['cancellation_window', 'return_policy', 'refund_policy', 'privacy_policy', 'terms', 'shipping_policy', 'announcement', 'store_address'].includes(k);
        return '<div class="field' + (isLong ? ' span2' : '') + '"><label>' + esc(label) + '</label>' +
          (isLong ? '<textarea id="set-' + k + '" rows="3">' + esc(val) + '</textarea>' : '<input id="set-' + k + '" value="' + esc(val) + '">') + '</div>';
      }).join('') + '</div>' +
      '<h4 class="mt">History (last 20)</h4>' + table(['Date', 'By', 'Rollback'], d.history || [], (h) => '<tr><td class="small">' + esc(h.created_at) + '</td><td class="small">' + esc(h.admin_email || '') + '</td><td><button class="btn ghost small" data-rb="' + h.id + '">Rollback</button></td></tr>');
    if (S.admin.role === 'owner') {
      $('set-save').addEventListener('click', async () => {
        const values = {};
        fields.forEach(([k]) => { values[k] = document.getElementById('set-' + k).value; });
        try { await call('/api/admin/settings', { method: 'PUT', body: { values } }); S.toast('Settings saved', 'ok'); } catch (e) {}
      });
    } else {
      fields.forEach(([k]) => { const el = document.getElementById('set-' + k); if (el) el.disabled = true; });
    }
    body.querySelectorAll('[data-rb]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Roll back to this saved version?')) return;
      try { await call('/api/admin/settings/rollback', { method: 'POST', body: { history_id: Number(b.dataset.rb) } }); S.toast('Rolled back', 'ok'); S.loadSection('settings'); } catch (e) {}
    }));
  };

  // ---------- staff ----------
  S.sections.staff = async function (body) {
    if (S.admin.role !== 'owner') { body.innerHTML = '<div class="notice">Only the owner can manage staff.</div>'; return; }
    body.innerHTML = '<div class="row-between"><h3>Staff & security</h3><button class="btn small" id="add-staff">Add staff</button></div><div id="st-table"></div><h4 class="mt">Active sessions</h4><div id="sess-table"></div><h4 class="mt">Backup</h4><button class="btn ghost small" id="backup-btn">Download database backup</button>';
    async function load() {
      const rows = await call('/api/admin/staff');
      $('st-table').innerHTML = table(['Email', 'Name', 'Role', 'Active', 'Last login', 'Actions'], rows, (u) => '<tr><td>' + esc(u.email) + '</td><td>' + esc(u.name || '') + '</td><td>' + esc(u.role) + '</td><td>' + (u.active ? 'Yes' : 'No') + '</td><td class="small">' + esc(u.last_login_at || '-') + '</td><td class="row"><button class="btn ghost small" data-edit="' + u.id + '">Edit</button>' + (u.role !== 'owner' ? '<button class="btn ghost small" data-del="' + u.id + '">Remove</button>' : '') + '</td></tr>');
      $('st-table').querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => editStaff(Number(b.dataset.edit))));
      $('st-table').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Remove this staff account?')) return; await call('/api/admin/staff/' + b.dataset.del, { method: 'DELETE' }); load(); }));
      const sess = await call('/api/admin/sessions');
      $('sess-table').innerHTML = table(['Email', 'Role', 'Created', 'Expires', 'Actions'], sess, (s) => '<tr><td>' + esc(s.email || 'Customer') + '</td><td>' + esc(s.admin_role || '-') + '</td><td class="small">' + esc(s.created_at) + '</td><td class="small">' + esc(s.expires_at) + '</td><td><button class="btn ghost small" data-ends="' + esc(s.id) + '">End</button></td></tr>');
      $('sess-table').querySelectorAll('[data-ends]').forEach((b) => b.addEventListener('click', async () => { await call('/api/admin/sessions/' + encodeURIComponent(b.dataset.ends), { method: 'DELETE' }); load(); }));
    }
    async function editStaff(id) {
      const u = (await call('/api/admin/staff')).find((x) => x.id === id);
      const role = prompt('Role (manager/staff):', u.role);
      if (!role) return;
      const active = confirm('Active? OK = yes');
      const password = prompt('New password (leave blank to keep):', '');
      const body = { role, active };
      if (password) body.password = password;
      await call('/api/admin/staff/' + id, { method: 'PATCH', body });
      S.toast('Updated', 'ok'); load();
    }
    $('add-staff').addEventListener('click', async () => {
      const email = prompt('Staff email:');
      if (!email) return;
      const name = prompt('Name:', '');
      const password = prompt('Password (at least 10 chars):', '');
      const role = prompt('Role (manager/staff):', 'staff');
      try { await call('/api/admin/staff', { method: 'POST', body: { email, name, password, role } }); S.toast('Staff created', 'ok'); load(); } catch (e) {}
    });
    $('backup-btn').addEventListener('click', () => { window.location.href = '/api/admin/backup'; });
    load();
  };

  // ---------- audit ----------
  S.sections.audit = async function (body) {
    const rows = await call('/api/admin/audit?limit=200');
    body.innerHTML = '<h3>Audit log</h3>' + table(['Date', 'Admin', 'Role', 'Action', 'Details'], rows, (r) => '<tr><td class="small">' + esc(r.created_at) + '</td><td class="small">' + esc(r.admin_email || '') + '</td><td class="small">' + esc(r.admin_role || '') + '</td><td>' + esc(r.action) + '</td><td class="small">' + esc(r.details || '') + '</td></tr>');
  };

  // ---------- upload helper ----------
  window.ADM.uploadFile = async function (file) {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/admin/upload', { method: 'POST', credentials: 'same-origin', body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data.url;
  };
})();


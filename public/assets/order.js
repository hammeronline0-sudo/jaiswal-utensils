(function () {
  var $ = function (id) { return document.getElementById(id); };
  var orderNo = (JU.qs("order") || "").trim().toUpperCase();
  var phone = (JU.qs("phone") || "").replace(/\D/g, "").slice(-10);
  var current = null;
  var feedbackShown = false;

  var STATUS_ORDER = ["payment_pending", "placed", "confirmed", "processing", "packing", "packed", "ready_for_dispatch", "shipped", "out_for_delivery", "delivered"];
  var LABELS = { payment_pending: "Waiting for payment", placed: "Order placed", confirmed: "Confirmed by shop", processing: "Processing", packing: "Packing", packed: "Packed", ready_for_dispatch: "Ready for dispatch", shipped: "Shipped", out_for_delivery: "Out for delivery", delivered: "Delivered", cancelled: "Cancelled", delivery_failed: "Delivery failed", customer_unavailable: "Customer unavailable", delivery_rescheduled: "Delivery rescheduled", shipment_delayed: "Shipment delayed", returned_to_sender: "Returned to sender" };

  function statusIndex(s) { return STATUS_ORDER.indexOf(s); }

  function timeline(o) {
    var events = o.events || [];
    var reached = {};
    events.forEach(function (e) { reached[e.status] = e; });
    var cancelled = o.status === "cancelled";
    var curIdx = statusIndex(o.status);
    var html = '<ul class="timeline">';
    STATUS_ORDER.forEach(function (s) {
      if (s === "payment_pending" && o.status !== "payment_pending") return;
      var ev = reached[s];
      var done = false;
      if (o.status === "delivered") done = statusIndex(s) <= statusIndex("delivered");
      else if (curIdx >= 0) done = statusIndex(s) <= curIdx && statusIndex(s) >= 0;
      var isCurrent = s === o.status;
      html += '<li class="' + (isCurrent ? "current" : (done ? "done" : "")) + '">' +
        '<div class="tlabel">' + (LABELS[s] || s) + '</div>' +
        (ev ? '<div class="tdate">' + JU.escapeHtml(ev.created_at) + ' UTC' + (ev.note ? ' - ' + JU.escapeHtml(ev.note) : '') + '</div>' : '') +
        '</li>';
    });
    if (cancelled) html += '<li class="current"><div class="tlabel">Cancelled</div></li>';
    if (o.status === "delivery_failed" || o.status === "customer_unavailable" || o.status === "delivery_rescheduled" || o.status === "shipment_delayed" || o.status === "returned_to_sender") {
      html += '<li class="current"><div class="tlabel">' + (LABELS[o.status] || o.status) + '</div></li>';
    }
    html += "</ul>";
    if (events.length) {
      html += '<div class="mt"><table class="data"><thead><tr><th>Update</th><th>Note</th><th>Time</th></tr></thead><tbody>' +
        events.map(function (e) { return "<tr><td>" + JU.escapeHtml(e.status) + "</td><td>" + JU.escapeHtml(e.note || "") + "</td><td>" + JU.escapeHtml(e.created_at) + " UTC</td></tr>"; }).join("") +
        "</tbody></table></div>";
    }
    return html;
  }

  function courierHtml(o) {
    if (!o.courier_name && !o.awb_number && !o.tracking_link) return "";
    var html = '<div class="panel"><h3 class="form-title">Courier and tracking</h3><dl class="kv">';
    if (o.courier_name) html += "<dt>Courier</dt><dd>" + JU.escapeHtml(o.courier_name) + "</dd>";
    if (o.awb) html += "<dt>AWB / tracking number</dt><dd>" + JU.escapeHtml(o.awb) + "</dd>";
    if (o.dispatch_date) html += "<dt>Dispatch date</dt><dd>" + JU.escapeHtml(o.dispatch_date) + "</dd>";
    if (o.est_delivery) html += "<dt>Expected delivery</dt><dd>" + JU.escapeHtml(o.est_delivery) + "</dd>";
    if (o.ship_note) html += "<dt>Shipping note</dt><dd>" + JU.escapeHtml(o.ship_note) + "</dd>";
    if (o.tracking_url) html += "<dt>Track online</dt><dd><a class=\"link\" href=\"" + JU.escapeHtml(o.tracking_url) + "\" target=\"_blank\" rel=\"noopener\">Open tracking page</a></dd>";
    html += "</dl></div>";
    return html;
  }

  function requestsHtml(o) {
    var reqs = o.requests || [];
    if (!reqs.length) return "";
    return '<div class="panel"><h3 class="form-title">Your requests</h3><table class="data"><thead><tr><th>Ref</th><th>Type</th><th>Status</th><th>Note</th><th>Date</th></tr></thead><tbody>' +
      reqs.map(function (r) { return "<tr><td>" + JU.escapeHtml(r.ref_no) + "</td><td>" + JU.escapeHtml(r.type) + "</td><td>" + JU.escapeHtml(r.status) + "</td><td>" + JU.escapeHtml(r.owner_note || r.reason || "") + "</td><td>" + JU.escapeHtml(r.created_at) + "</td></tr>"; }).join("") +
      "</tbody></table></div>";
  }

  function actionButtons(o) {
    var html = "";
    var canCancel = ["placed", "confirmed", "processing", "packing"].indexOf(o.status) >= 0;
    if (canCancel) {
      html += '<button class="btn ghost small" id="req-cancel">Request cancellation</button>';
    }
    if (o.status === "delivered") {
      html += '<button class="btn ghost small" id="req-return">Request return / refund</button>';
    }
    if (o.status === "delivered" && !feedbackShown) {
      html += '<button class="btn small" id="feedback-btn">Share your feedback</button>';
    }
    return html ? '<div class="btn-row mt">' + html + '</div>' : "";
  }

  function renderOrder(o) {
    current = o;
    var invoiceUrl = "/api/orders/" + encodeURIComponent(o.order_no) + "/invoice.pdf" + (phone ? "?phone=" + encodeURIComponent(phone) : "");
    var packingUrl = "/api/orders/" + encodeURIComponent(o.order_no) + "/packing-slip.pdf" + (phone ? "?phone=" + encodeURIComponent(phone) : "");
    var html =
      '<div class="panel">' +
      '<div class="admin-head"><div><h2 style="color:#0f766e">Order ' + JU.escapeHtml(o.order_no) + '</h2>' +
      '<p class="muted small">Placed on ' + JU.escapeHtml(o.created_at) + " UTC</p></div>" +
      '<span class="status-badge ' + JU.statusClass(o.status) + '">' + JU.statusLabel(o) + "</span></div>" +
      '<p class="notice ' + (o.payment_status === "paid" ? "" : o.payment_status === "failed" ? "error" : "warn") + '">Payment: <strong>' + JU.escapeHtml(o.payment_label) + "</strong></p>" +
      (o.tracking_note ? '<p class="notice">' + JU.escapeHtml(o.tracking_note) + "</p>" : "") +
      (o.customer_note ? '<p class="notice">Your note: ' + JU.escapeHtml(o.customer_note) + "</p>" : "") +
      '<div id="upi-pay"></div>' +
      '<h3 class="form-title mt">Items</h3>' +
      o.items.map(function (it) { return '<div class="order-line"><span>' + it.qty + " x " + JU.escapeHtml(it.name) + ' <span class="muted">(' + JU.escapeHtml(it.variant_label) + ")</span></span><span>" + JU.money(it.price * it.qty) + "</span></div>"; }).join("") +
      '<div class="summary mt">' +
      '<div class="summary-row"><span>Item total</span><span>' + JU.money(o.subtotal) + "</span></div>" +
      (o.discount > 0 ? '<div class="summary-row" style="color:#0f766e"><span>Coupon discount' + (o.coupon_code ? " (" + JU.escapeHtml(o.coupon_code) + ")" : "") + "</span><span>- " + JU.money(o.discount) + "</span></div>" : "") +
      '<div class="summary-row"><span>Home delivery</span><span>' + JU.money(o.delivery) + "</span></div>" +
      '<div class="summary-row total"><span>Total</span><span>' + JU.money(o.total) + "</span></div>" +
      "</div>" +
      '<div class="btn-row"><a class="btn secondary" href="' + invoiceUrl + '" target="_blank" rel="noopener">Download invoice (PDF)</a>' +
      (phone ? '<a class="btn ghost" href="' + packingUrl + '" target="_blank" rel="noopener">Packing slip</a>' : '') +
      '<a class="btn ghost" href="tel:+919621574734">Call for help</a></div>' +
      actionButtons(o) +
      "</div>" +
      '<div class="panel"><h3 class="form-title">Order progress</h3>' + timeline(o) + "</div>" +
      courierHtml(o) +
      requestsHtml(o) +
      '<div class="panel"><h3 class="form-title">Delivery address</h3><dl class="kv">' +
      "<dt>Name</dt><dd>" + JU.escapeHtml(o.contact_name) + "</dd>" +
      "<dt>Phone</dt><dd>+91 " + JU.escapeHtml(o.phone) + (o.alt_phone ? " / +91 " + JU.escapeHtml(o.alt_phone) : "") + "</dd>" +
      "<dt>Address</dt><dd>" + JU.escapeHtml(o.address_line) + (o.landmark ? " (Landmark: " + JU.escapeHtml(o.landmark) + ")" : "") + "</dd>" +
      "<dt>City</dt><dd>" + JU.escapeHtml(o.city) + "</dd>" +
      "<dt>Pincode</dt><dd>" + JU.escapeHtml(o.pincode) + "</dd>" +
      (o.email ? "<dt>Email</dt><dd>" + JU.escapeHtml(o.email) + "</dd>" : "") +
      "</dl></div>" +
      '<p class="center"><a class="link" href="/#shop">Continue shopping</a></p>';

    $("order-view").innerHTML = html;
    $("order-view").hidden = false;

    if (o.payment_method === "upi" && o.payment_status === "pending") renderUpi(o);

    // wire action buttons
    var cb = $("req-cancel");
    if (cb) cb.addEventListener("click", function () { openRequestModal("cancel", o); });
    var rb = $("req-return");
    if (rb) rb.addEventListener("click", function () { openRequestModal("return", o); });
    var fb = $("feedback-btn");
    if (fb) fb.addEventListener("click", function () { openFeedbackSheet(o); });

    if (o.status === "delivered" && !feedbackShown) {
      // show feedback popup after 1.5s once
      feedbackShown = true;
      setTimeout(function () { openFeedbackSheet(o, true); }, 1500);
    }
  }

  function openRequestModal(type, o) {
    if (type === "cancel") {
      var reason = prompt("Reason for cancellation:");
      if (!reason) return;
      JU.api("/api/orders/" + encodeURIComponent(o.order_no) + "/requests", {
        method: "POST",
        body: { phone: phone, type: type, reason: reason },
      }).then(function (r) { alert("Request submitted. Reference: " + r.ref_no); fetchOrder(phone); }).catch(function (e) { alert(e.message); });
      return;
    }
    // return
    var items = o.items || [];
    var itemLabel = items.map(function (it, i) { return (i + 1) + ". " + it.name + " (" + it.variant_label + ") x " + it.qty; }).join("\n");
    var idx = prompt("Choose item to return:\n" + itemLabel + "\nEnter number:", "1");
    if (!idx) return;
    var item = items[Number(idx) - 1];
    if (!item) { alert("Invalid item."); return; }
    var qty = prompt("Quantity to return (max " + item.qty + "):", "1");
    if (!qty) return;
    var reason = prompt("Reason for return:\n" + ['Wrong product received', 'Damaged product', 'Defective product', 'Incorrect size or variant', 'Other reason'].join(" / "), "Damaged product");
    if (!reason) return;
    var description = prompt("Please describe the issue:");
    if (!description) return;
    var refund = prompt("Refund preference (original payment / bank transfer / UPI / wallet):", "original payment") || "original payment";
    JU.api("/api/orders/" + encodeURIComponent(o.order_no) + "/requests", {
      method: "POST",
      body: { phone: phone, type: "return", reason: reason, description: description, product_id: item.product_id, variant_id: item.variant_id, qty: Number(qty), refund_preference: refund },
    }).then(function (r) { alert("Request submitted. Reference: " + r.ref_no); fetchOrder(phone); }).catch(function (e) { alert(e.message); });
  }

  function openFeedbackSheet(o, popup) {
    if (document.getElementById("feedback-sheet")) return;
    var backdrop = document.createElement("div");
    backdrop.className = "sheet-backdrop open";
    backdrop.id = "feedback-backdrop";
    var sheet = document.createElement("div");
    sheet.className = "bottom-sheet open";
    sheet.id = "feedback-sheet";
    sheet.innerHTML =
      '<h3>How was your shopping experience?</h3>' +
      '<p class="muted small">Order ' + JU.escapeHtml(o.order_no) + '</p>' +
      '<div class="field"><label>Rating</label><select id="fb-rating"><option value="excellent">Excellent</option><option value="good">Good</option><option value="average">Average</option><option value="confusing">Confusing</option><option value="poor">Poor</option></select></div>' +
      '<div class="field"><label>Comment (optional)</label><textarea id="fb-comment" rows="3" placeholder="Tell us what you liked or what to improve"></textarea></div>' +
      '<div class="btn-row"><button class="btn small" id="fb-submit">Submit feedback</button><button class="btn ghost small" id="fb-skip">Skip</button></div>';
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);
    function close() { backdrop.remove(); sheet.remove(); }
    $("fb-skip").addEventListener("click", close);
    backdrop.addEventListener("click", close);
    $("fb-submit").addEventListener("click", async function () {
      try {
        await JU.api("/api/feedback", { method: "POST", body: { order_no: o.order_no, phone: phone, rating: $("fb-rating").value, comment: $("fb-comment").value.trim() } });
        alert("Thank you for your feedback.");
        close();
      } catch (e) { alert(e.message); }
    });
  }

  async function renderUpi(o) {
    try {
      var body = {};
      if (phone) body.phone = phone;
      var res = await JU.api("/api/payments/upi-qr/" + encodeURIComponent(o.order_no), { method: "POST", body: body });
      $("upi-pay").innerHTML =
        '<div class="notice warn"><strong>Pay ' + JU.money(o.total) + ' to complete your order.</strong> Scan the QR or open your UPI app. The shop confirms the order after the payment is received.</div>' +
        '<div class="qr-box mb"><img src="' + res.qr_data_url + '" alt="UPI QR code"><br>' +
        '<a class="btn upi-btn" href="' + JU.escapeHtml(res.link) + '">Open UPI app</a></div>';
    } catch (e) { /* skip */ }
  }

  async function fetchOrder(phoneValue) {
    $("loading").hidden = false;
    try {
      var o = await JU.api("/api/orders/" + encodeURIComponent(orderNo) + (phoneValue ? "?phone=" + encodeURIComponent(phoneValue) : ""));
      $("loading").hidden = true;
      $("phone-gate").hidden = true;
      renderOrder(o);
      if (JU.qs("new") === "1") {
        $("new-banner").hidden = false;
        $("new-text").innerHTML =
          "Order <strong>" + JU.escapeHtml(o.order_no) + "</strong> for " + JU.money(o.total) + " (" + JU.escapeHtml(o.payment_label) + "). " +
          (o.payment_status === "paid" ? "Your payment is received." : o.payment_method === "cod" ? "Keep the cash ready at delivery." : "Follow the payment step below.");
      }
    } catch (e) {
      $("loading").hidden = true;
      if (e.status === 403) {
        $("phone-gate").hidden = false;
        $("gate-phone").value = phoneValue || "";
        return;
      }
      $("order-view").hidden = false;
      $("order-view").innerHTML = '<div class="notice error">' + JU.escapeHtml(e.message) + '</div><p class="center"><a class="link" href="order.html">Try another order number</a></p>';
    }
  }

  $("gate-btn").addEventListener("click", function () {
    var p = $("gate-phone").value.replace(/\D/g, "").slice(-10);
    if (!JU.validPhone(p)) { $("f-gate-phone").classList.add("invalid"); return; }
    $("f-gate-phone").classList.remove("invalid");
    phone = p;
    fetchOrder(p);
  });

  $("lookup-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var no = $("lookup-order").value.trim().toUpperCase();
    var p = $("lookup-phone").value.replace(/\D/g, "").slice(-10);
    if (!no) { JU.showMsg($("lookup-msg"), "Please enter the order number.", false); return; }
    if (!JU.validPhone(p)) { JU.showMsg($("lookup-msg"), "Please enter the 10 digit phone number used for the order.", false); return; }
    JU.clearMsg($("lookup-msg"));
    orderNo = no;
    phone = p;
    history.replaceState(null, "", "order.html?order=" + encodeURIComponent(no) + "&phone=" + encodeURIComponent(p));
    $("lookup-form").hidden = true;
    $("page-title").textContent = "Order status";
    fetchOrder(p);
  });

  $("lookup-phone").addEventListener("input", function () { this.value = this.value.replace(/[^0-9]/g, ""); });
  $("gate-phone").addEventListener("input", function () { this.value = this.value.replace(/[^0-9]/g, ""); });

  JU.refreshHeader();
  if (!orderNo) {
    $("lookup-form").hidden = false;
  } else {
    $("page-title").textContent = "Order " + orderNo;
    fetchOrder(phone);
  }
})();

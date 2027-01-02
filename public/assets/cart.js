(function () {
  var $ = function (id) { return document.getElementById(id); };
  var cart = null;

  function render() {
    $("loading").hidden = true;
    $("empty-cart").hidden = cart.items.length > 0;
    $("cart-area").hidden = cart.items.length === 0;
    var badge = $("cart-count");
    if (badge) badge.textContent = cart.count;

    if (!cart.items.length) return;

    $("items").innerHTML = cart.items
      .map(function (it) {
        return (
          '<div class="cart-item" data-variant="' + it.variant_id + '">' +
          '<div>' +
          '<div class="item-name"><a href="product.html?id=' + it.product_id + '">' + JU.escapeHtml(it.name) + "</a></div>" +
          '<div class="item-note">' + JU.escapeHtml(it.label) + " &nbsp; " + JU.money(it.price) + " each" +
          (it.mrp > it.price ? ' &nbsp;<s style="color:#9ca3af;">' + JU.money(it.mrp) + "</s>" : "") +
          (it.in_stock ? "" : ' <span class="status-badge red">Out of stock</span>') +
          "</div>" +
          '<button class="remove-btn" type="button" data-remove="' + it.variant_id + '">Remove</button>' +
          "</div>" +
          '<div class="qty-box">' +
          '<button class="qty-btn" type="button" data-dec="' + it.variant_id + '" aria-label="Decrease quantity">\u2212</button>' +
          '<span class="qty-num">' + it.qty + "</span>" +
          '<button class="qty-btn" type="button" data-inc="' + it.variant_id + '" aria-label="Increase quantity">+</button>' +
          "</div>" +
          '<div class="line-total">' + JU.money(it.line_total) + "</div>" +
          "</div>"
        );
      })
      .join("");

    $("summary").innerHTML =
      '<div class="summary-row"><span>Item total (MRP <s>' + JU.money(cart.mrp_total) + "</s>)</span><span>" + JU.money(cart.subtotal) + "</span></div>" +
      (cart.savings > 0 ? '<div class="summary-row" style="color:#b91c1c;"><span>You save</span><span>' + JU.money(cart.savings) + "</span></div>" : "") +
      (cart.discount > 0 ? '<div class="summary-row" style="color:#0f766e;"><span>Coupon discount' + (cart.coupon ? " (" + JU.escapeHtml(cart.coupon.code) + ")" : "") + "</span><span>- " + JU.money(cart.discount) + "</span></div>" : "") +
      '<div class="summary-row"><span>Home delivery</span><span>' + JU.money(cart.delivery) + "</span></div>" +
      '<div class="summary-row total"><span>Total</span><span>' + JU.money(cart.total) + "</span></div>";

    $("delivery-note").textContent = "Delivery is " + JU.money(cart.delivery) + " inside Maharajganj. For courier outside Maharajganj, we call you to confirm the courier charge before we send the order.";
    // Free delivery progress
    var fdEl = document.getElementById('free-delivery-progress');
    if (!fdEl) {
      fdEl = document.createElement('div');
      fdEl.id = 'free-delivery-progress';
      fdEl.className = 'notice mt';
      var summaryPanel = $("items").closest('.panel');
      if (summaryPanel && summaryPanel.nextSibling) summaryPanel.parentNode.insertBefore(fdEl, summaryPanel.nextSibling);
      else if (summaryPanel) summaryPanel.parentNode.appendChild(fdEl);
    }
    if (cart.free_delivery_threshold && cart.subtotal < cart.free_delivery_threshold && cart.items.length) {
      var need = cart.free_delivery_threshold - cart.subtotal;
      fdEl.className = 'notice warn mt';
      fdEl.innerHTML = 'Add <strong>' + JU.money(need) + '</strong> more for free home delivery.';
      fdEl.hidden = false;
    } else if (cart.free_delivery_threshold && cart.delivery === 0 && cart.items.length) {
      fdEl.className = 'notice mt';
      fdEl.innerHTML = '<strong>Free home delivery applied.</strong>';
      fdEl.hidden = false;
    } else {
      fdEl.hidden = true;
    }

    $("coupon-applied").hidden = !cart.coupon;
    if (cart.coupon) {
      $("coupon-applied").innerHTML = 'Coupon <strong>' + JU.escapeHtml(cart.coupon.code) + '</strong> applied' +
        (cart.coupon.online_only ? ' <span class="small">(online payment only)</span>' : '') +
        '. <button type="button" class="remove-btn" id="remove-coupon">Remove coupon</button>';
      $("remove-coupon").addEventListener("click", async function () {
        try {
          cart = await JU.api("/api/cart/coupon", { method: "DELETE" });
          JU.clearMsg($("coupon-msg"));
          $("coupon-input").value = "";
          render();
        } catch (e) {
          JU.showMsg($("coupon-msg"), JU.escapeHtml(e.message), false);
        }
      });
    }

    var cod = cart.cod;
    var note = $("cod-note");
    if (cod.eligible) {
      note.className = "notice mt";
      note.innerHTML = "<strong>Cash on Delivery available.</strong> Pay when the order reaches you. COD is allowed up to " + JU.money(cod.limit) + ".";
    } else {
      note.className = "notice warn mt";
      note.innerHTML = "<strong>Cash on Delivery not available:</strong> " + JU.escapeHtml(cod.reason || "not available for this order.") +
        (cart.online_available ? " You can pay online at checkout." : " Online payment is not set up yet. Please email jaiswalutensils@gmail.com to order.");
    }

    var btn = $("checkout-btn");
    if (!cart.stock_ok) {
      btn.classList.add("disabled");
      btn.style.opacity = "0.5";
      btn.style.pointerEvents = "none";
    }

    Array.prototype.forEach.call(document.querySelectorAll("[data-inc]"), function (b) {
      b.addEventListener("click", function () { updateQty(Number(b.getAttribute("data-inc")), 1); });
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-dec]"), function (b) {
      b.addEventListener("click", function () {
        var id = Number(b.getAttribute("data-dec"));
        var it = cart.items.filter(function (x) { return x.variant_id === id; })[0];
        updateQty(id, (it ? it.qty : 1) - 1);
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-remove]"), function (b) {
      b.addEventListener("click", async function () {
        try {
          cart = await JU.api("/api/cart/items/" + b.getAttribute("data-remove"), { method: "DELETE" });
          JU.clearMsg($("coupon-msg"));
          render();
        } catch (e) {
          alert(e.message);
        }
      });
    });
  }

  async function updateQty(variantId, qty) {
    try {
      cart = await JU.api("/api/cart/items/" + variantId, { method: "PATCH", body: { qty: qty } });
      JU.clearMsg($("coupon-msg"));
      render();
    } catch (e) {
      alert(e.message);
    }
  }

  $("coupon-btn").addEventListener("click", async function () {
    var code = $("coupon-input").value.trim();
    if (!code) return;
    try {
      cart = await JU.api("/api/cart/coupon", { method: "POST", body: { code: code } });
      JU.showMsg($("coupon-msg"), "Coupon applied.", true);
      render();
    } catch (e) {
      JU.showMsg($("coupon-msg"), JU.escapeHtml(e.message), false);
    }
  });
  $("coupon-input").addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      $("coupon-btn").click();
    }
  });

  async function loadAvailableCoupons() {
    var box = $("available-coupons");
    if (!box) return;
    try {
      var list = await JU.api("/api/coupons/available");
      if (!list.length) { box.innerHTML = ""; return; }
      box.innerHTML = '<h4 class="small" style="margin:8px 0 4px">Available coupons</h4>' +
        list.map(function (c) {
          var label = c.type === 'percent' ? c.value + '% off' : JU.money(c.value) + ' off';
          if (c.online_only) label += ' · online payment only';
          var min = c.min_order ? ' (min order ' + JU.money(c.min_order) + ')' : '';
          return '<div class="coupon-chip" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px dashed #14b8a6;border-radius:8px;margin:6px 0;background:#f0fdfa">' +
            '<div><strong>' + JU.escapeHtml(c.code) + '</strong> <span class="small muted">' + label + min + '</span></div>' +
            '<button class="btn small" type="button" data-apply="' + JU.escapeHtml(c.code) + '">Apply</button>' +
            '</div>';
        }).join("");
      Array.prototype.forEach.call(box.querySelectorAll("[data-apply]"), function (b) {
        b.addEventListener("click", async function () {
          var code = b.getAttribute("data-apply");
          $("coupon-input").value = code;
          try {
            cart = await JU.api("/api/cart/coupon", { method: "POST", body: { code: code } });
            JU.showMsg($("coupon-msg"), "Coupon applied.", true);
            render();
          } catch (e) {
            JU.showMsg($("coupon-msg"), JU.escapeHtml(e.message), false);
          }
        });
      });
    } catch (e) {
      box.innerHTML = "";
    }
  }

  async function init() {
    JU.refreshHeader();
    try {
      cart = await JU.api("/api/cart");
      render();
      loadAvailableCoupons();
      JU.api("/api/activity", { method: "POST", body: { type: "cart_view" } }).catch(function () {});
    } catch (e) {
      $("loading").textContent = e.message;
    }
  }
  init();
})();

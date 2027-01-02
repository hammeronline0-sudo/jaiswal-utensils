(function () {
  var $ = function (id) { return document.getElementById(id); };
  var cart = null;
  var cfg = null;
  var me = null;
  var addresses = [];
  var selectedMethod = null;

  function renderPayOptions() {
    var options = [];
    var onlineOnlyCoupon = cart.coupon && cart.coupon.online_only;
    options.push({
      value: "cod",
      title: "Cash on Delivery",
      desc: onlineOnlyCoupon
        ? "Not available with coupon " + cart.coupon.code + ". Pay online to get the discount."
        : cart.cod.eligible
        ? "Pay " + JU.money(cart.total) + " in cash when the order reaches you."
        : cart.cod.reason || "Not available for this order.",
      disabled: onlineOnlyCoupon || !cart.cod.eligible,
    });
    if (cfg.online.razorpay) {
      options.push({
        value: "online",
        title: "Pay online (UPI, card, netbanking)",
        desc: "Secure payment through Razorpay. Order is confirmed after payment.",
        disabled: false,
      });
    }
    if (cfg.online.upiQr) {
      options.push({
        value: "upi",
        title: "UPI QR code",
        desc: "Scan and pay with any UPI app. We confirm the order after we receive the payment.",
        disabled: false,
      });
    }
    if (!cfg.online.razorpay && !cfg.online.upiQr) {
      options.push({
        value: "online",
        title: "Pay online (UPI, card, netbanking)",
        desc: "Online payment is being set up. Please use Cash on Delivery for now, or email jaiswalutensils@gmail.com.",
        disabled: true,
      });
    }
    // Pick the first available option by default when nothing is selected
    var available = options.filter(function (o) { return !o.disabled; });
    if (!selectedMethod || !available.some(function (o) { return o.value === selectedMethod; })) {
      selectedMethod = available.length ? available[0].value : null;
    }

    $("pay-options").innerHTML = options
      .map(function (o) {
        return (
          '<label class="pay-option' + (o.disabled ? " disabled" : "") + (o.value === selectedMethod ? " selected" : "") + '">' +
          '<input type="radio" name="payment_method" value="' + o.value + '"' + (o.disabled ? " disabled" : "") + (o.value === selectedMethod ? " checked" : "") + ">" +
          "<span><strong>" + JU.escapeHtml(o.title) + "</strong><small>" + JU.escapeHtml(o.desc) + "</small></span>" +
          "</label>"
        );
      })
      .join("");

    Array.prototype.forEach.call($("pay-options").querySelectorAll('input[name="payment_method"]'), function (radio) {
      radio.addEventListener("change", function () {
        selectedMethod = radio.value;
        renderPayOptions();
      });
    });

    if (!available.length) {
      var msg = "No payment method is available right now. Please email jaiswalutensils@gmail.com to order.";
      $("place-order").disabled = true;
      $("form-msg").className = "form-msg error";
      $("form-msg").innerHTML = JU.escapeHtml(msg);
    }
  }

  function renderSummary() {
    $("order-summary").innerHTML =
      cart.items
        .map(function (it) {
          return '<div class="order-line"><span>' + it.qty + " x " + JU.escapeHtml(it.name) + ' <span class="muted">(' + JU.escapeHtml(it.label) + ")</span></span><span>" + JU.money(it.line_total) + "</span></div>";
        })
        .join("") +
      '<div class="summary" style="margin-top:10px">' +
      '<div class="summary-row"><span>Item total</span><span>' + JU.money(cart.subtotal) + "</span></div>" +
      (cart.discount > 0 ? '<div class="summary-row" style="color:#0f766e;"><span>Coupon discount' + (cart.coupon ? " (" + JU.escapeHtml(cart.coupon.code) + ")" : "") + "</span><span>- " + JU.money(cart.discount) + "</span></div>" : "") +
      '<div class="summary-row"><span>Home delivery</span><span>' + JU.money(cart.delivery) + "</span></div>" +
      '<div class="summary-row total"><span>Total</span><span>' + JU.money(cart.total) + "</span></div>" +
      "</div>";
  }

  function fillAddress(addr) {
    $("name").value = addr.name || "";
    $("phone").value = addr.phone || "";
    $("pincode").value = addr.pincode || "";
    $("address").value = addr.address_line || addr.address || "";
    $("city").value = addr.city || "";
    ["f-name", "f-phone", "f-pincode", "f-address", "f-city"].forEach(function (id) { $(id).classList.remove("invalid"); });
  }

  async function loadAccount() {
    if (!me || !me.customer) return;
    $("save-address-line").hidden = false;
    try {
      addresses = await JU.api("/api/account/addresses");
    } catch (e) {
      addresses = [];
    }
    if (addresses.length) {
      $("saved-addresses").hidden = false;
      $("saved-select").innerHTML =
        '<option value="">Enter a new address</option>' +
        addresses
          .map(function (a) {
            return '<option value="' + a.id + '">' + JU.escapeHtml(a.label) + " - " + JU.escapeHtml(a.name) + ", " + JU.escapeHtml(a.city) + " (" + JU.escapeHtml(a.phone) + ")</option>";
          })
          .join("");
      $("saved-select").addEventListener("change", function () {
        var a = addresses.filter(function (x) { return String(x.id) === $("saved-select").value; })[0];
        if (a) fillAddress(a);
      });
    }
  }

  function loadRazorpayScript() {
    return new Promise(function (resolve, reject) {
      if (window.Razorpay) return resolve();
      var s = document.createElement("script");
      s.src = "https://checkout.razorpay.com/v1/checkout.js";
      s.onload = resolve;
      s.onerror = function () { reject(new Error("Could not load the payment window. Please check your connection and try again.")); };
      document.body.appendChild(s);
    });
  }

  async function placeOrder(e) {
    e.preventDefault();
    var msg = $("form-msg");
    JU.clearMsg(msg);

    var data = {
      name: $("name").value.trim(),
      phone: $("phone").value.trim(),
      alt_phone: $("alt-phone").value.trim(),
      email: $("email").value.trim(),
      pincode: $("pincode").value.trim(),
      address: $("address").value.trim(),
      city: $("city").value.trim(),
      landmark: $("landmark").value.trim(),
      customer_note: $("customer-note").value.trim(),
    };
    var bad = {
      "f-name": data.name.length < 2,
      "f-phone": !JU.validPhone(data.phone),
      "f-pincode": !/^[0-9]{6}$/.test(data.pincode),
      "f-address": data.address.length < 10,
      "f-city": data.city.length < 2,
    };
    var firstBad = null;
    Object.keys(bad).forEach(function (id) {
      $(id).classList.toggle("invalid", bad[id]);
      if (bad[id] && !firstBad) firstBad = id;
    });
    if (firstBad) {
      $(firstBad.replace("f-", "")).focus();
      return;
    }
    if (!selectedMethod) {
      JU.showMsg(msg, "Please choose a payment method.", false);
      return;
    }

    var btn = $("place-order");
    btn.disabled = true;
    btn.textContent = "Placing order...";

    try {
      var result = await JU.api("/api/checkout", {
        method: "POST",
        body: {
          address: data,
          payment_method: selectedMethod,
          save_address: $("save-address").checked,
        },
      });

      if (result.next === "success") {
        location.href = "order.html?order=" + encodeURIComponent(result.order.order_no) + "&phone=" + encodeURIComponent(data.phone) + "&new=1";
        return;
      }

      if (result.next === "upi") {
        $("checkout-form").hidden = true;
        $("pay-panel").hidden = false;
        $("upi-note").textContent = result.upi.note + " Order " + result.order.order_no + " for " + JU.money(result.order.total) + ".";
        $("upi-box").innerHTML =
          '<img src="' + result.upi.qr_data_url + '" alt="UPI QR code for this order">' +
          '<p class="small muted mt">UPI ID: ' + JU.escapeHtml(result.upi.vpa) + "</p>" +
          '<a class="btn upi-btn" href="' + JU.escapeHtml(result.upi.link) + '">Open UPI app</a>' +
          '<p class="small muted mt">On a phone, tap "Open UPI app". On a computer, scan the QR with your phone.</p>';
        $("upi-track-link").href = "order.html?order=" + encodeURIComponent(result.order.order_no) + "&phone=" + encodeURIComponent(data.phone);
        JU.refreshHeader();
        return;
      }

      if (result.next === "razorpay") {
        await loadRazorpayScript();
        var rzp = new window.Razorpay({
          key: result.razorpay.key_id,
          amount: result.razorpay.amount,
          currency: result.razorpay.currency,
          order_id: result.razorpay.order_id,
          name: result.razorpay.name,
          description: result.razorpay.description,
          prefill: result.razorpay.prefill,
          theme: { color: "#0f766e" },
          handler: async function (resp) {
            try {
              await JU.api("/api/payments/razorpay/verify", {
                method: "POST",
                body: {
                  order_no: result.order.order_no,
                  razorpay_order_id: resp.razorpay_order_id,
                  razorpay_payment_id: resp.razorpay_payment_id,
                  razorpay_signature: resp.razorpay_signature,
                },
              });
              location.href = "order.html?order=" + encodeURIComponent(result.order.order_no) + "&phone=" + encodeURIComponent(data.phone) + "&new=1";
            } catch (err) {
              JU.showMsg(msg, JU.escapeHtml(err.message) + ' <a href="order.html?order=' + encodeURIComponent(result.order.order_no) + "&phone=" + encodeURIComponent(data.phone) + '">Check order status</a>', false);
              btn.disabled = false;
              btn.textContent = "Place order";
            }
          },
          modal: {
            ondismiss: function () {
              JU.showMsg(msg, 'Payment window closed before payment. Your order ' + JU.escapeHtml(result.order.order_no) + ' is saved as payment pending. <a href="order.html?order=' + encodeURIComponent(result.order.order_no) + "&phone=" + encodeURIComponent(data.phone) + '">Check order status</a>', false);
              btn.disabled = false;
              btn.textContent = "Place order";
              JU.refreshHeader();
            },
          },
        });
        rzp.on("payment.failed", function (resp) {
          JU.showMsg(msg, "Payment failed: " + JU.escapeHtml((resp.error && resp.error.description) || "please try again."), false);
        });
        rzp.open();
        btn.disabled = false;
        btn.textContent = "Place order";
      }
    } catch (err) {
      var text = JU.escapeHtml(err.message);
      if (err.data && err.data.errors) {
        Object.keys(err.data.errors).forEach(function (k) {
          var f = $("f-" + k);
          if (f) f.classList.add("invalid");
        });
      }
      JU.showMsg(msg, text, false);
      btn.disabled = false;
      btn.textContent = "Place order";
    }
  }

  ["phone", "pincode"].forEach(function (id) {
    $(id).addEventListener("input", function () {
      this.value = this.value.replace(/[^0-9]/g, "");
    });
  });
  $("checkout-form").addEventListener("submit", placeOrder);

  async function init() {
    JU.refreshHeader();
    try {
      cfg = await JU.getConfig();
      me = await JU.api("/api/auth/me");
      cart = await JU.api("/api/cart");
      if (!cart.items.length) {
        location.href = "cart.html";
        return;
      }
      if (!me.customer) {
        $("login-hint").innerHTML = 'You are checking out as a guest. <a class="link" href="account.html">Log in</a> to save your cart and addresses.';
      } else {
        $("login-hint").textContent = "Logged in as " + (me.customer.name || me.customer.email) + ".";
        if (me.customer.phone) $("phone").value = me.customer.phone;
        if (me.customer.name) $("name").value = me.customer.name;
      }
      if (!cart.stock_ok) {
        $("loading").hidden = true;
        $("form-msg").className = "form-msg error";
        $("form-msg").innerHTML = 'Some items are out of stock. <a href="cart.html">Update your cart</a>.';
        return;
      }
      $("loading").hidden = true;
      $("checkout-form").hidden = false;
      renderSummary();
      renderPayOptions();
      await loadAccount();
      JU.api("/api/activity", { method: "POST", body: { type: "checkout_start" } }).catch(function () {});
    } catch (e) {
      $("loading").textContent = e.message;
    }
  }
  init();
})();

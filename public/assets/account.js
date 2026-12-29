(function () {
  var $ = function (id) { return document.getElementById(id); };
  var cfg = null;

  function setupLogin() {
    // Google
    if (cfg.auth.google) {
      $("google-slot").innerHTML = '<a class="btn" href="/api/auth/google/start">Continue with Google</a>';
    } else {
      $("google-slot").innerHTML =
        '<div class="notice warn">Google Sign-In is not set up yet. The shop owner must add the Google OAuth client ID and secret on the server.</div>' +
        '<button class="btn" type="button" disabled>Continue with Google</button>';
    }
    // OTP
    if (!cfg.auth.otp) {
      $("otp-slot").innerHTML = '<div class="notice warn mb">Mobile OTP is not set up yet. The shop owner must set the SMS provider key on the server.</div>';
      $("otp-send").disabled = true;
      $("otp-phone").disabled = true;
    }
    var err = JU.qs("auth_error");
    if (err) {
      $("auth-error").hidden = false;
      $("auth-error").textContent = err;
    }
  }

  async function loadAccount() {
    var me = await JU.api("/api/auth/me");
    if (!me.customer) {
      $("loading").hidden = true;
      $("auth-area").hidden = false;
      setupLogin();
      return;
    }
    var c = me.customer;
    $("profile-line").textContent = [c.name, c.email, c.phone ? "+91 " + c.phone : null].filter(Boolean).join("  |  ");
    $("loading").hidden = true;
    $("account-area").hidden = false;
    loadOrders();
    loadAddresses();
  }

  async function loadOrders() {
    try {
      var orders = await JU.api("/api/account/orders");
      if (!orders.length) {
        $("orders-list").innerHTML = '<p class="empty-cart">You have no orders yet. <a class="link" href="/#shop">Go to the shop</a>.</p>';
        return;
      }
      $("orders-list").innerHTML = orders
        .map(function (o) {
          return (
            '<div class="order-card">' +
            '<div><a class="order-no" href="order.html?order=' + encodeURIComponent(o.order_no) + '">' + JU.escapeHtml(o.order_no) + "</a>" +
            '<div class="muted small">' + JU.escapeHtml(o.created_at) + " UTC &nbsp; " + o.items.map(function (i) { return i.qty + " x " + JU.escapeHtml(i.name); }).join(", ") + "</div></div>" +
            '<div style="text-align:right"><div><strong>' + JU.money(o.total) + "</strong></div>" +
            '<span class="status-badge ' + JU.statusClass(o.status) + '">' + JU.statusLabel(o) + "</span></div>" +
            "</div>"
          );
        })
        .join("");
    } catch (e) {
      $("orders-list").innerHTML = '<p class="notice error">' + JU.escapeHtml(e.message) + "</p>";
    }
  }

  async function loadAddresses() {
    try {
      var list = await JU.api("/api/account/addresses");
      if (!list.length) {
        $("address-list").innerHTML = '<p class="empty-cart">No saved addresses yet.</p>';
        return;
      }
      $("address-list").innerHTML = list
        .map(function (a) {
          return (
            '<div class="address-card">' +
            '<span class="label">' + JU.escapeHtml(a.label) + "</span>" +
            "<div><strong>" + JU.escapeHtml(a.name) + "</strong> &nbsp; +91 " + JU.escapeHtml(a.phone) + "</div>" +
            "<div>" + JU.escapeHtml(a.address_line) + ", " + JU.escapeHtml(a.city) + " - " + JU.escapeHtml(a.pincode) + "</div>" +
            '<div class="actions"><button class="remove-btn" type="button" data-del="' + a.id + '">Delete</button></div>' +
            "</div>"
          );
        })
        .join("");
      Array.prototype.forEach.call($("address-list").querySelectorAll("[data-del]"), function (b) {
        b.addEventListener("click", async function () {
          try {
            await JU.api("/api/account/addresses/" + b.getAttribute("data-del"), { method: "DELETE" });
            loadAddresses();
          } catch (e) {
            alert(e.message);
          }
        });
      });
    } catch (e) {
      $("address-list").innerHTML = '<p class="notice error">' + JU.escapeHtml(e.message) + "</p>";
    }
  }

  $("otp-phone").addEventListener("input", function () { this.value = this.value.replace(/[^0-9]/g, ""); });
  $("otp-code").addEventListener("input", function () { this.value = this.value.replace(/[^0-9]/g, ""); });

  $("otp-send").addEventListener("click", async function () {
    var phone = $("otp-phone").value.replace(/\D/g, "").slice(-10);
    if (!JU.validPhone(phone)) {
      $("f-otp-phone").classList.add("invalid");
      return;
    }
    $("f-otp-phone").classList.remove("invalid");
    var btn = this;
    btn.disabled = true;
    btn.textContent = "Sending OTP...";
    try {
      var res = await JU.api("/api/auth/otp/request", { method: "POST", body: { phone: phone } });
      JU.showMsg($("otp-msg"), JU.escapeHtml(res.message), true);
      $("otp-verify-wrap").hidden = false;
      btn.textContent = "Resend OTP";
      $("otp-code").focus();
    } catch (e) {
      JU.showMsg($("otp-msg"), JU.escapeHtml(e.message), false);
      btn.textContent = "Send OTP";
    } finally {
      btn.disabled = false;
    }
  });

  $("otp-verify").addEventListener("click", async function () {
    var phone = $("otp-phone").value.replace(/\D/g, "").slice(-10);
    var code = $("otp-code").value.trim();
    if (!/^[0-9]{6}$/.test(code)) {
      $("f-otp-code").classList.add("invalid");
      return;
    }
    $("f-otp-code").classList.remove("invalid");
    var btn = this;
    btn.disabled = true;
    btn.textContent = "Verifying...";
    try {
      await JU.api("/api/auth/otp/verify", { method: "POST", body: { phone: phone, code: code } });
      location.href = "account.html";
    } catch (e) {
      JU.showMsg($("otp-msg"), JU.escapeHtml(e.message), false);
      $("f-otp-code").classList.add("invalid");
      btn.disabled = false;
      btn.textContent = "Verify and log in";
    }
  });

  $("logout-btn").addEventListener("click", async function () {
    try {
      await JU.api("/api/auth/logout", { method: "POST" });
    } catch (e) {}
    location.href = "account.html";
  });

  ["phone", "pincode"].forEach(function (id) {
    $("af-" + id + "-input").addEventListener("input", function () { this.value = this.value.replace(/[^0-9]/g, ""); });
  });

  $("address-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var body = {
      label: $("af-label-input").value.trim() || "Home",
      name: $("af-name-input").value.trim(),
      phone: $("af-phone-input").value.trim(),
      pincode: $("af-pincode-input").value.trim(),
      city: $("af-city-input").value.trim(),
      address: $("af-address-input").value.trim(),
    };
    var bad = {
      "af-name": body.name.length < 2,
      "af-phone": !JU.validPhone(body.phone),
      "af-pincode": !/^[0-9]{6}$/.test(body.pincode),
      "af-city": body.city.length < 2,
      "af-address": body.address.length < 10,
    };
    Object.keys(bad).forEach(function (id) { $(id).classList.toggle("invalid", bad[id]); });
    if (Object.keys(bad).some(function (id) { return bad[id]; })) return;
    try {
      await JU.api("/api/account/addresses", { method: "POST", body: body });
      JU.showMsg($("address-msg"), "Address saved.", true);
      $("address-form").reset();
      loadAddresses();
    } catch (err) {
      JU.showMsg($("address-msg"), JU.escapeHtml(err.message), false);
    }
  });

  async function init() {
    JU.refreshHeader();
    try {
      cfg = await JU.getConfig();
      await loadAccount();
    } catch (e) {
      $("loading").textContent = e.message;
    }
  }
  init();
})();

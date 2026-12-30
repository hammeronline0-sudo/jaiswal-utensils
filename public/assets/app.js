window.JU = (function () {
  function money(n) {
    return "\u20B9" + Number(n || 0).toLocaleString("en-IN");
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  async function api(path, options) {
    const opts = Object.assign({ method: "GET", credentials: "same-origin" }, options || {});
    if (options && options.signal) opts.signal = options.signal;
    opts.headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
    if (opts.body && typeof opts.body !== "string") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      const err = new Error("Could not reach the server. Please check your internet connection and try again.");
      err.offline = true;
      throw err;
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || "Something went wrong. Please try again.");
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function qs(name) {
    return new URLSearchParams(location.search).get(name);
  }

  let configCache = null;
  async function getConfig() {
    if (!configCache) configCache = await api("/api/config");
    return configCache;
  }

  async function refreshHeader() {
    try {
      const cart = await api("/api/cart");
      const badge = document.getElementById("cart-count");
      if (badge) badge.textContent = cart.count;
    } catch (e) {}
    try {
      const me = await api("/api/auth/me");
      const link = document.getElementById("account-link");
      if (link && me.customer) {
        link.textContent = me.customer.name ? me.customer.name.split(" ")[0] : "Account";
      }
    } catch (e) {}
  }

  function statusLabel(order) {
    const map = {
      payment_pending: "Payment pending",
      placed: "New order (pending confirmation)",
      confirmed: "Confirmed",
      processing: "Processing",
      packing: "Packing in progress",
      packed: "Packed",
      ready_for_dispatch: "Ready for dispatch",
      shipped: "Shipped",
      out_for_delivery: "Out for delivery",
      delivered: "Delivered",
      cancelled: "Cancelled",
      delivery_failed: "Delivery attempt failed",
      customer_unavailable: "Customer unavailable",
      delivery_rescheduled: "Delivery rescheduled",
      shipment_delayed: "Shipment delayed",
      returned_to_sender: "Returned to sender",
    };
    return map[order.status] || order.status;
  }

  function statusClass(status) {
    if (status === "delivered") return "green";
    if (status === "cancelled") return "red";
    if (status === "payment_pending") return "amber";
    if (status === "shipped") return "blue";
    return "";
  }

  const IMG_FALLBACK = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='400' viewBox='0 0 400 400'%3E%3Crect width='400' height='400' fill='%23f3f4f6'/%3E%3Ctext x='50%25' y='50%25' font-family='sans-serif' font-size='16' fill='%239ca3af' text-anchor='middle' dominant-baseline='middle'%3EImage unavailable%3C/text%3E%3C/svg%3E";
  function imgFallback() { return IMG_FALLBACK; }
  function onImgError(img) {
    if (!img || img.dataset && img.dataset.fallbackApplied) return;
    if (img.dataset) img.dataset.fallbackApplied = "1";
    img.src = IMG_FALLBACK;
  }

  function validPhone(phone) {
    return /^[6-9][0-9]{9}$/.test(phone);
  }

  function showMsg(el, text, ok) {
    el.innerHTML = text;
    el.className = "form-msg " + (ok ? "ok" : "error");
  }

  function clearMsg(el) {
    el.innerHTML = "";
    el.className = "form-msg";
  }

  function toast(text, kind) {
    let host = document.getElementById("ju-toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "ju-toast-host";
      document.body.appendChild(host);
    }
    const el = document.createElement("div");
    el.className = "ju-toast" + (kind ? " " + kind : "");
    el.textContent = text;
    host.appendChild(el);
    setTimeout(() => { el.classList.add("hide"); setTimeout(() => el.remove(), 300); }, 3200);
  }

  function clearConfigCache() { configCache = null; }

  // Back to top button
  (function () {
    var btn = document.createElement('button');
    btn.className = 'back-to-top';
    btn.setAttribute('aria-label', 'Back to top');
    btn.innerHTML = '\u2191';
    btn.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
    document.body.appendChild(btn);
    window.addEventListener('scroll', function () {
      if (window.scrollY > 400) btn.classList.add('visible');
      else btn.classList.remove('visible');
    }, { passive: true });
  })();

  return { money, escapeHtml, api, qs, getConfig, clearConfigCache, refreshHeader, statusLabel, statusClass, validPhone, showMsg, clearMsg, toast, imgFallback, onImgError };
})();

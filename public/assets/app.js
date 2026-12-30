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

  return { money, escapeHtml, api, qs, getConfig, clearConfigCache, refreshHeader, statusLabel, statusClass, validPhone, showMsg, clearMsg, toast };
})();

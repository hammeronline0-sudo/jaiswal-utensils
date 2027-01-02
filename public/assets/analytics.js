(function () {
  try {
    var KEY = "ju_vid";
    var vid = localStorage.getItem(KEY);
    if (!vid) {
      vid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(KEY, vid);
    }
    var payload = JSON.stringify({
      path: location.pathname,
      referrer: document.referrer || "",
      visitor: vid
    });
    var url = "/api/track";
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([payload], { type: "application/json" }));
    } else {
      fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload, keepalive: true });
    }
  } catch (e) {}
})();

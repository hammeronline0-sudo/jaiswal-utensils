(function () {
  var $ = function (id) { return document.getElementById(id); };
  var state = { q: "", category: "", sort: "", inStock: false, products: [], categories: [] };

  var CATEGORY_ICONS = { bottles: "💧", utensils: "🍳", cookware: "🍲", default: "🛍️" };

  function renderCategoryGrid() {
    var grid = document.getElementById("category-grid");
    if (!grid) return;
    if (!state.categories.length) { grid.innerHTML = ''; return; }
    grid.innerHTML = state.categories.map(function (c) {
      var icon = CATEGORY_ICONS[c.slug] || CATEGORY_ICONS.default;
      return '<a class="category-card" href="/#shop" data-slug="' + JU.escapeHtml(c.slug) + '">' +
        '<div class="cat-icon">' + icon + '</div>' +
        '<h3>' + JU.escapeHtml(c.name) + '</h3>' +
        '<p>Browse ' + JU.escapeHtml(c.name.toLowerCase()) + '</p>' +
        '</a>';
    }).join("");
    Array.prototype.forEach.call(grid.querySelectorAll(".category-card"), function (card) {
      card.addEventListener("click", function (e) {
        e.preventDefault();
        var slug = card.getAttribute("data-slug");
        state.category = slug;
        renderChips();
        loadProducts();
        var shop = document.getElementById("shop");
        if (shop) shop.scrollIntoView({ behavior: "smooth" });
      });
    });
  }

  async function loadCategories() {
    try {
      state.categories = await JU.api("/api/categories");
    } catch (e) {
      state.categories = [];
    }
    renderChips();
    renderCategoryGrid();
  }

  function renderChips() {
    var html = '<button class="chip' + (state.category === "" ? " active" : "") + '" type="button" data-slug="">All</button>';
    state.categories.forEach(function (c) {
      html += '<button class="chip' + (state.category === c.slug ? " active" : "") + '" type="button" data-slug="' + JU.escapeHtml(c.slug) + '">' + JU.escapeHtml(c.name) + '</button>';
    });
    $("category-chips").innerHTML = html;
    Array.prototype.forEach.call($("category-chips").querySelectorAll(".chip"), function (btn) {
      btn.addEventListener("click", function () {
        state.category = btn.getAttribute("data-slug");
        renderChips();
        loadProducts();
      });
    });
  }

  async function loadProducts(signal) {
    var status = $("shop-status");
    status.hidden = true;
    var grid = $("product-grid");
    if (grid) grid.innerHTML = '<div class="skeleton-card"><div class="skeleton sk-img"></div><div class="sk-body"><div class="skeleton sk-line wide"></div><div class="skeleton sk-line narrow"></div><div class="skeleton sk-price"></div></div></div>'.repeat(6);
    try {
      var params = new URLSearchParams();
      if (state.q) params.set("q", state.q);
      if (state.category) params.set("category", state.category);
      if (state.sort) params.set("sort", state.sort);
      if (state.inStock) params.set("in_stock", "1");
      var opts = signal ? { signal: signal } : undefined;
      var data = await JU.api("/api/products" + (params.toString() ? "?" + params.toString() : ""), opts);
      var list = Array.isArray(data) ? data : (data && data.items) || [];
      renderProducts(list);
      status.textContent = list.length ? "" : "No products found" + (state.q ? ' for "' + state.q + '"' : "") + ".";
      status.hidden = list.length > 0;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      status.textContent = e.message;
    }
  }

  function renderProducts(list) {
    var grid = $("product-grid");
    if (!list.length) {
      grid.innerHTML = "";
      return;
    }
    grid.innerHTML = list
      .map(function (p) {
        var active = p.variants.filter(function (v) { return v.active; });
        var inStock = active.some(function (v) { return v.in_stock; });
        var v = active[0];
        var off = v && v.mrp > v.price ? Math.round(((v.mrp - v.price) / v.mrp) * 100) : 0;
        var firstV = active[0];
        return (
          '<a class="product-card" href="product.html?id=' + p.id + '">' +
          '<div class="card-img"><img onerror="JU.onImgError(this)" src="' + JU.escapeHtml(p.image) + '" alt="' + JU.escapeHtml(p.name) + '" loading="lazy" decoding="async" width="400" height="400"></div>' +
          '<div class="card-body">' +
          (p.category ? '<span class="card-cat">' + JU.escapeHtml(p.category.name) + '</span>' : "") +
          (p.new_arrival ? '<span class="off-badge" style="background:#7c3aed">NEW</span> ' : "") +
          (p.best_seller ? '<span class="off-badge" style="background:#ea580c">BEST SELLER</span> ' : "") +
          '<span class="card-name">' + JU.escapeHtml(p.name) + '</span>' +
          '<div class="card-price"><span class="price">' + JU.money(p.price) + '</span>' +
          (p.mrp > p.price ? '<span class="mrp">' + JU.money(p.mrp) + '</span>' : "") +
          (off ? '<span class="off-badge">' + off + "% OFF</span>" : "") +
          "</div>" +
          (p.rating && p.rating.count ? '<span class="card-rating">★ ' + JU.escapeHtml(p.rating.average) + ' (' + p.rating.count + ')</span>' : '') +
          '<span class="card-cod">' + (inStock ? (p.cod_allowed ? "Cash on Delivery available" : "Online payment only") : "Out of stock") + "</span>" +
          (inStock && firstV ? '<button class="btn small" type="button" data-quickadd="' + firstV.id + '" style="margin-top:8px;width:100%;" onclick="event.preventDefault();event.stopPropagation();">Add to cart</button>' : '') +
          "</div></a>"
        );
      })
      .join("");
    // wire quick-add buttons
    Array.prototype.forEach.call(grid.querySelectorAll('[data-quickadd]'), function (btn) {
      btn.addEventListener('click', async function (e) {
        e.preventDefault(); e.stopPropagation();
        var vid = Number(btn.getAttribute('data-quickadd'));
        btn.disabled = true; btn.textContent = 'Adding...';
        try {
          await JU.api('/api/cart/items', { method: 'POST', body: { variant_id: vid, qty: 1 } });
          await JU.refreshHeader();
          btn.textContent = 'Added';
          setTimeout(function(){ btn.textContent='Add to cart'; btn.disabled=false; }, 1200);
        } catch (err) {
          alert(err.message);
          btn.disabled = false; btn.textContent = 'Add to cart';
        }
      });
    });
  }



  let searchTimer = null;
  let searchAbort = null;
  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      var val = $("search-input").value.trim();
      if (val.length === 1) return; // minimum query length
      state.q = val;
      if (searchAbort) try { searchAbort.abort(); } catch (e) {}
      searchAbort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      loadProducts(searchAbort ? searchAbort.signal : null);
    }, 300);
  }
  function doSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    state.q = $("search-input").value.trim();
    if (searchAbort) try { searchAbort.abort(); } catch (e) {}
    searchAbort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    loadProducts(searchAbort ? searchAbort.signal : null);
  }

  // Search suggestions (autocomplete) using the existing products API
  var sgTimer = null;
  var sgBox = $("search-suggestions");
  function hideSuggestions() { if (sgBox) sgBox.hidden = true; }
  function showSuggestions(list, q) {
    if (!sgBox) return;
    if (!q) { hideSuggestions(); return; }
    if (!list.length) {
      sgBox.innerHTML = '<div class="sg-empty">No matching products. Try a different word.</div>';
      sgBox.hidden = false;
      return;
    }
    sgBox.innerHTML = list.slice(0, 6).map(function (p) {
      return '<a class="sg-item" href="product.html?id=' + p.id + '">' + JU.escapeHtml(p.name) + '</a>';
    }).join("");
    sgBox.hidden = false;
  }
  function scheduleSuggestions() {
    if (sgTimer) clearTimeout(sgTimer);
    sgTimer = setTimeout(async function () {
      var q = $("search-input").value.trim();
      if (q.length < 2) { hideSuggestions(); return; }
      try {
        var data = await JU.api("/api/products?q=" + encodeURIComponent(q));
        var list = Array.isArray(data) ? data : (data && data.items) || [];
        showSuggestions(list, q);
      } catch (e) { hideSuggestions(); }
    }, 250);
  }
  if (sgBox) {
    $("search-input").addEventListener("input", scheduleSuggestions);
    $("search-input").addEventListener("focus", function () { if ($("search-input").value.trim().length >= 2) scheduleSuggestions(); });
    document.addEventListener("click", function (e) {
      if (!sgBox.contains(e.target) && e.target !== $("search-input")) hideSuggestions();
    });
    $("search-input").addEventListener("keydown", function (e) {
      if (e.key === "Escape") hideSuggestions();
    });
  }

  $("search-btn").addEventListener("click", doSearch);
  $("sort-select").addEventListener("change", function () { state.sort = $("sort-select").value; loadProducts(); });
  $("in-stock-only").addEventListener("change", function () { state.inStock = $("in-stock-only").checked; loadProducts(); });
  $("search-input").addEventListener("input", function () {
    scheduleSearch();
  });
  $("search-input").addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      doSearch();
    }
  });

  // Pre-fill search from URL (?q=...)
  var initialQ = JU.qs("q");
  if (initialQ) $("search-input").value = initialQ;
  state.q = initialQ || "";
  var initialCat = JU.qs("category");
  if (initialCat) {
    state.category = initialCat;
  }

  function renderFeatured(list) {
    var grid = $("featured-grid");
    var sec = $("featured-section");
    if (!grid || !sec) return;
    var picks = list.filter(function (p) { return p.featured || p.best_seller || p.new_arrival; });
    if (!picks.length) picks = list.slice(0, 4);
    if (!picks.length) { sec.hidden = true; return; }
    sec.hidden = false;
    grid.innerHTML = picks.map(function (p) {
      var active = p.variants.filter(function (v) { return v.active; });
      var v = active[0];
      var off = v && v.mrp > v.price ? Math.round(((v.mrp - v.price) / v.mrp) * 100) : 0;
      return (
        '<a class="product-card" href="product.html?id=' + p.id + '">' +
        '<div class="card-img"><img onerror="JU.onImgError(this)" src="' + JU.escapeHtml(p.image) + '" alt="' + JU.escapeHtml(p.name) + '" loading="lazy" decoding="async" width="400" height="400"></div>' +
        '<div class="card-body">' +
        (p.category ? '<span class="card-cat">' + JU.escapeHtml(p.category.name) + '</span>' : "") +
        (p.new_arrival ? '<span class="off-badge" style="background:#7c3aed">NEW</span> ' : "") +
        (p.best_seller ? '<span class="off-badge" style="background:#ea580c">BEST SELLER</span> ' : "") +
        '<span class="card-name">' + JU.escapeHtml(p.name) + '</span>' +
        '<div class="card-price"><span class="price">' + JU.money(p.price) + '</span>' +
        (p.mrp > p.price ? '<span class="mrp">' + JU.money(p.mrp) + '</span>' : "") +
        (off ? '<span class="off-badge">' + off + "% OFF</span>" : "") +
        "</div></div></a>"
      );
    }).join("");
  }
  JU.refreshHeader();
  loadCategories().then(function () {
    loadProducts();
    JU.api("/api/products").then(renderFeatured).catch(function () {});
  });
})();

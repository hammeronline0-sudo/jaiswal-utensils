(function () {
  var $ = function (id) { return document.getElementById(id); };
  var state = { q: "", category: "", products: [], categories: [] };

  function discountPct(p) {
    if (!p.mrp || p.mrp <= p.price) return 0;
    return Math.round(((p.mrp - p.price) / p.mrp) * 100);
  }

  async function loadConfigAndHero() {
    try {
      var cfg = await JU.getConfig();
      var products = await JU.api("/api/products");
      state.products = products;
      if (!products.length) {
        $("hero").hidden = true;
        return;
      }
      var p = products[0];
      var v = p.variants.filter(function (x) { return x.active; })[0] || p.variants[0];
      var off = discountPct({ price: v.price, mrp: v.mrp });
      $("hero").hidden = false;
      $("hero").setAttribute("data-product", p.id);
      $("hero-info").innerHTML =
        '<span class="tag">' + (v.in_stock ? "Available now" : "Out of stock") + '</span>' +
        '<h1>' + JU.escapeHtml(p.name) + '</h1>' +
        '<p class="desc">' + JU.escapeHtml(p.description) + '</p>' +
        '<div class="price-row"><span class="price">' + JU.money(v.price) + '</span>' +
        (v.mrp > v.price ? '<span class="mrp">' + JU.money(v.mrp) + '</span><span class="off-badge">' + off + '% OFF</span>' : "") +
        '</div>' +
        '<p class="price-note">' + (v.mrp > v.price ? '<span class="save">You save ' + JU.money(v.mrp - v.price) + '.</span> ' : "") +
        JU.escapeHtml(v.label) + '. Home delivery charge: ' + JU.money(p.delivery_charge) + '.</p>' +
        '<div class="btn-row">' +
        '<button class="btn" type="button" id="hero-add"' + (v.in_stock ? "" : " disabled") + '>' + (v.in_stock ? "Add to cart" : "Out of stock") + '</button>' +
        '<a class="btn secondary" href="product.html?id=' + p.id + '">View details</a>' +
        '</div>' +
        '<p class="trust"><strong>' + (p.cod_allowed ? "Cash on Delivery available" : "Online payment only") + '</strong>' +
        (p.cod_allowed ? " up to " + JU.money(cfg.codLimit) + ". Pay when the bottle reaches you." : ". Pay online to place the order.") + '</p>';

      $("hero-add").addEventListener("click", async function () {
        var btn = this;
        btn.disabled = true;
        try {
          await JU.api("/api/cart/items", { method: "POST", body: { variant_id: v.id, qty: Math.min(v.stock == null ? 10 : Math.max(1, v.stock), 10) } });
          await JU.refreshHeader();
          location.href = "cart.html";
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });

      Array.prototype.forEach.call(document.querySelectorAll("#hero-thumbs .thumb"), function (btn) {
        btn.addEventListener("click", function () {
          $("main-photo").src = btn.getAttribute("data-src");
          Array.prototype.forEach.call(document.querySelectorAll("#hero-thumbs .thumb"), function (b) { b.classList.remove("active"); });
          btn.classList.add("active");
        });
      });

      // Hide the video and features blocks only if the real featured product is missing.
      $("hero-wrap").hidden = false;
    } catch (e) {
      $("hero").hidden = true;
    }
  }

  async function loadCategories() {
    try {
      state.categories = await JU.api("/api/categories");
    } catch (e) {
      state.categories = [];
    }
    renderChips();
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

  async function loadProducts() {
    var status = $("shop-status");
    status.hidden = false;
    status.textContent = "Loading products...";
    try {
      var params = new URLSearchParams();
      if (state.q) params.set("q", state.q);
      if (state.category) params.set("category", state.category);
      var list = await JU.api("/api/products" + (params.toString() ? "?" + params.toString() : ""));
      renderProducts(list);
      status.textContent = list.length ? "" : "No products found" + (state.q ? ' for "' + state.q + '"' : "") + ".";
      status.hidden = list.length > 0;
    } catch (e) {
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
        return (
          '<a class="product-card" href="product.html?id=' + p.id + '">' +
          '<div class="card-img"><img src="' + JU.escapeHtml(p.image) + '" alt="' + JU.escapeHtml(p.name) + '" loading="lazy"></div>' +
          '<div class="card-body">' +
          (p.category ? '<span class="card-cat">' + JU.escapeHtml(p.category.name) + '</span>' : "") +
          '<span class="card-name">' + JU.escapeHtml(p.name) + '</span>' +
          '<div class="card-price"><span class="price">' + JU.money(p.price) + '</span>' +
          (p.mrp > p.price ? '<span class="mrp">' + JU.money(p.mrp) + '</span>' : "") +
          (off ? '<span class="off-badge">' + off + "% OFF</span>" : "") +
          "</div>" +
          (p.rating && p.rating.count ? '<span class="card-rating">★ ' + JU.escapeHtml(p.rating.average) + ' (' + p.rating.count + ')</span>' : '') +
          '<span class="card-cod">' + (inStock ? (p.cod_allowed ? "Cash on Delivery available" : "Online payment only") : "Out of stock") + "</span>" +
          "</div></a>"
        );
      })
      .join("");
  }

  function doSearch() {
    state.q = $("search-input").value.trim();
    loadProducts();
  }

  $("search-btn").addEventListener("click", doSearch);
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

  JU.refreshHeader();
  loadConfigAndHero();
  loadCategories().then(loadProducts);
})();

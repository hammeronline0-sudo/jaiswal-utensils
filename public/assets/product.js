(function () {
  var $ = function (id) { return document.getElementById(id); };
  var product = null;
  var cfg = null;
  var selectedVariantId = null;

  function selectedVariant() {
    return product.variants.filter(function (v) { return v.id === selectedVariantId; })[0] || product.variants[0];
  }

  function renderInfo() {
    var p = product;
    var v = selectedVariant();
    var off = v.mrp > v.price ? Math.round(((v.mrp - v.price) / v.mrp) * 100) : 0;
    var stockText = v.stock === null ? "" : v.stock > 0 ? "Only " + v.stock + " pieces left" : "Out of stock";
    $("crumb").textContent = p.name;
    document.title = p.name + " | Jaiswal Utensils, Maharajganj";

    var variantsHtml = "";
    if (p.variants.length > 1) {
      variantsHtml =
        '<div class="field"><label>Size / option</label><div class="chips" style="justify-content:flex-start">' +
        p.variants
          .filter(function (x) { return x.active; })
          .map(function (x) {
            return '<button type="button" class="chip' + (x.id === selectedVariantId ? " active" : "") + '" data-variant="' + x.id + '"' + (x.in_stock ? "" : " disabled") + '>' + JU.escapeHtml(x.label) + " - " + JU.money(x.price) + "</button>";
          })
          .join("") +
        "</div></div>";
    }

    $("info").innerHTML =
      (p.category ? '<span class="tag">' + JU.escapeHtml(p.category.name) + '</span>' : "") +
      '<h1>' + JU.escapeHtml(p.name) + '</h1>' +
      (p.rating && p.rating.count ? '<p class="card-rating">★ ' + JU.escapeHtml(p.rating.average) + ' / 5 (' + p.rating.count + ' reviews)</p>' : '') +
      '<p class="desc">' + JU.escapeHtml(p.description) + '</p>' +
      (function () {
        var specs = [];
        if (p.brand) specs.push(['Brand', p.brand]);
        if (p.model) specs.push(['Model', p.model]);
        if (p.material) specs.push(['Material', p.material]);
        if (p.capacity) specs.push(['Capacity', p.capacity]);
        if (p.colour) specs.push(['Colour', p.colour]);
        if (p.weight) specs.push(['Weight', p.weight]);
        if (p.sku) specs.push(['SKU', p.sku]);
        if (p.specifications) specs.push(['Specifications', p.specifications]);
        if (!specs.length) return '';
        return '<div class="specs-block" style="margin:var(--space-4,16px) 0;"><h4 style="color:var(--brand);margin-bottom:8px;font-size:0.95rem;">Product details</h4><dl class="kv">' +
          specs.map(function (s) { return '<dt>' + JU.escapeHtml(s[0]) + '</dt><dd>' + JU.escapeHtml(s[1]) + '</dd>'; }).join('') +
          '</dl></div>';
      })() +
      (p.video_url ? '<div class="mt"><video controls style="width:100%;max-height:320px;border-radius:8px"><source src="' + JU.escapeHtml(p.video_url) + '"></video></div>' : '') +
      (p.audio_url ? '<div class="mt"><audio controls style="width:100%"><source src="' + JU.escapeHtml(p.audio_url) + '"></audio></div>' : '') +
      '<div class="price-row"><span class="price">' + JU.money(v.price) + '</span>' +
      (v.mrp > v.price ? '<span class="mrp">' + JU.money(v.mrp) + '</span><span class="off-badge">' + off + '% OFF</span>' : "") +
      "</div>" +
      (v.stock !== null && v.stock > 0 ? '<p class="stock-alert">🔥 Hurry! Only ' + v.stock + ' pieces left</p>' : '') +
      '<p class="price-note">' +
      (v.mrp > v.price ? '<span class="save">You save ' + JU.money(v.mrp - v.price) + '.</span> ' : "") +
      JU.escapeHtml(v.label) + ". Home delivery charge: " + JU.money(p.delivery_charge) + "." +
      (stockText ? " <strong>" + JU.escapeHtml(stockText) + ".</strong>" : "") +
      "</p>" +
      variantsHtml +
      '<div class="field" style="max-width:160px"><label for="qty">Quantity</label>' +
      '<select id="qty"' + (v.in_stock ? "" : " disabled") + ">" +
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
        .filter(function (n) { return v.stock === null || n <= v.stock; })
        .map(function (n) { return '<option value="' + n + '">' + n + "</option>"; })
        .join("") +
      "</select></div>" +
      '<div class="btn-row">' +
      '<button class="btn" type="button" id="add-to-cart"' + (v.in_stock ? "" : " disabled") + ">" + (v.in_stock ? "Add to cart" : "Out of stock") + "</button>" +
      '<button class="btn secondary" type="button" id="buy-now"' + (v.in_stock ? "" : " disabled") + '>Buy now</button>' +
      '<button class="btn ghost small" type="button" id="share-btn">Share</button>' +
      "</div>" +
      '<p class="trust">' +
      (p.cod_allowed
        ? "<strong>Cash on Delivery available</strong> when the order total is up to " + JU.money(cfg.codLimit) + "."
        : "<strong>Online payment only.</strong> Cash on Delivery is not allowed for this product.") +
      (cfg.online.razorpay || cfg.online.upiQr ? " Online payment is also available." : "") +
      " Easy returns on damaged or defective items." +
      "</p>" +
      '<p class="trust"><a class="link" href="contact.html">Need help? Contact us</a></p>';

    Array.prototype.forEach.call(document.querySelectorAll("[data-variant]"), function (btn) {
      btn.addEventListener("click", function () {
        selectedVariantId = Number(btn.getAttribute("data-variant"));
        renderInfo();
      });
    });

    var addBtn = $("add-to-cart");
    if (addBtn) {
      addBtn.addEventListener("click", function () { addToCart(false); });
    }
    var buyBtn = $("buy-now");
    if (buyBtn) {
      buyBtn.addEventListener("click", function () { addToCart(true); });
    }
    // Sticky buy bar on mobile
    var sticky = document.getElementById('sticky-buy');
    if (!sticky) {
      sticky = document.createElement('div');
      sticky.id = 'sticky-buy';
      sticky.className = 'sticky-buy-bar';
      document.body.appendChild(sticky);
    }
    sticky.innerHTML = '<span class="sticky-price">' + JU.money(v.price) + '</span>' +
      '<button class="btn" type="button" id="sticky-add"' + (v.in_stock ? '' : ' disabled') + '>' + (v.in_stock ? 'Add to cart' : 'Out of stock') + '</button>';
    var stickyAdd = document.getElementById('sticky-add');
    if (stickyAdd) stickyAdd.addEventListener('click', function () { addToCart(false); });
    if (v.in_stock) document.body.classList.add('sticky-active');
    else document.body.classList.remove('sticky-active');

    var shareBtn = $("share-btn");
    if (shareBtn) {
      shareBtn.addEventListener("click", function () {
        var url = location.href;
        if (navigator.share) {
          navigator.share({ title: document.title, url: url }).catch(function () {});
        } else {
          navigator.clipboard.writeText(url).then(function () { shareBtn.textContent = "Link copied"; setTimeout(function () { shareBtn.textContent = "Share"; }, 1400); }).catch(function () { prompt("Copy this link:", url); });
        }
      });
    }
  }

  async function addToCart(goToCart) {
    var v = selectedVariant();
    var qty = Number($("qty").value || 1);
    var btns = [$("add-to-cart"), $("buy-now")];
    btns.forEach(function (b) { if (b) b.disabled = true; });
    try {
      await JU.api("/api/cart/items", { method: "POST", body: { variant_id: v.id, qty: qty, buy_now: goToCart } });
      await JU.refreshHeader();
      if (goToCart) location.href = "checkout.html";
      else {
        var btn = $("add-to-cart");
        if (btn) {
          btn.textContent = "Added to cart";
          setTimeout(function () { btn.textContent = "Add to cart"; btn.disabled = false; }, 1400);
        }
        if ($("buy-now")) $("buy-now").disabled = false;
      }
    } catch (err) {
      alert(err.message);
      btns.forEach(function (b) { if (b) b.disabled = false; });
    }
  }

  function renderGallery(p) {
    var images = p.images && p.images.length ? p.images : [p.image];
    $("main-photo").src = images[0];
    $("main-photo").alt = p.name;
    $("main-photo").style.cursor = 'zoom-in';
    $("main-photo").addEventListener('click', function () { openLightbox($("main-photo").src, p.name); });
    $("thumbs").innerHTML = images
      .map(function (src, i) {
        return '<button class="thumb' + (i === 0 ? " active" : "") + '" type="button" data-src="' + JU.escapeHtml(src) + '"><img onerror="JU.onImgError(this)" src="' + JU.escapeHtml(src) + '" alt="' + JU.escapeHtml(p.name) + '"></button>';
      })
      .join("");
    Array.prototype.forEach.call($("thumbs").querySelectorAll(".thumb"), function (btn) {
      btn.addEventListener("click", function () {
        $("main-photo").src = btn.getAttribute("data-src");
        Array.prototype.forEach.call($("thumbs").querySelectorAll(".thumb"), function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
      });
    });
  }

  function openLightbox(src, alt) {
    var lb = document.getElementById('img-lightbox');
    if (!lb) {
      lb = document.createElement('div');
      lb.id = 'img-lightbox';
      lb.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.85);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;cursor:zoom-out;';
      lb.innerHTML = '<img style="max-width:90vw;max-height:90vh;object-fit:contain;border-radius:8px;" alt="">';
      lb.addEventListener('click', function () { lb.style.display = 'none'; });
      document.body.appendChild(lb);
    }
    lb.querySelector('img').src = src;
    lb.querySelector('img').alt = alt || '';
    lb.style.display = 'flex';
  }

  async function loadReviews() {
    try {
      var reviews = await JU.api("/api/products/" + encodeURIComponent(product.id) + "/reviews");
      var sec = $("reviews-section");
      if (!sec) return;
      var html = '<h3 class="form-title">Customer reviews</h3>';
      if (!reviews.length) {
        html += '<p class="muted small">No reviews yet. Be the first to review after your purchase.</p>';
      } else {
        html += reviews.map(function (r) {
          return '<div class="review-card" style="border-bottom:1px solid #e5e7eb;padding:10px 0">' +
            '<div><strong>' + JU.escapeHtml(r.customer_name || "Customer") + '</strong> ' +
            '<span style="color:#b45309">' + '★'.repeat(r.rating) + '</span>' +
            (r.verified_purchase ? ' <span class="muted small">(verified purchase)</span>' : '') +
            '<span class="muted small" style="float:right">' + JU.escapeHtml(r.created_at) + '</span></div>' +
            (r.text ? '<p class="small mt">' + JU.escapeHtml(r.text) + '</p>' : '') +
            (r.photo_url ? '<div class="mt"><img onerror="JU.onImgError(this)" src="' + JU.escapeHtml(r.photo_url) + '" style="max-width:120px;border-radius:6px"></div>' : '') +
            '</div>';
        }).join("");
      }
      // review form
      try {
        var me = await JU.api("/api/auth/me");
        if (me.customer) {
          var elig = await JU.api("/api/reviews/eligibility?product_id=" + encodeURIComponent(product.id));
          if (elig.can_review) {
            html += '<div class="mt"><h4>Write a review</h4>' +
              '<div class="field"><label>Rating</label><select id="rev-rating"><option value="5">5 - Excellent</option><option value="4">4 - Good</option><option value="3">3 - Average</option><option value="2">2 - Poor</option><option value="1">1 - Bad</option></select></div>' +
              '<div class="field"><label>Your review</label><textarea id="rev-text" rows="3"></textarea></div>' +
              '<div class="field"><label>Photo URL (optional)</label><input id="rev-photo" placeholder="/uploads/... or https://"></div>' +
              '<button class="btn small" id="rev-submit">Submit review</button><div class="form-msg" id="rev-msg"></div></div>';
          }
        } else {
          html += '<p class="muted small mt">Log in to write a review after purchase.</p>';
        }
      } catch (e) {}
      sec.innerHTML = html;
      sec.hidden = false;
      var btn = $("rev-submit");
      if (btn) {
        btn.addEventListener("click", async function () {
          try {
            var res = await JU.api("/api/products/" + encodeURIComponent(product.id) + "/reviews", { method: "POST", body: {
              rating: Number($("rev-rating").value),
              text: $("rev-text").value.trim(),
              photo_url: $("rev-photo").value.trim(),
            } });
            JU.showMsg($("rev-msg"), res.message, true);
            btn.disabled = true;
          } catch (e) { JU.showMsg($("rev-msg"), e.message, false); }
        });
      }
    } catch (e) {}
  }

  function injectProductSchema(p, cfg) {
    try {
      var v = selectedVariant();
      var offer = {
        '@type': 'Offer',
        priceCurrency: 'INR',
        price: v.price,
        availability: v.in_stock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        url: location.href,
      };
      var schema = {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: p.name,
        description: p.description || '',
        image: (p.images && p.images.length) ? p.images : [p.image],
        sku: p.sku || undefined,
        brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
        offers: offer,
      };
      if (p.rating && p.rating.count) {
        schema.aggregateRating = {
          '@type': 'AggregateRating',
          ratingValue: p.rating.average,
          reviewCount: p.rating.count,
        };
      }
      // remove undefined
      Object.keys(schema).forEach(function (k) { if (schema[k] === undefined) delete schema[k]; });
      var script = document.createElement('script');
      script.type = 'application/ld+json';
      script.textContent = JSON.stringify(schema);
      document.head.appendChild(script);
    } catch (e) {}
  }

  async function init() {
    JU.refreshHeader();
    var id = JU.qs("id");
    if (!id) {
      $("loading").hidden = true;
      $("error-box").hidden = false;
      $("error-box").innerHTML = 'No product selected. <a href="/#shop">Go to the shop</a>.';
      return;
    }
    try {
      cfg = await JU.getConfig();
      product = await JU.api("/api/products/" + encodeURIComponent(id));
      product.variants = product.variants.filter(function (v) { return v.active; });
      if (!product.variants.length) throw new Error("This product is not available right now.");
      selectedVariantId = product.variants[0].id;
      $("loading").hidden = true;
      $("product").hidden = false;
      renderGallery(product);
      renderInfo();
      injectProductSchema(product, cfg);
      loadReviews();
      loadRelated(product);
    } catch (e) {
      $("loading").hidden = true;
      $("error-box").hidden = false;
      $("error-box").innerHTML = JU.escapeHtml(e.message) + ' <a href="/#shop">Back to shop</a>';
    }
  }

  async function loadRelated(p) {
    var sec = $("related-section");
    var grid = $("related-grid");
    if (!sec || !grid || !p.category || !p.category.slug) return;
    try {
      var list = await JU.api("/api/products?category=" + encodeURIComponent(p.category.slug));
      var picks = list.filter(function (x) { return x.id !== p.id; }).slice(0, 4);
      if (!picks.length) return;
      grid.innerHTML = picks.map(function (q) {
        var active = q.variants.filter(function (v) { return v.active; });
        var v = active[0];
        var off = v && v.mrp > v.price ? Math.round(((v.mrp - v.price) / v.mrp) * 100) : 0;
        return (
          '<a class="product-card" href="product.html?id=' + q.id + '">' +
          '<div class="card-img"><img onerror="JU.onImgError(this)" src="' + JU.escapeHtml(q.image) + '" alt="' + JU.escapeHtml(q.name) + '" loading="lazy"></div>' +
          '<div class="card-body">' +
          (q.category ? '<span class="card-cat">' + JU.escapeHtml(q.category.name) + '</span>' : "") +
          '<span class="card-name">' + JU.escapeHtml(q.name) + '</span>' +
          '<div class="card-price"><span class="price">' + JU.money(q.price) + '</span>' +
          (q.mrp > q.price ? '<span class="mrp">' + JU.money(q.mrp) + '</span>' : "") +
          (off ? '<span class="off-badge">' + off + "% OFF</span>" : "") +
          "</div></div></a>"
        );
      }).join("");
      sec.hidden = false;
    } catch (e) {}
  }

  init();
})();

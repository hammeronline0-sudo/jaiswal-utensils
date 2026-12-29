(function () {
  var $ = function (id) { return document.getElementById(id); };
  JU.refreshHeader();
  $("s-phone").addEventListener("input", function () { this.value = this.value.replace(/[^0-9]/g, ""); });
  $("support-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var btn = $("s-submit");
    btn.disabled = true;
    btn.textContent = "Sending...";
    try {
      var res = await JU.api("/api/support", { method: "POST", body: {
        name: $("s-name").value.trim(),
        phone: $("s-phone").value.trim(),
        email: $("s-email").value.trim(),
        order_no: $("s-order").value.trim(),
        category: $("s-cat").value,
        message: $("s-msg").value.trim(),
      } });
      JU.showMsg($("s-msgout"), "Message sent. Reference: " + res.ref_no + ". We will contact you soon.", true);
      $("support-form").reset();
    } catch (err) {
      JU.showMsg($("s-msgout"), err.message, false);
    } finally {
      btn.disabled = false;
      btn.textContent = "Send message";
    }
  });
})();

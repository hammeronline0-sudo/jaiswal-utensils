(function () {
  var $ = function (id) { return document.getElementById(id); };
  JU.refreshHeader();
  $(\"w-phone\").addEventListener(\"input\", function () { this.value = this.value.replace(/[^0-9]/g, \"\"); });
  $(\"wholesale-form\").addEventListener(\"submit\", async function (e) {
    e.preventDefault();
    var btn = $(\"w-submit\");
    btn.disabled = true;
    btn.textContent = \"Sending...\";
    var name = $(\"w-name\").value.trim();
    var phone = $(\"w-phone\").value.trim();
    var email = $(\"w-email\").value.trim();
    var business = $(\"w-business\").value.trim();
    var products = $(\"w-products\").value.trim();
    var qty = $(\"w-qty\").value.trim();
    var location = $(\"w-location\").value.trim();
    var extra = $(\"w-msg\").value.trim();
    if (name.length < 2) { JU.showMsg($(\"w-msgout\"), \"Please enter your name.\", false); btn.disabled=false; btn.textContent=\"Send enquiry\"; return; }
    if (!JU.validPhone(phone)) { JU.showMsg($(\"w-msgout\"), \"Please enter a 10 digit mobile number.\", false); btn.disabled=false; btn.textContent=\"Send enquiry\"; return; }
    if (products.length < 5) { JU.showMsg($(\"w-msgout\"), \"Please describe the products you need.\", false); btn.disabled=false; btn.textContent=\"Send enquiry\"; return; }
    var message = \"Products: \" + products +
      (qty ? \"\\nApprox quantity: \" + qty : \"\") +
      (location ? \"\\nDelivery location: \" + location : \"\") +
      (business ? \"\\nBusiness: \" + business : \"\") +
      (extra ? \"\\nAdditional details: \" + extra : \"\");
    try {
      var res = await JU.api(\"/api/support\", { method: \"POST\", body: {
        name: name, phone: phone, email: email, category: \"Wholesale enquiry\", message: message,
      } });
      JU.showMsg($(\"w-msgout\"), \"Enquiry sent. Reference: \" + res.ref_no + \". We will contact you soon.\", true);
      $(\"wholesale-form\").reset();
    } catch (err) {
      JU.showMsg($(\"w-msgout\"), err.message, false);
    } finally {
      btn.disabled = false;
      btn.textContent = \"Send enquiry\";
    }
  });
})();
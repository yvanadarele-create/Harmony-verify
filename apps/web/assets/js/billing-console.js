/**
 * The billing console.
 *
 * An operator surface: the catalogue, the prices, the transactions across every
 * organization, and customers' entitlements. It follows the same three rules as
 * the workspace, because breaking any of them would make an interface that
 * decides what people are charged into a lie:
 *
 *   1. Every number on screen comes from the API. Nothing is computed here,
 *      nothing is cached across a reload, and there is no sample data to fall
 *      back to. If the backend cannot be reached the page says so, with the
 *      real error.
 *   2. Nothing claims a change has been made until the API has accepted it and
 *      returned the new value. A price field shows what the server now holds,
 *      not what was typed into it.
 *   3. The page does not decide who may use it. It asks
 *      /v1/admin/billing/whoami and renders accordingly — and every endpoint
 *      behind it answers 403 on its own regardless, so hiding a button is a
 *      courtesy and never the control.
 *
 * Written in the same plain ES5 style as the rest of apps/web: no build step,
 * no framework, no dependencies.
 */
(function () {
  "use strict";

  var API = window.HarmonyAPI;
  var panels = document.getElementById("panels");
  if (!panels || !API) return;

  var state = {
    admin: null,      // null until whoami answers
    section: "catalogue",
    products: [],
    error: null,
  };

  /* --- rendering helpers ------------------------------------------------ */

  /** Everything user- or API-supplied goes through this before reaching HTML. */
  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function money(cents, currency) {
    if (cents === null || cents === undefined) return "—";
    return (cents / 100).toFixed(2) + " " + esc(currency || "USD");
  }

  function badge(availability) {
    var label = { available: "on sale", unavailable: "not for sale",
                  "enterprise-only": "by agreement" }[availability] || availability;
    return '<span class="hv-pill hv-pill--' + esc(availability) + '">' + esc(label) + "</span>";
  }

  function fail(err) {
    // The real code and message, never a generic apology: an operator needs to
    // know whether a change was refused or merely failed to send.
    return '<p class="hv-error" role="alert"><b>' + esc(err.code || "error") + "</b> — "
      + esc(err.message || "The request failed.") + "</p>";
  }

  /* --- sections --------------------------------------------------------- */

  function renderCatalogue() {
    var byService = {};
    state.products.forEach(function (p) {
      (byService[p.service] = byService[p.service] || []).push(p);
    });

    var names = {
      "harmony-evaluation": "Harmony Verify — healthcare AI evaluation",
      adam: "Adam — AI content verification",
      "agent-services": "AI Agent Services",
    };

    var html = "<h1 class=\"hv-h\">Catalogue</h1>"
      + '<p class="hv-note">Prices live in the database. Changing one here takes effect for new '
      + "checkouts immediately and needs no deployment. A checkout already opened keeps the "
      + "amount it was authorized at.</p>";

    Object.keys(names).forEach(function (service) {
      var rows = byService[service] || [];
      html += '<section class="hv-panel"><h2 class="hv-h2">' + esc(names[service]) + "</h2>";
      if (rows.length === 0) {
        html += '<p class="hv-note">Nothing in the catalogue for this service.</p></section>';
        return;
      }
      html += '<table class="hv-table"><thead><tr>'
        + "<th>Product</th><th>Model</th><th>Price</th><th>Includes</th><th>Status</th><th></th>"
        + "</tr></thead><tbody>";

      rows.forEach(function (p) {
        var includes = p.usageLimits
          ? esc(p.usageLimits.includedUnits) + " " + esc(p.usageLimits.unit)
          : "—";
        html += "<tr>"
          + "<td><b>" + esc(p.name) + "</b><br><code>" + esc(p.productKey) + "</code></td>"
          + "<td>" + esc(p.pricingModel)
          + (p.billingInterval ? " / " + esc(p.billingInterval) : "") + "</td>"
          + "<td>" + money(p.amountCents, p.currency) + "</td>"
          + "<td>" + includes + "</td>"
          + "<td>" + badge(p.availability)
          + (p.unavailableReason
              ? '<br><span class="hv-small">' + esc(p.unavailableReason) + "</span>"
              : "")
          + "</td>"
          + '<td><button class="hv-btn hv-btn--sm" data-edit="' + esc(p.productKey)
          + '">Change</button></td>'
          + "</tr>";
      });
      html += "</tbody></table></section>";
    });

    return html;
  }

  function renderEditor(product) {
    var quoteOnly = product.pricingModel === "enterprise-quote";
    return '<section class="hv-panel" id="editor">'
      + "<h2 class=\"hv-h2\">" + esc(product.name) + "</h2>"
      + "<p class=\"hv-note\"><code>" + esc(product.productKey) + "</code> · "
      + esc(product.service) + " · " + esc(product.pricingModel) + "</p>"
      + (quoteOnly
          ? '<p class="hv-note">An enterprise product is priced per agreement and has no list '
            + "price to set. Giving it one would make it checkout-able at a number nobody agreed "
            + "to, so the API refuses it.</p>"
          : '<div class="hv-field"><label for="price">Price, in cents</label>'
            + '<input id="price" type="number" min="0" step="1" value="'
            + esc(product.amountCents) + '"></div>'
            + '<div class="hv-field"><label for="price-reason">Why this is changing</label>'
            + '<input id="price-reason" type="text" maxlength="300" '
            + 'placeholder="Recorded with the change, and shown in the price history"></div>'
            + '<button class="hv-btn hv-btn--ink" id="save-price">Change the price</button>')
      + '<hr class="hv-rule">'
      + '<div class="hv-field"><label for="availability">Availability</label>'
      + '<select id="availability">'
      + '<option value="available"' + (product.availability === "available" ? " selected" : "") + ">On sale</option>"
      + '<option value="unavailable"' + (product.availability === "unavailable" ? " selected" : "") + ">Not for sale</option>"
      + '<option value="enterprise-only"' + (product.availability === "enterprise-only" ? " selected" : "") + ">By agreement only</option>"
      + "</select></div>"
      + '<div class="hv-field"><label for="avail-reason">Reason, if not on sale</label>'
      + '<input id="avail-reason" type="text" maxlength="500" value="'
      + esc(product.unavailableReason || "") + '" '
      + 'placeholder="Customers are shown this in place of the price"></div>'
      + '<button class="hv-btn" id="save-availability">Change availability</button>'
      + '<p class="hv-small">Activating an Adam modality that has no detector is refused. The '
      + "price can stay configured; the sale cannot open until the detector exists.</p>"
      + '<div id="editor-result" aria-live="polite"></div>'
      + '<p><button class="hv-btn hv-btn--ghost" id="close-editor">Close</button></p>'
      + "</section>";
  }

  function renderTransactions(rows) {
    if (rows.length === 0) {
      return '<h1 class="hv-h">Transactions</h1>'
        + '<p class="hv-note">No payments recorded yet.</p>';
    }
    var html = '<h1 class="hv-h">Transactions</h1>'
      + '<p class="hv-note">Every payment as Paystack confirmed it. A row marked unverified '
      + "cannot be a success: the database refuses to record one.</p>"
      + '<table class="hv-table"><thead><tr>'
      + "<th>When</th><th>Organization</th><th>Product</th><th>Amount</th><th>Status</th>"
      + "<th>Verified</th><th>Via</th><th>Reference</th>"
      + "</tr></thead><tbody>";
    rows.forEach(function (t) {
      html += "<tr>"
        + "<td>" + esc((t.createdAt || "").slice(0, 16).replace("T", " ")) + "</td>"
        + "<td>" + esc(t.organizationSlug) + "</td>"
        + "<td><code>" + esc(t.productKey) + "</code></td>"
        + "<td>" + money(t.amountCents, t.currency) + "</td>"
        + "<td>" + esc(t.status) + "</td>"
        + "<td>" + (t.verifiedWithProvider ? "yes" : "<b>no</b>") + "</td>"
        + "<td>" + esc(t.recordedVia) + "</td>"
        + "<td><code>" + esc(t.reference) + "</code></td>"
        + "</tr>";
    });
    return html + "</tbody></table>";
  }

  function renderEntitlements(rows) {
    if (rows.length === 0) {
      return '<h1 class="hv-h">Entitlements</h1>'
        + '<p class="hv-note">No allowances yet.</p>';
    }
    var html = '<h1 class="hv-h">Entitlements</h1>'
      + '<p class="hv-note">What each customer has bought and how much of it is left. '
      + "Consumption cannot exceed the allowance: the database will not record it.</p>"
      + '<table class="hv-table"><thead><tr>'
      + "<th>Organization</th><th>Product</th><th>Used</th><th>Status</th><th>Key</th>"
      + "<th>Period ends</th><th></th></tr></thead><tbody>";
    rows.forEach(function (e) {
      html += "<tr>"
        + "<td>" + esc(e.organizationSlug) + "</td>"
        + "<td><code>" + esc(e.productKey) + "</code></td>"
        + "<td>" + esc(e.consumedUnits) + " / " + esc(e.includedUnits)
        + " " + esc(e.usageUnit) + "</td>"
        + "<td>" + esc(e.status) + "</td>"
        + "<td>" + (e.apiKeyPrefix ? "<code>" + esc(e.apiKeyPrefix) + "</code>" : "organization") + "</td>"
        + "<td>" + esc(e.periodEnd ? e.periodEnd.slice(0, 10) : "no expiry") + "</td>"
        + '<td><button class="hv-btn hv-btn--sm" data-renew="' + esc(e.id) + '">Renew</button></td>'
        + "</tr>";
    });
    return html + "</tbody></table>"
      + '<p class="hv-small">Renewing starts a new period rather than resetting the counter: what '
      + "was used in the previous period is what a customer asks about, and a reset destroys the "
      + "answer.</p><div id=\"ent-result\" aria-live=\"polite\"></div>";
  }

  function renderAddProduct() {
    return '<h1 class="hv-h">Add a product</h1>'
      + '<p class="hv-note">A product is a row, not a deployment. An enterprise quote must have '
      + "no price and must be \u201Cby agreement only\u201D; everything else needs a price.</p>"
      + '<section class="hv-panel">'
      + field("new-key", "Product key", "text", "adam.image.bulk")
      + field("new-name", "Name", "text", "Adam — bulk image verification")
      + '<div class="hv-field"><label for="new-service">Service</label><select id="new-service">'
      + '<option value="harmony-evaluation">Harmony Verify evaluation</option>'
      + '<option value="adam">Adam</option>'
      + '<option value="agent-services">AI Agent Services</option>'
      + "</select></div>"
      + field("new-item", "Agent or modality it grants (optional)", "text", "image")
      + '<div class="hv-field"><label for="new-model">Pricing model</label><select id="new-model">'
      + '<option value="fixed">Fixed price</option>'
      + '<option value="usage">Usage-based</option>'
      + '<option value="subscription">Subscription</option>'
      + '<option value="enterprise-quote">Enterprise quote</option>'
      + "</select></div>"
      + '<div class="hv-field"><label for="new-billing">Billing type</label><select id="new-billing">'
      + '<option value="one-time">One-time</option>'
      + '<option value="recurring">Recurring</option>'
      + '<option value="metered">Metered</option>'
      + "</select></div>"
      + '<div class="hv-field"><label for="new-interval">Interval, if recurring</label>'
      + '<select id="new-interval"><option value="">none</option>'
      + '<option value="month">month</option><option value="year">year</option></select></div>'
      + field("new-amount", "Price, in cents", "number", "1000")
      + field("new-units", "Units one purchase grants", "number", "1")
      + field("new-unit", "What a unit is called", "text", "verification")
      + field("new-overage", "Cost per unit over the allowance (optional)", "number", "")
      + '<div class="hv-field"><label for="new-availability">Availability</label>'
      + '<select id="new-availability">'
      + '<option value="unavailable">Not for sale yet</option>'
      + '<option value="available">On sale</option>'
      + '<option value="enterprise-only">By agreement only</option>'
      + "</select></div>"
      + field("new-reason", "Reason, if not on sale", "text", "No detector is connected yet")
      + '<button class="hv-btn hv-btn--ink" id="create-product">Add it</button>'
      + '<div id="create-result" aria-live="polite"></div>'
      + "</section>";
  }

  function field(id, label, type, placeholder) {
    return '<div class="hv-field"><label for="' + esc(id) + '">' + esc(label) + "</label>"
      + '<input id="' + esc(id) + '" type="' + esc(type) + '" placeholder="'
      + esc(placeholder) + '"></div>';
  }

  /* --- the shell -------------------------------------------------------- */

  function show(html) {
    panels.innerHTML = html;
  }

  function notAnAdministrator(note) {
    show('<h1 class="hv-h">Billing console</h1>'
      + '<p class="hv-error" role="alert">This account is not a platform administrator, so the '
      + "console has nothing to show it. Owning an organization does not grant this: the "
      + "catalogue sets prices for every customer, so it is not editable by any one of them.</p>"
      + (note ? '<p class="hv-note">' + esc(note) + "</p>" : "")
      + '<p class="hv-note">An administrator is granted at the database by an operator, with '
      + "<code>db:admin:grant &lt;email&gt; \"&lt;why&gt;\"</code>. There is deliberately no "
      + "endpoint that grants it.</p>");
  }

  function load(section) {
    state.section = section;
    document.querySelectorAll("[data-rail]").forEach(function (b) {
      if (b.getAttribute("data-rail") === section) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });

    show('<p class="hv-note">Loading…</p>');

    if (section === "catalogue") {
      API.admin.products().then(function (data) {
        state.products = data.products || [];
        var warnings = data.catalogueWarnings || [];
        show((warnings.length
              ? '<p class="hv-error" role="alert"><b>The catalogue is advertising something Adam '
                + "cannot do.</b><br>" + warnings.map(esc).join("<br>") + "</p>"
              : "")
             + renderCatalogue());
      }, function (err) { show(fail(err)); });
      return;
    }

    if (section === "transactions") {
      API.admin.transactions({ limit: 100 }).then(function (data) {
        show(renderTransactions(data.transactions || []));
      }, function (err) { show(fail(err)); });
      return;
    }

    if (section === "entitlements") {
      API.admin.entitlements({ limit: 100 }).then(function (data) {
        show(renderEntitlements(data.entitlements || []));
      }, function (err) { show(fail(err)); });
      return;
    }

    if (section === "add") {
      show(renderAddProduct());
    }
  }

  /* --- interaction ------------------------------------------------------ */

  function intOrNull(id) {
    var el = document.getElementById(id);
    if (!el || el.value === "") return null;
    var n = parseInt(el.value, 10);
    return isFinite(n) ? n : null;
  }

  function strOrNull(id) {
    var el = document.getElementById(id);
    if (!el) return null;
    var v = el.value.trim();
    return v === "" ? null : v;
  }

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;

    var rail = target.closest ? target.closest("[data-rail]") : null;
    if (rail) {
      load(rail.getAttribute("data-rail"));
      return;
    }

    var editKey = target.getAttribute("data-edit");
    if (editKey) {
      var product = state.products.filter(function (p) { return p.productKey === editKey; })[0];
      if (product) {
        var existing = document.getElementById("editor");
        if (existing) existing.remove();
        panels.insertAdjacentHTML("afterbegin", renderEditor(product));
        document.getElementById("editor").scrollIntoView({ block: "start" });
      }
      return;
    }

    if (target.id === "close-editor") {
      var editor = document.getElementById("editor");
      if (editor) editor.remove();
      return;
    }

    if (target.id === "save-price") {
      var key = document.querySelector("#editor code").textContent;
      var cents = intOrNull("price");
      var reason = strOrNull("price-reason");
      var out = document.getElementById("editor-result");
      if (cents === null || reason === null) {
        out.innerHTML = '<p class="hv-error">A price and a reason are both required. The reason '
          + "is recorded with the change.</p>";
        return;
      }
      target.disabled = true;
      API.admin.setPrice(key, cents, reason).then(function (data) {
        // What the server now holds, not what was typed.
        out.innerHTML = '<p class="hv-ok">Price is now <b>' + money(data.amountCents, "USD")
          + "</b> (was " + money(data.previousCents, "USD") + "). " + esc(data.note || "") + "</p>";
        target.disabled = false;
        load("catalogue");
      }, function (err) {
        out.innerHTML = fail(err);
        target.disabled = false;
      });
      return;
    }

    if (target.id === "save-availability") {
      var pkey = document.querySelector("#editor code").textContent;
      var out2 = document.getElementById("editor-result");
      target.disabled = true;
      API.admin.setAvailability(
        pkey,
        document.getElementById("availability").value,
        strOrNull("avail-reason"),
      ).then(function (data) {
        out2.innerHTML = '<p class="hv-ok">Availability is now <b>'
          + esc(data.availability) + "</b>.</p>";
        target.disabled = false;
        load("catalogue");
      }, function (err) {
        out2.innerHTML = fail(err);
        target.disabled = false;
      });
      return;
    }

    if (target.id === "create-product") {
      var result = document.getElementById("create-result");
      target.disabled = true;
      API.admin.addProduct({
        productKey: strOrNull("new-key"),
        name: strOrNull("new-name"),
        description: null,
        service: document.getElementById("new-service").value,
        serviceItem: strOrNull("new-item"),
        pricingModel: document.getElementById("new-model").value,
        amountCents: intOrNull("new-amount"),
        currency: "USD",
        billingType: document.getElementById("new-billing").value,
        billingInterval: strOrNull("new-interval"),
        availability: document.getElementById("new-availability").value,
        unavailableReason: strOrNull("new-reason"),
        includedUnits: intOrNull("new-units"),
        usageUnit: strOrNull("new-unit"),
        overageCentsPerUnit: intOrNull("new-overage"),
        maxQuantityPerCheckout: null,
      }).then(function (data) {
        result.innerHTML = '<p class="hv-ok">Added <code>' + esc(data.productKey)
          + "</code>. It is in the catalogue now.</p>";
        target.disabled = false;
      }, function (err) {
        result.innerHTML = fail(err);
        target.disabled = false;
      });
      return;
    }

    var renewId = target.getAttribute("data-renew");
    if (renewId) {
      var entOut = document.getElementById("ent-result");
      target.disabled = true;
      API.admin.renewEntitlement(renewId, "renewed from the console").then(function (data) {
        entOut.innerHTML = '<p class="hv-ok">Renewed. The previous period is kept and marked '
          + "expired, so its consumption history survives.</p>";
        target.disabled = false;
        load("entitlements");
      }, function (err) {
        entOut.innerHTML = fail(err);
        target.disabled = false;
      });
    }
  });

  /* --- boot ------------------------------------------------------------- */

  API.admin.whoami().then(function (data) {
    state.admin = data.platformAdministrator === true;
    if (!state.admin) {
      notAnAdministrator(data.note);
      return;
    }
    load("catalogue");
  }, function (err) {
    // Including "not signed in", which is the common case for someone opening
    // this page directly.
    show(fail(err)
      + '<p class="hv-note">Sign in first; this console reads your session.</p>');
  });
})();

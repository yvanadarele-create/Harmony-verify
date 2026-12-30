/**
 * Buying something, from the catalogue to the allowance.
 *
 * Four states in one page, chosen by what the URL and the session say:
 *
 *   the catalogue          what is for sale, with the price the server charges
 *   sign in                because a purchase belongs to an organization
 *   returned from paying   ?reference=... — verified with the provider, never
 *                          believed from the page
 *   what you now hold      the allowance, and the key that spends it
 *
 * The backend for all of this was finished and tested long before this file
 * existed, and nothing called it: `api.js` carried the whole billing client
 * and no page used a line of it, while the workspace told customers that
 * "customer payment collection is not built in the backend". It was built.
 * There was simply no door.
 *
 * Two rules this file follows, both of them the backend's rules rather than
 * its own:
 *
 *   It never sends an amount. A checkout names a product and a quantity; the
 *   price comes from the catalogue row on the server. A page that could name
 *   its own price is a page that can be edited in a browser.
 *
 *   It never decides that a payment succeeded. Returning from the provider is
 *   a navigation, not a payment, so the return path asks our API, which asks
 *   the provider directly, and reports what the provider said.
 */
(function () {
  "use strict";

  var API = window.HarmonyAPI;
  var slot = document.getElementById("buy-view");
  if (!slot || !API) return;

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /**
   * An amount a person reads, in that currency's own convention.
   *
   * Delegated to HarmonyMoney because the ratio is not always 100: the CFA
   * franc has no hundredth, so dividing by 100 would print a price a hundred
   * times smaller than the one about to be charged.
   */
  function money(minor, currency) {
    var text = window.HarmonyMoney ? window.HarmonyMoney.format(minor, currency) : null;
    return text === null ? null : esc(text);
  }

  function note(head, body) {
    return '<div class="note"><p class="note-head">' + esc(head) + "</p><p>" + body + "</p></div>";
  }

  /* --- the catalogue ----------------------------------------------------- */

  /**
   * Where the calls a customer buys actually land.
   *
   * An allowance is either the organization's — any key in it spends from the
   * same balance — or one key's, and `consume_entitlement` enforces the
   * difference in the database: a key-scoped allowance is spendable by that
   * key and nothing else. Agent access is sold per agent, so the page has to
   * offer that choice; without it every top-up was organization-wide and the
   * per-agent model existed only in the API.
   *
   * A key carries the agents it may run (`agentScope`), so choosing a key is
   * how a customer says "these calls are for this agent".
   */
  function keyChooser(product, keys) {
    if (product.service !== "agent-services" || !keys || keys.length === 0) return "";
    var id = "key-" + product.productKey;
    var options = ['<option value="">The whole organization — any key can spend it</option>'];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var scope = k.agentScope && k.agentScope.length
        ? k.agentScope.join(", ")
        : "every agent";
      options.push(
        '<option value="' + esc(k.id) + '">' +
          esc(k.name) + " (" + esc(k.prefix) + ") — " + esc(scope) +
        "</option>",
      );
    }
    return '<div style="margin-top:14px">' +
      '<label class="muted" for="' + esc(id) + '" style="font-size:.9rem;display:block;margin-bottom:.3rem">' +
        "Put these calls on" +
      "</label>" +
      '<select id="' + esc(id) + '" style="padding:.4rem .6rem;max-width:100%">' +
        options.join("") +
      "</select>" +
      '<p class="form-note" style="margin-top:.5rem">Choosing a key ties the calls to that key ' +
        "alone, which is how one agent gets its own balance. You create keys, and choose which " +
        'agents each one may run, in the <a href="/workspace.html">workspace</a>.</p>' +
      "</div>";
  }

  function renderCatalogue(data, keys) {
    var products = data.products || [];
    var payable = data.paymentCollection === "active";

    if (products.length === 0) {
      slot.innerHTML = note("Nothing is for sale yet", "The catalogue is empty on this deployment.");
      return;
    }

    var cards = products.map(function (p) {
      var available = p.availability === "available";
      var enterprise = p.availability === "enterprise-only";
      var price = money(p.amountCents, p.currency);

      var chip = available
        ? '<span class="chip chip--verified">Available</span>'
        : '<span class="chip chip--flagged">' + (enterprise ? "By agreement" : "Not for sale") + "</span>";

      var limits = p.usageLimits || {};
      var included = limits.includedUnits
        ? esc(limits.includedUnits) + " " + esc(limits.unit || "unit") + (limits.includedUnits > 1 ? "s" : "")
        : null;

      // What one unit costs, shown rather than left for the customer to work
      // out. The ladder only means something if the arithmetic is visible:
      // 18,000 a report inside the pilot against 30,000 for one on its own,
      // and the same rate per call on both agent top-ups.
      var perUnit = null;
      if (p.amountCents !== null && limits.includedUnits > 1) {
        perUnit = money(Math.round(p.amountCents / limits.includedUnits), p.currency) +
          " per " + esc(limits.unit || "unit");
      }

      return '<div class="record" data-product="' + esc(p.productKey) + '" style="margin-bottom:18px">' +
        '<div class="record-bar">' + chip +
          '<span class="ref">' + esc(p.service) + "</span></div>" +
        '<div class="record-body">' +
          '<h3 style="margin:0 0 .4rem">' + esc(p.name) + "</h3>" +
          '<dl class="sheet-rows" style="margin:12px 0 0">' +
            '<div class="sheet-row"><dt>Price</dt><dd>' +
              (price === null
                ? (enterprise ? "Priced per agreement" : "No list price")
                : price + (p.billingType === "recurring" ? " per " + esc(p.billingInterval || "month") : "")) +
            "</dd></div>" +
            (included ? '<div class="sheet-row"><dt>Buys you</dt><dd>' + included + "</dd></div>" : "") +
            (perUnit ? '<div class="sheet-row"><dt>Works out at</dt><dd>' + perUnit + "</dd></div>" : "") +
            (p.maxQuantityPerCheckout
              ? '<div class="sheet-row"><dt>Per checkout</dt><dd>up to ' + esc(p.maxQuantityPerCheckout) + "</dd></div>"
              : "") +
          "</dl>" +
          (p.unavailableReason
            ? '<p class="form-note" style="margin-top:14px"><strong>Why you cannot buy this: </strong>' +
              esc(p.unavailableReason) + "</p>"
            : "") +
          (available && payable
            ? '<div class="btn-row" style="margin-top:16px">' +
                '<label class="muted" for="qty-' + esc(p.productKey) + '" style="font-size:.9rem">Quantity</label> ' +
                '<input id="qty-' + esc(p.productKey) + '" type="number" min="1" value="1"' +
                  (p.maxQuantityPerCheckout ? ' max="' + esc(p.maxQuantityPerCheckout) + '"' : "") +
                  ' style="width:6rem;padding:.4rem .6rem"> ' +
                '<button class="btn btn--gold btn--sm" type="button" data-buy="' + esc(p.productKey) + '">Buy</button>' +
              "</div>" + keyChooser(p, keys)
            : enterprise
              ? '<p style="margin-top:16px"><a class="btn btn--ghost btn--sm" href="/contact.html">Talk to us</a></p>'
              : "") +
        "</div></div>";
    }).join("");

    slot.innerHTML =
      (payable
        ? ""
        : note(
            "Payment is not switched on here",
            "The prices below are what the catalogue holds, and this deployment has no payment " +
              "provider configured — so nothing on this page can be bought right now. Nothing is " +
              "hidden from you and nothing is chargeable.",
          ) + '<div style="height:18px"></div>') +
      cards +
      '<p class="field-error" id="buy-err" role="alert"></p>';

    if (!payable) return;

    var buttons = slot.querySelectorAll("[data-buy]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function (e) {
        startCheckout(e.currentTarget.getAttribute("data-buy"), e.currentTarget);
      });
    }
  }

  function startCheckout(productKey, button) {
    var err = document.getElementById("buy-err");
    var field = document.getElementById("qty-" + productKey);
    var quantity = Math.max(1, parseInt((field && field.value) || "1", 10) || 1);
    var target = document.getElementById("key-" + productKey);
    var apiKeyId = target && target.value ? target.value : null;
    err.textContent = "";
    button.disabled = true;
    button.textContent = "Opening…";

    // Still no amount, and now no price either way: the only things the page
    // sends are what, how many, and which key it is for.
    API.checkout(productKey, quantity, apiKeyId ? { apiKeyId: apiKeyId } : null).then(function (res) {
      var url = res.checkout && res.checkout.checkoutUrl;
      if (!url) {
        button.disabled = false;
        button.textContent = "Buy";
        err.textContent = "The checkout opened without a payment link. Nothing was charged.";
        return;
      }
      // Leave for the provider. Everything that decides whether this purchase
      // counts happens on our server, after they tell us what happened.
      window.location.href = url;
    }, function (e) {
      button.disabled = false;
      button.textContent = "Buy";
      err.textContent = (e && e.message) || "The checkout could not be opened. Nothing was charged.";
    });
  }

  /* --- coming back from the provider ------------------------------------- */

  /**
   * Paystack returns the customer with `reference` (and `trxref`, the same
   * value under its older name). Both are read; neither is believed. The API
   * call below asks the provider directly and reports what it says.
   */
  function renderReturn(reference) {
    slot.innerHTML = '<p class="muted">Checking with the payment provider…</p>';

    API.checkoutStatus(reference).then(function (res) {
      var c = res.checkout || {};
      var paid = c.status === "paid" || c.status === "settled" || c.status === "completed";

      slot.innerHTML =
        '<div class="record">' +
          '<div class="record-bar">' +
            '<span class="chip ' + (paid ? "chip--verified" : "chip--flagged") + '">' +
              esc(paid ? "Paid" : String(c.status || "not settled")) + "</span>" +
            '<span class="ref">' + esc(reference) + "</span>" +
          "</div>" +
          '<div class="record-body">' +
            '<dl class="sheet-rows" style="margin:0">' +
              '<div class="sheet-row"><dt>Product</dt><dd>' + esc(c.productName || c.productKey || "—") + "</dd></div>" +
              '<div class="sheet-row"><dt>Quantity</dt><dd>' + esc(c.quantity || 1) + "</dd></div>" +
              '<div class="sheet-row"><dt>Amount</dt><dd>' +
                (money(c.amountCents, c.currency) || "—") + "</dd></div>" +
            "</dl>" +
            '<p class="form-note" style="margin-top:16px">' + esc(res.note || "") + "</p>" +
            (paid
              ? ""
              : '<p style="margin-top:14px">If you have just paid, the provider may still be ' +
                "confirming it. Reload this page in a moment; nothing here depends on this " +
                "page being open.</p>") +
          "</div>" +
        "</div>" +
        '<div id="buy-holdings" style="margin-top:24px"></div>' +
        '<p style="margin-top:22px"><a class="link-arrow" href="/buy">Back to the catalogue</a></p>';

      renderHoldings();
    }, function (e) {
      slot.innerHTML = note(
        "That checkout could not be read",
        esc((e && e.message) || "The service did not answer.") +
          " If money has left your account, it is recorded against the reference above and " +
          'nothing is lost. <a href="/contact.html" style="color:var(--gold)">Tell us</a> and ' +
          "quote it.",
      );
    });
  }

  /** What the organization now holds, and the key that spends it. */
  function renderHoldings() {
    var box = document.getElementById("buy-holdings");
    if (!box) return;

    API.entitlements().then(function (res) {
      var rows = res.entitlements || [];
      if (rows.length === 0) {
        box.innerHTML = "";
        return;
      }
      box.innerHTML =
        '<h2 class="h-sub">What your organization holds</h2>' +
        rows.map(function (e) {
          return '<div class="record" style="margin-top:14px">' +
            '<div class="record-bar">' +
              '<span class="ref">' + esc(e.productName || e.productKey) + "</span>" +
              '<span class="ref">' + esc(e.remainingUnits) + " of " + esc(e.includedUnits) + " " +
                esc(e.usageUnit || "unit") + (e.includedUnits === 1 ? "" : "s") + " left</span>" +
            "</div>" +
            '<div class="record-body">' +
              '<p style="margin:0">' + esc(e.status) +
              (e.consumedUnits ? " · " + esc(e.consumedUnits) + " used" : "") +
              (e.periodEnd ? " · until " + esc(String(e.periodEnd).slice(0, 10)) : "") +
              (e.apiKeyPrefix ? " · spent by key " + esc(e.apiKeyPrefix) : "") + "</p>" +
            "</div></div>";
        }).join("");
    }, function () {
      box.innerHTML = "";
    });
  }

  /* --- signing in -------------------------------------------------------- */

  function renderSignIn(then) {
    slot.innerHTML =
      '<div class="record">' +
        '<div class="record-bar"><span class="ref">Sign in to buy</span></div>' +
        '<div class="record-body">' +
          '<p>Every price is public — they are all on the <a href="/pricing.html" ' +
          'style="color:var(--gold)">pricing page</a>. What needs an account is the purchase ' +
          'itself: an allowance is granted to an organization, and that is what the receipt ' +
          'names.</p>' +
          '<form class="form" id="buy-signin" style="margin-top:18px" novalidate>' +
            '<div class="field-group"><label for="buy-email">Email</label>' +
              '<input id="buy-email" type="email" autocomplete="email" required></div>' +
            '<div class="field-group"><label for="buy-pass">Password</label>' +
              '<input id="buy-pass" type="password" autocomplete="current-password" required></div>' +
            '<div class="btn-row"><button class="btn btn--gold" type="submit">Sign in</button></div>' +
            '<p class="field-error" id="buy-signin-err" role="alert"></p>' +
          "</form>" +
          '<p class="form-note">No account? ' +
            '<a href="/workspace.html" style="color:var(--gold)">Create one</a>.</p>' +
        "</div>" +
      "</div>";

    document.getElementById("buy-signin").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var err = document.getElementById("buy-signin-err");
      err.textContent = "Signing in…";
      API.signIn(document.getElementById("buy-email").value, document.getElementById("buy-pass").value)
        .then(function () { return API.me(); })
        .then(then, function (e) {
          err.textContent = (e && e.message) || "That did not sign you in.";
        });
    });
  }

  /* --- routing ----------------------------------------------------------- */

  function reference() {
    var q = new URLSearchParams(window.location.search);
    return q.get("reference") || q.get("trxref");
  }

  function start() {
    var ref = reference();
    var next = ref ? function () { renderReturn(ref); } : loadCatalogue;

    API.me().then(function (who) {
      if (!who) return renderSignIn(next);
      next();
    }, function () {
      renderSignIn(next);
    });
  }

  function loadCatalogue() {
    slot.innerHTML = '<p class="muted">Loading the catalogue…</p>';

    // The keys are a convenience, not a requirement: if that call fails the
    // catalogue still renders and a top-up still buys an organization-wide
    // balance. A page that refuses to show prices because a secondary list
    // did not load is worse than one that shows prices and one fewer choice.
    var keys = API.apiKeys().then(function (res) {
      return (res.apiKeys || []).filter(function (k) { return !k.revokedAt; });
    }, function () { return []; });

    Promise.all([API.products(), keys]).then(function (both) {
      renderCatalogue(both[0], both[1]);
    }, function (e) {
      slot.innerHTML = note(
        "The catalogue could not be loaded",
        esc((e && e.message) || "The service did not answer. Try again shortly."),
      );
    });
  }

  start();
})();

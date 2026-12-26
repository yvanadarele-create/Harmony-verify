/**
 * The one place the website talks to the backend.
 *
 * Every request goes to this site's own origin under /api, which Vercel
 * proxies to the Harmony Verify API (see vercel.json). That matters for more
 * than tidiness: because the browser never makes a cross-origin request, the
 * session cookie stays HttpOnly and SameSite=Lax, there is no CORS
 * negotiation to get wrong, and no credential of any kind is held in
 * JavaScript where a script injection could read it.
 *
 * Set window.HARMONY_API_BASE before this file loads to point at a local
 * backend instead — that is the only supported override.
 *
 * Nothing in this file invents data. Every function returns what the API
 * returned, and a failure throws an ApiError carrying the real code and
 * message so the interface can say what actually went wrong.
 */
(function (global) {
  "use strict";

  var BASE = global.HARMONY_API_BASE || "/api";

  function ApiError(status, code, message, details) {
    var e = new Error(message || "The request failed.");
    e.name = "ApiError";
    e.status = status;
    e.code = code || "unknown";
    e.details = details || null;
    return e;
  }

  /** Every response is {data} or {error}; this is the only place that is unwrapped. */
  function request(path, opts) {
    opts = opts || {};
    var init = {
      method: opts.method || (opts.body !== undefined ? "POST" : "GET"),
      headers: Object.assign({}, opts.headers || {}),
      // Same-origin, so the session cookie rides along without any CORS
      // credentials dance.
      credentials: "same-origin",
    };
    if (opts.body !== undefined && !(opts.body instanceof Blob) && !(opts.body instanceof ArrayBuffer)) {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    } else if (opts.body !== undefined) {
      init.body = opts.body;
    }

    return fetch(BASE + path, init).then(function (res) {
      if (res.status === 204) return null;
      var type = res.headers.get("content-type") || "";
      if (type.indexOf("application/json") === -1) {
        if (!res.ok) throw ApiError(res.status, "http_" + res.status, "The server returned " + res.status + ".");
        return res;
      }
      return res.json().then(function (body) {
        if (!res.ok || (body && body.error)) {
          var err = (body && body.error) || {};
          throw ApiError(res.status, err.code, err.message, err.details);
        }
        return body ? body.data : null;
      });
    });
  }

  /** Raw bytes in, for Adam. The file is the body; no JSON envelope. */
  function upload(path, file, headers) {
    var init = {
      method: "POST",
      credentials: "same-origin",
      headers: Object.assign({ "content-type": file.type || "application/octet-stream" }, headers || {}),
      body: file,
    };
    return fetch(BASE + path, init).then(function (res) {
      return res.json().then(function (body) {
        if (!res.ok || (body && body.error)) {
          var err = (body && body.error) || {};
          throw ApiError(res.status, err.code, err.message, err.details);
        }
        return body.data;
      }, function () {
        throw ApiError(res.status, "bad_response", "The server did not return a readable answer.");
      });
    });
  }

  var api = {
    base: BASE,
    ApiError: ApiError,
    request: request,

    /* --- is anything there at all? ------------------------------------ */
    health: function () {
      return request("/health");
    },
    ready: function () {
      return request("/health/ready");
    },

    /* --- who am I ------------------------------------------------------ */
    me: function () {
      return request("/v1/auth/me");
    },
    register: function (input) {
      return request("/v1/auth/register", { body: input });
    },
    signIn: function (email, password) {
      return request("/v1/auth/session", { body: { email: email, password: password } });
    },
    signOut: function () {
      return request("/v1/auth/session", { method: "DELETE" });
    },

    /* --- billing -------------------------------------------------------- */
    //
    // Note what is absent: there is no function here that sends an amount.
    // `checkout` takes a product key and a quantity, and the price is read
    // server-side from the catalogue. A browser cannot name its own price
    // because nothing in this file gives it a way to, which is the client-side
    // half of the same property the API enforces.

    products: function (query) {
      return request("/v1/billing/products" + qs(query));
    },
    priceHistory: function (productKey) {
      return request("/v1/billing/products/" + encodeURIComponent(productKey) + "/price-history");
    },
    checkout: function (productKey, quantity, options) {
      var body = { productKey: productKey, quantity: quantity || 1 };
      if (options && options.email) body.email = options.email;
      if (options && options.apiKeyId) body.apiKeyId = options.apiKeyId;
      return request("/v1/billing/checkout", { body: body });
    },
    /** Asks the API what Paystack says about a reference. Never reads the URL. */
    checkoutStatus: function (reference) {
      return request("/v1/billing/checkout/" + encodeURIComponent(reference));
    },
    purchases: function () {
      return request("/v1/billing/purchases");
    },
    entitlements: function (query) {
      return request("/v1/billing/entitlements" + qs(query));
    },
    issueKeyForEntitlement: function (entitlementId) {
      return request(
        "/v1/billing/entitlements/" + encodeURIComponent(entitlementId) + "/api-key",
        { body: {} },
      );
    },
    revokeEntitlement: function (entitlementId, reason) {
      return request("/v1/billing/entitlements/revoke", {
        body: { entitlementId: entitlementId, reason: reason },
      });
    },

    /* --- the operator console ------------------------------------------- */
    admin: {
      whoami: function () {
        return request("/v1/admin/billing/whoami");
      },
      products: function () {
        return request("/v1/admin/billing/products");
      },
      setPrice: function (productKey, amountCents, reason, currency) {
        var body = { productKey: productKey, amountCents: amountCents, reason: reason };
        if (currency) body.currency = currency;
        return request("/v1/admin/billing/products/price", { body: body });
      },
      setAvailability: function (productKey, availability, reason) {
        return request("/v1/admin/billing/products/availability", {
          body: { productKey: productKey, availability: availability, reason: reason || null },
        });
      },
      addProduct: function (product) {
        return request("/v1/admin/billing/products", { body: product });
      },
      transactions: function (query) {
        return request("/v1/admin/billing/transactions" + qs(query));
      },
      entitlements: function (query) {
        return request("/v1/admin/billing/entitlements" + qs(query));
      },
      grantEntitlement: function (body) {
        return request("/v1/admin/billing/entitlements/grant", { body: body });
      },
      renewEntitlement: function (entitlementId, note) {
        return request("/v1/admin/billing/entitlements/renew", {
          body: { entitlementId: entitlementId, note: note || null },
        });
      },
    },

    /* --- evaluations ---------------------------------------------------- */
    rubrics: function () {
      return request("/v1/rubrics");
    },
    agents: function () {
      return request("/v1/agents");
    },
    submitEvaluation: function (body, idempotencyKey) {
      return request("/v1/evaluations", {
        body: body,
        headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {},
      });
    },
    listEvaluations: function (query) {
      return request("/v1/evaluations" + qs(query));
    },
    evaluation: function (id) {
      return request("/v1/evaluations/" + encodeURIComponent(id));
    },
    result: function (id) {
      return request("/v1/evaluations/" + encodeURIComponent(id) + "/result");
    },
    report: function (id) {
      return request("/v1/evaluations/" + encodeURIComponent(id) + "/report");
    },
    /** A link, not a fetch: the browser downloads it with the session cookie. */
    reportPdfUrl: function (id) {
      return BASE + "/v1/evaluations/" + encodeURIComponent(id) + "/report.pdf";
    },
    reportVersions: function (id) {
      return request("/v1/evaluations/" + encodeURIComponent(id) + "/report/versions");
    },
    trace: function (id) {
      return request("/v1/evaluations/" + encodeURIComponent(id) + "/trace");
    },
    cancel: function (id) {
      return request("/v1/evaluations/" + encodeURIComponent(id) + "/cancel", { method: "POST", body: {} });
    },
    usage: function () {
      return request("/v1/usage");
    },

    /* --- the operational dashboard --------------------------------------- */
    /**
     * Everything the operations view shows, for the signed-in organisation.
     *
     * The response carries a `notMeasured` list and a `liveProviderEvaluation`
     * status. Both are rendered verbatim rather than summarised: they exist
     * to stop a reader mistaking an absence for a zero, and a renderer that
     * dropped them would recreate exactly that mistake.
     */
    dashboard: function (days) {
      return request("/v1/dashboard" + qs(days ? { days: days } : null));
    },

    /* --- api keys -------------------------------------------------------- */
    apiKeys: function () {
      return request("/v1/api-keys");
    },

    /* --- the customer's own model-provider key -------------------------
       Not to be confused with the keys above. Those are the keys a customer
       uses to call THIS API; this is the key we use to call THEIR model
       vendor. The two are never interchangeable, which is why they live on
       separate screens. */
    providerCredentials: function () {
      return request("/v1/provider-credentials");
    },
    setProviderCredential: function (provider, model, apiKey) {
      return request("/v1/provider-credentials", {
        method: "PUT",
        body: { provider: provider, model: model, apiKey: apiKey },
      });
    },
    removeProviderCredential: function (provider) {
      return request("/v1/provider-credentials/" + encodeURIComponent(provider), { method: "DELETE" });
    },
    createApiKey: function (name) {
      return request("/v1/api-keys", { body: { name: name } });
    },
    revokeApiKey: function (id) {
      return request("/v1/api-keys/" + encodeURIComponent(id), { method: "DELETE" });
    },

    /* --- documents --------------------------------------------------------
       Reading a Word file or a PDF into text. Deliberately not part of
       submitting: extraction is lossy, so the customer sees what was read and
       corrects it before anything is evaluated or charged for. */
    certification: {
      /**
       * The course itself — programme, modules and lesson text.
       *
       * Public: no session, no key. The material is what the programme gives
       * away, and a free course whose lessons need an account is a sign-up
       * form wearing a course's clothes. Signing in is for sitting the
       * assessment, where a person's identity actually matters.
       *
       * A programme that is still a draft answers 404, exactly as a missing
       * one does.
       */
      curriculum: function (programmeKey) {
        return request("/v1/certification/programmes/" + encodeURIComponent(programmeKey) + "/curriculum");
      },

      /* --- these four need a signed-in person ---------------------------- */

      /** The programme as it stands for THIS learner: attempts used and left. */
      progress: function (programmeKey) {
        return request("/v1/certification/programmes/" + encodeURIComponent(programmeKey));
      },

      /**
       * The questions, without the answer key.
       *
       * `correct` is not a column the database function returns, so there is
       * nothing here to accidentally serialise. Pass a module key for a
       * module quiz, or nothing for the final examination.
       */
      assessment: function (programmeKey, moduleKey) {
        return request(
          "/v1/certification/programmes/" + encodeURIComponent(programmeKey) + "/assessment" +
          qs({ module: moduleKey || "" }));
      },

      /**
       * Submit answers. Marking happens inside the database.
       *
       * What comes back is a score and a pass or fail — never which questions
       * were right. Per-question marking would let a few attempts rebuild the
       * answer key, and the key is what makes the credential mean anything.
       */
      submit: function (programmeKey, moduleKey, responses) {
        return request("/v1/certification/programmes/" + encodeURIComponent(programmeKey) + "/attempts", {
          body: { module: moduleKey || null, responses: responses },
        });
      },

      attempts: function (programmeKey) {
        return request("/v1/certification/programmes/" + encodeURIComponent(programmeKey) + "/attempts");
      },

      /**
       * Claim the credential a passing FINAL attempt earns.
       *
       * There is nothing to pass but the programme: not the score, not the
       * name. The database reads the passing attempt from the learner's own
       * record and the name from their account, so this request cannot ask
       * for a credential that was not earned, or put someone else's name on
       * one. Calling it twice returns the same credential rather than issuing
       * a second.
       */
      claim: function (programmeKey) {
        return request("/v1/certification/programmes/" + encodeURIComponent(programmeKey) + "/credential", {
          body: {},
        });
      },
    },

    credentials: {
      /**
       * Public verification. No session, no key, no account — by design: a
       * credential an employer cannot check without signing up is a picture.
       *
       * A malformed identifier and an identifier that does not exist come
       * back the same way, so this cannot be used to probe which ids are
       * well-formed.
       */
      verify: function (publicId) {
        return request("/v1/credentials/" + encodeURIComponent(publicId));
      },
      /** The certificate PDF for a credential, at the same public id. */
      certificateUrl: function (publicId) {
        return BASE + "/v1/credentials/" + encodeURIComponent(publicId) + "/certificate.pdf";
      },
      /** The signed-in learner's own credentials, for their dashboard. */
      mine: function () {
        return request("/v1/me/credentials");
      },
    },

    documents: {
      /**
       * Which formats this server can actually read.
       *
       * Asked before the picker is drawn, so it offers what works rather than
       * what is implemented. PDF depends on a binary the deployment may not
       * have; Word depends on nothing.
       */
      availability: function () {
        return request("/v1/documents/availability");
      },
      extract: function (file, filename) {
        return upload("/v1/documents/extract", file, filename ? { "x-document-filename": filename } : {});
      },
    },

    /* --- adam ------------------------------------------------------------ */
    adam: {
      /**
       * Check a statement against the source cited for it.
       *
       * Its own endpoint because the request is a claim and a URL rather
       * than a file, and the answer uses the statement vocabulary
       * (supported / contradicted / misleading / unverified).
       */
      checkStatement: function (statement, sourceUrl) {
        return request("/v1/adam/statements", {
          body: { statement: statement, sourceUrl: sourceUrl || null },
        });
      },
      capabilities: function () {
        return request("/v1/adam/capabilities");
      },
      verify: function (file, filename) {
        return upload("/v1/adam/verifications", file, filename ? { "x-adam-filename": filename } : {});
      },
      list: function (query) {
        return request("/v1/adam/verifications" + qs(query));
      },
      get: function (id) {
        return request("/v1/adam/verifications/" + encodeURIComponent(id));
      },
      usage: function (days) {
        return request("/v1/adam/usage" + (days ? "?days=" + String(days) : ""));
      },
      erase: function (id) {
        return request("/v1/adam/verifications/" + encodeURIComponent(id), { method: "DELETE" });
      },
      /**
       * Ask Adam about a verification it has already done.
       *
       * Scoped to one verification rather than free-floating: an answer has
       * to be grounded in findings that exist, and a chat with nothing
       * behind it is the one thing this product must not ship.
       */
      explain: function (id, question, history) {
        return request("/v1/adam/verifications/" + encodeURIComponent(id) + "/explain", {
          body: { question: question, history: history || [] },
        });
      },
      /** Whether a model is connected, so the panel can say so up front. */
      explainAvailability: function () {
        return request("/v1/adam/explain/availability");
      },
    },
  };

  function qs(query) {
    if (!query) return "";
    var parts = [];
    Object.keys(query).forEach(function (k) {
      if (query[k] === null || query[k] === undefined || query[k] === "") return;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(query[k]));
    });
    return parts.length ? "?" + parts.join("&") : "";
  }

  /**
   * Polls until an evaluation stops being queued or running.
   *
   * Backs off from 1s to 5s rather than hammering a worker that is doing real
   * work, and gives up after a bounded time so a stuck job shows an honest
   * "still running" instead of spinning forever.
   */
  api.waitForEvaluation = function (id, onTick, maxMs) {
    var started = Date.now();
    var delay = 1000;
    var limit = maxMs || 5 * 60 * 1000;

    return new Promise(function (resolve, reject) {
      function tick() {
        api.evaluation(id).then(function (d) {
          var status = d.evaluation.status;
          if (onTick) onTick(status, d);
          if (status !== "queued" && status !== "running") {
            resolve(d);
            return;
          }
          if (Date.now() - started > limit) {
            resolve(d); // Not an error: it is genuinely still running.
            return;
          }
          delay = Math.min(delay + 500, 5000);
          setTimeout(tick, delay);
        }, reject);
      }
      tick();
    });
  };

  global.HarmonyAPI = api;
})(window);

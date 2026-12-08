/* Harmony Verify — site behaviour */
(function () {
  "use strict";

  document.documentElement.classList.remove("no-js");

  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* --- Sticky nav state ------------------------------------------------- */

  var nav = document.querySelector(".nav");
  if (nav) {
    var setScrolled = function () {
      nav.dataset.scrolled = window.scrollY > 12 ? "true" : "false";
    };
    setScrolled();
    window.addEventListener("scroll", setScrolled, { passive: true });
  }

  /* --- Collapsed navigation panel --------------------------------------- */

  /* The header collapses to a panel at 1400px, not at a phone width: eight
     links, two buttons and the language switcher stop fitting on one row well
     before that, and the list was being clipped by the fixed header rather
     than wrapping. See the matching block in main.css.

     That panel is `position: fixed`, which used to mean the page carried on
     scrolling behind it: a reader opened the menu, scrolled, and watched the
     site slide away underneath a panel that never went anywhere. The fix is in
     four parts, and they only work together — locking the scroll without an
     obvious way out would strand a reader more thoroughly, not less.

       1. a labelled Close control inside the panel, not only a hamburger
          that has quietly become an X in the far corner
       2. a scrim, so tapping anywhere off the panel closes it, and so it is
          visible that the page underneath is not the thing being interacted
          with
       3. the page scroll held while the panel is open, and released on every
          path out of it — close, Escape, scrim, a link, a resize past the
          breakpoint, a back navigation, a restore from the back/forward cache
       4. focus kept inside the panel and handed back to the control that
          opened it

     The breakpoint is declared once, here, and must match main.css. The two
     disagreeing is how the menu used to close itself on a resize between
     821px and 1400px while the panel was still the layout in force. */
  var NAV_BREAKPOINT = "(max-width: 1400px)";

  var toggle = document.querySelector(".nav-toggle");
  var links = document.querySelector(".nav-links");

  /* --- Navigation groups ------------------------------------------------
     The groups already open on :hover and :focus-within in CSS, so they work
     with this file absent. What CSS cannot do is close on Escape, stay open
     after a click, or tell a screen reader that the label controls a submenu.
     That is what this adds, and only above the breakpoint: inside the mobile
     panel the groups are expanded lists and a disclosure there would be a
     second thing to open inside something already open. */
  (function navGroups() {
    var groups = document.querySelectorAll(".nav-group");
    if (groups.length === 0) return;
    var wide = window.matchMedia("(min-width: 1401px)");

    function closeAll(except) {
      groups.forEach(function (g) {
        if (g === except) return;
        delete g.dataset.open;
        var l = g.querySelector(".nav-group-label");
        if (l) l.setAttribute("aria-expanded", "false");
      });
    }

    function apply() {
      groups.forEach(function (group) {
        var label = group.querySelector(".nav-group-label");
        var panel = group.querySelector(".nav-sub");
        if (!label || !panel) return;

        if (!wide.matches) {
          // Expanded list in the panel: no disclosure semantics to announce.
          label.removeAttribute("aria-expanded");
          label.removeAttribute("aria-haspopup");
          delete group.dataset.open;
          return;
        }

        label.setAttribute("aria-haspopup", "true");
        if (!label.hasAttribute("aria-expanded")) label.setAttribute("aria-expanded", "false");

        if (label.dataset.bound === "true") return;
        label.dataset.bound = "true";

        /* Opening on focus is now this file's job, since the CSS rule that
           did it is scoped to the unenhanced nav. Keyboard behaviour is
           unchanged: tab to the label, the group opens, tab again to enter. */
        label.addEventListener("focus", function () {
          if (!wide.matches || label.dataset.suppress === "true") return;
          closeAll(group);
          group.dataset.open = "true";
          label.setAttribute("aria-expanded", "true");
        });

        /* The label is a link so that a submenu hidden with visibility:hidden
           can be reached by keyboard at all. Above the breakpoint a click on
           it should open the group rather than navigate — the destination is
           the first item in the submenu anyway, so nothing becomes
           unreachable. Below it, the link behaves as a link. */
        /* Pointer-down fires before focus, which fires before click. Without
           this, clicking a closed group opened it on focus and the click then
           saw it open and closed it again — the group appeared not to respond
           to clicks at all. The state to toggle against is the one before the
           pointer went down, not the one focus has already changed. */
        var openAtPointerDown = false;
        label.addEventListener("pointerdown", function () {
          openAtPointerDown = group.dataset.open === "true";
        });

        label.addEventListener("click", function (e) {
          if (!wide.matches) return;
          e.preventDefault();
          closeAll(group);
          if (openAtPointerDown) {
            delete group.dataset.open;
            label.setAttribute("aria-expanded", "false");
          } else {
            group.dataset.open = "true";
            label.setAttribute("aria-expanded", "true");
          }
          openAtPointerDown = false;
        });

        group.addEventListener("focusout", function (e) {
          if (!wide.matches) return;
          if (group.contains(e.relatedTarget)) return;
          delete group.dataset.open;
          label.setAttribute("aria-expanded", "false");
        });
      });
    }

    apply();
    if (links) links.dataset.navEnhanced = "true";
    if (typeof wide.addEventListener === "function") wide.addEventListener("change", apply);

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape" || !wide.matches) return;
      var inside = document.activeElement && document.activeElement.closest(".nav-group");
      if (!inside) return;
      var label = inside.querySelector(".nav-group-label");
      /* Focus goes back to the label, which is where the reader was. The focus
         handler above would reopen the group, so it is suppressed for this one
         move — dismissing something and having it reappear is the bug this
         flag exists to prevent. */
      if (label) {
        label.dataset.suppress = "true";
        label.focus();
        delete label.dataset.suppress;
      }
      closeAll(null);
    });

    document.addEventListener("click", function (e) {
      if (!wide.matches) return;
      if (e.target.closest(".nav-group")) return;
      closeAll(null);
    });
  })();

  if (toggle && links) {
    var collapsed = window.matchMedia(NAV_BREAKPOINT);
    var navOpen = false;
    var scrollLocked = false;

    var t = function (key, english) {
      return window.HarmonyText ? window.HarmonyText(key, english) : english;
    };

    /* --- the scrim ----------------------------------------------------- */

    var scrim = document.createElement("div");
    scrim.className = "nav-scrim";
    scrim.hidden = true;
    /* Not a button and not focusable: the Close control and Escape are the
       advertised ways out, and a stray tab stop over the whole page is noise
       for anyone using a keyboard. */
    scrim.setAttribute("aria-hidden", "true");
    document.body.appendChild(scrim);

    /* --- the close control --------------------------------------------- */

    /* Injected rather than added to seventeen pages of markup. The panel
       cannot open without this script anyway, so a close control that arrives
       with the script can never be missing when the panel is present. */
    var closeRow = document.createElement("li");
    closeRow.className = "nav-close-row";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "nav-close";
    closeBtn.innerHTML =
      '<span class="nav-close-x" aria-hidden="true"></span><span class="nav-close-label"></span>';
    closeRow.appendChild(closeBtn);
    links.insertBefore(closeRow, links.firstChild);

    var labelClose = function () {
      var label = t("nav.close", "Close menu");
      closeBtn.setAttribute("aria-label", label);
      closeBtn.querySelector(".nav-close-label").textContent = label;
    };
    labelClose();

    /* --- holding the page still ---------------------------------------- */

    /* html and body both, because this stylesheet gives body its own
       overflow-y and the viewport then scrolls from body rather than from
       html — setting one alone leaves the page scrolling.

       The scrollbar's width is written to a custom property and added back as
       padding, so the page does not jump sideways as the bar disappears. */
    function lockScroll() {
      if (scrollLocked) return;
      var barWidth = window.innerWidth - document.documentElement.clientWidth;
      document.documentElement.style.setProperty("--scrollbar-width", barWidth + "px");
      document.documentElement.dataset.navLocked = "true";
      scrollLocked = true;
    }

    function unlockScroll() {
      if (!scrollLocked) return;
      delete document.documentElement.dataset.navLocked;
      document.documentElement.style.removeProperty("--scrollbar-width");
      scrollLocked = false;
    }

    /* --- the rest of the page ------------------------------------------ */

    /* Everything behind the panel is taken out of the tab order and out of the
       accessibility tree while it is open, so Tab cannot walk off into a page
       the reader cannot see. */
    var backdropRegions = [].slice.call(document.querySelectorAll("main, footer"));

    function setBackdropInert(on) {
      backdropRegions.forEach(function (region) {
        if (on) region.setAttribute("inert", "");
        else region.removeAttribute("inert");
      });
    }

    function focusablesInPanel() {
      return [].slice
        .call(links.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter(function (el) {
          return el.offsetParent !== null || el === document.activeElement;
        });
    }

    /* --- open and close -------------------------------------------------- */

    var lastFocus = null;

    function setMenu(open, opts) {
      var options = opts || {};
      // Nothing to open above the breakpoint: there the links are a row in the
      // header and the panel is not the layout in force.
      if (open && !collapsed.matches) return;
      if (open === navOpen) return;

      navOpen = open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? t("nav.close", "Close menu") : t("nav.open", "Menu"));
      links.dataset.open = String(open);

      if (open) {
        lastFocus = document.activeElement;
        scrim.hidden = false;
        // Two frames: the element has to be in the layout before the class
        // that transitions it can take effect.
        requestAnimationFrame(function () {
          scrim.dataset.on = "true";
        });
        lockScroll();
        setBackdropInert(true);
        labelClose();
        if (!reduceMotion) links.dataset.stagger = "true";
        /* After a frame, not in this tick: the panel is still
           `visibility: hidden` until the style change is applied, and a hidden
           element silently refuses focus. */
        requestAnimationFrame(function () {
          if (!navOpen) return;
          closeBtn.focus({ preventScroll: true });
        });
      } else {
        delete scrim.dataset.on;
        delete links.dataset.stagger;
        setBackdropInert(false);
        unlockScroll();
        // Hide the scrim only once it has faded, so closing is not a snap.
        window.setTimeout(
          function () {
            if (!navOpen) scrim.hidden = true;
          },
          reduceMotion ? 0 : 260,
        );
        if (options.returnFocus !== false) {
          var target = lastFocus && document.contains(lastFocus) ? lastFocus : toggle;
          if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
        }
      }
    }

    /* Always safe to call: used on every path where the panel must not
       survive, including ones that are not a close gesture. */
    function forceClose() {
      if (navOpen) setMenu(false, { returnFocus: false });
      unlockScroll();
      setBackdropInert(false);
      scrim.hidden = true;
      delete scrim.dataset.on;
    }

    toggle.addEventListener("click", function () {
      setMenu(!navOpen);
    });

    closeBtn.addEventListener("click", function () {
      setMenu(false);
    });

    scrim.addEventListener("click", function () {
      setMenu(false);
    });

    links.addEventListener("click", function (e) {
      if (e.target.closest("a")) setMenu(false, { returnFocus: false });
    });

    document.addEventListener("keydown", function (e) {
      if (!navOpen) return;

      if (e.key === "Escape") {
        e.preventDefault();
        setMenu(false);
        return;
      }

      if (e.key !== "Tab") return;

      // Focus stays in the panel while it is the only thing a reader can see.
      var items = focusablesInPanel();
      if (items.length === 0) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });

    // Past the breakpoint the links are a header row again; anything left over
    // from the panel has to go with it, scroll lock included.
    collapsed.addEventListener("change", function (e) {
      if (!e.matches) forceClose();
    });

    /* A back navigation, and a restore from the back/forward cache, must not
       bring the panel back with the page — or worse, leave the scroll locked
       on a page where nothing is open to explain it. */
    window.addEventListener("popstate", forceClose);
    window.addEventListener("pagehide", forceClose);
    window.addEventListener("pageshow", function (e) {
      if (e.persisted) forceClose();
    });
  }

  /* --- Scroll reveals --------------------------------------------------- */

  var revealables = document.querySelectorAll("[data-reveal]");

  if (reduceMotion || !("IntersectionObserver" in window)) {
    revealables.forEach(function (el) {
      el.classList.add("is-in");
    });
  } else {
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var el = entry.target;
          var i = Number(el.dataset.reveal) || 0;
          el.style.setProperty("--delay", i * 0.09 + "s");
          el.classList.add("is-in");
          observer.unobserve(el);
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.06 }
    );
    revealables.forEach(function (el) {
      observer.observe(el);
    });
  }

  /* --- Verification record walkthrough ---------------------------------- */

  var recordSteps = document.querySelector("[data-steps]");

  if (recordSteps && !reduceMotion) {
    var items = Array.prototype.slice.call(recordSteps.querySelectorAll("li"));
    var note = document.querySelector("[data-note]");
    var chip = document.querySelector("[data-chip]");
    var t = window.HarmonyText || function (_key, english) { return english; };
    var chipStates = [
      { cls: "chip chip--review", text: t("chip.awaiting", "Awaiting review") },
      { cls: "chip chip--review", text: t("chip.review", "In review") },
      { cls: "chip chip--flagged", text: t("chip.corrected", "Correction issued") },
      { cls: "chip chip--verified", text: t("chip.verified", "Verified") }
    ];
    var index = 0;
    var timer = null;

    var render = function () {
      items.forEach(function (li, i) {
        li.dataset.state = i < index ? "done" : i === index ? "active" : "idle";
      });
      var state = chipStates[Math.min(index, chipStates.length - 1)];
      if (chip) {
        chip.className = state.cls;
        chip.textContent = state.text;
      }
      if (note) {
        // The correction only becomes visible once the reviewer has acted.
        note.dataset.corrected = index >= 2 ? "true" : "false";
      }
    };

    var advance = function () {
      index = (index + 1) % (items.length + 1);
      render();
    };

    render();

    var start = function () {
      if (!timer) timer = window.setInterval(advance, 2300);
    };
    var stop = function () {
      window.clearInterval(timer);
      timer = null;
    };

    // Only animate while the panel is actually on screen.
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(
        function (entries) {
          entries[0].isIntersecting ? start() : stop();
        },
        { threshold: 0.25 }
      ).observe(recordSteps);
    } else {
      start();
    }

    document.addEventListener("visibilitychange", function () {
      document.hidden ? stop() : start();
    });
  }

  /* --- Contact form ----------------------------------------------------- */

  var form = document.querySelector("[data-form]");

  if (form) {
    var status = form.querySelector("[data-form-status]");
    var submit = form.querySelector('button[type="submit"]');
    var endpoint = form.dataset.endpoint || "";

    var say = function (tone, message) {
      if (!status) return;
      status.hidden = false;
      status.dataset.tone = tone;
      status.textContent = message;
    };

    var showFieldError = function (field, message) {
      field.setAttribute("aria-invalid", "true");
      var slot = form.querySelector('[data-error-for="' + field.name + '"]');
      if (slot) slot.textContent = message;
    };

    var clearFieldError = function (field) {
      field.removeAttribute("aria-invalid");
      var slot = form.querySelector('[data-error-for="' + field.name + '"]');
      if (slot) slot.textContent = "";
    };

    form.querySelectorAll("input, select, textarea").forEach(function (field) {
      field.addEventListener("input", function () {
        if (field.getAttribute("aria-invalid") === "true" && field.checkValidity()) {
          clearFieldError(field);
        }
      });
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();

      var fields = Array.prototype.slice.call(
        form.querySelectorAll("input, select, textarea")
      );
      var firstInvalid = null;

      fields.forEach(function (field) {
        if (field.checkValidity()) {
          clearFieldError(field);
        } else {
          showFieldError(
            field,
            field.validity.valueMissing ? "Required" : "Check this value"
          );
          if (!firstInvalid) firstInvalid = field;
        }
      });

      if (firstInvalid) {
        say("err", (window.HarmonyText || function (_k, e) { return e; })("form.check", "Please complete the highlighted fields."));
        firstInvalid.focus();
        return;
      }

      var data = new FormData(form);

      // No backend is wired up yet, so hand the enquiry to the user's mail client.
      if (!endpoint) {
        var lines = [];
        data.forEach(function (value, key) {
          if (value) lines.push(key + ": " + value);
        });
        var mailto =
          "mailto:" +
          (form.dataset.mailto || "hello@harmonyverify.org") +
          "?subject=" +
          encodeURIComponent(form.dataset.subject || "Harmony Verify — access request") +
          "&body=" +
          encodeURIComponent(lines.join("\n"));
        window.location.href = mailto;
        say("ok", (window.HarmonyText || function (_k, e) { return e; })("form.sending", "Opening your email client to send this request."));
        return;
      }

      if (submit) {
        submit.disabled = true;
        submit.dataset.label = submit.textContent;
        submit.textContent = "Sending…";
      }

      fetch(endpoint, {
        method: "POST",
        body: data,
        headers: { Accept: "application/json" }
      })
        .then(function (res) {
          if (!res.ok) throw new Error("Request failed");
          form.reset();
          say("ok", (window.HarmonyText || function (_k, e) { return e; })("form.sent", "Thank you — we have your request and will reply within two business days."));
        })
        .catch(function () {
          say(
            "err",
            "Something went wrong. Please email " +
              (form.dataset.mailto || "hello@harmonyverify.org") +
              " directly."
          );
        })
        .finally(function () {
          if (submit) {
            submit.disabled = false;
            submit.textContent = submit.dataset.label || "Submit";
          }
        });
    });
  }

  /* --- Footer year ------------------------------------------------------ */

  document.querySelectorAll("[data-year]").forEach(function (el) {
    el.textContent = String(new Date().getFullYear());
  });
})();

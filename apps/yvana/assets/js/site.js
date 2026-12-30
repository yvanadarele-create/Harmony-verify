/**
 * Site behaviour. Small on purpose.
 *
 * Everything here is an enhancement: the pages are complete and readable with
 * JavaScript switched off or failed. The reveal animation is applied by
 * adding a class to <html>, so content is never hidden by CSS that JS might
 * not arrive to undo.
 */
(function () {
  "use strict";

  /* --- mobile navigation ------------------------------------------------ */

  var toggle = document.querySelector(".nav__toggle");
  var nav = document.getElementById("nav");

  if (toggle && nav) {
    var setOpen = function (open) {
      nav.dataset.open = open ? "true" : "false";
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    };
    setOpen(false);

    toggle.addEventListener("click", function () {
      setOpen(nav.dataset.open !== "true");
    });

    // Close on navigation, on Escape, and when the viewport grows past the
    // breakpoint — otherwise a menu opened on a phone stays open when a
    // tablet is rotated, covering the page with an invisible panel.
    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && nav.dataset.open === "true") {
        setOpen(false);
        toggle.focus();
      }
    });
    var wide = window.matchMedia("(min-width: 54.0625rem)");
    var onWide = function (e) { if (e.matches) setOpen(false); };
    if (wide.addEventListener) wide.addEventListener("change", onWide);
    else if (wide.addListener) wide.addListener(onWide);
  }

  /* --- masthead hairline on scroll -------------------------------------- */

  var masthead = document.getElementById("masthead");
  if (masthead) {
    var onScroll = function () {
      masthead.dataset.scrolled = window.scrollY > 8 ? "true" : "false";
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  /* --- scroll reveal ----------------------------------------------------- */

  // Applied only where IntersectionObserver exists. Elements are marked with
  // data-reveal at runtime rather than in the markup, so a browser without
  // the observer, or a user who prefers reduced motion, simply sees the page.
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if ("IntersectionObserver" in window && !reduced) {
    var targets = document.querySelectorAll(
      "main section > .wrap > *, main .index__row, main .fact, main .video"
    );
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.05 }
    );
    Array.prototype.forEach.call(targets, function (el, i) {
      // The first screenful is never hidden: revealing content that is
      // already in view just makes the page look slow.
      if (el.getBoundingClientRect().top < window.innerHeight * 0.9) return;
      el.setAttribute("data-reveal", "");
      if (i % 3) el.setAttribute("data-reveal-delay", String(i % 3));
      io.observe(el);
    });
  }

  /* --- contact form ------------------------------------------------------ */

  /**
   * No endpoint is configured yet, so the form does the honest thing: it
   * composes the message into a mailto: and hands it to the visitor's mail
   * client. Nothing is silently swallowed, and the button is never a button
   * that does nothing.
   *
   * To make it post instead, set ENDPOINT to a form URL (Formspree, Basin,
   * or an API route). The submit handler below already handles both paths.
   */
  var ENDPOINT = null;

  var form = document.getElementById("contact-form");
  var status = document.getElementById("cf-status");

  if (form && status) {
    var say = function (tone, html) {
      status.dataset.tone = tone;
      status.innerHTML = html;
    };

    form.addEventListener("submit", function (e) {
      e.preventDefault();

      var name = form.elements["name"].value.trim();
      var email = form.elements["email"].value.trim();
      var subject = form.elements["subject"].value;
      var message = form.elements["message"].value.trim();

      if (!name || !email || !message) {
        say("error", "Please fill in your name, your email and a message.");
        return;
      }
      // Deliberately loose: the only thing worth checking in a browser is
      // that it looks like an address at all. The real check is whether a
      // reply arrives.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        say("error", "That email address does not look right.");
        return;
      }

      if (!ENDPOINT) {
        var body =
          "From: " + name + " <" + email + ">\n" +
          "Subject area: " + subject + "\n\n" +
          message;
        var href =
          "mailto:dareleyvana@harmonyverify.org" +
          "?subject=" + encodeURIComponent("[Site] " + subject) +
          "&body=" + encodeURIComponent(body);
        say("ok", "Opening your email client with this message ready to send.");
        window.location.href = href;
        return;
      }

      var btn = form.querySelector("button[type=submit]");
      if (btn) btn.disabled = true;
      say("", "Sending…");

      fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ name: name, email: email, subject: subject, message: message }),
      })
        .then(function (res) {
          if (!res.ok) throw new Error("The server returned " + res.status + ".");
          form.reset();
          say("ok", "Thank you — your message was sent. I will reply as soon as I can.");
        })
        .catch(function (err) {
          say(
            "error",
            "That did not send (" + (err.message || "unknown error") +
              "). Please email <a href=\"mailto:dareleyvana@harmonyverify.org\">dareleyvana@harmonyverify.org</a> instead."
          );
        })
        .finally(function () {
          if (btn) btn.disabled = false;
        });
    });
  }
})();

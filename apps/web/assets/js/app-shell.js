/**
 * The frame around every signed-in screen: the small-screen menu, and links
 * from one application page into a view of another. Nothing here knows about
 * the API or about who is signed in.
 */
(function () {
  "use strict";

  var side = document.querySelector(".hv-side");
  var btn = document.querySelector(".hv-menu-btn");
  if (!side) return;

  // The views live inside workspace.html and are drawn by script, so the
  // static link goes to the page and the view name is added here.
  Array.prototype.forEach.call(document.querySelectorAll("a[data-view]"), function (a) {
    a.setAttribute("href", a.getAttribute("href") + "#" + a.getAttribute("data-view"));
  });

  if (!btn) return;
  function set(open) {
    side.setAttribute("data-open", open ? "true" : "false");
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  btn.addEventListener("click", function () { set(btn.getAttribute("aria-expanded") !== "true"); });
  side.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("nav a, nav button")) set(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && btn.getAttribute("aria-expanded") === "true") { set(false); btn.focus(); }
  });
})();

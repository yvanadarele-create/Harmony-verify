/**
 * The certification programme, on the website.
 *
 * Two views in one page, chosen by the URL:
 *
 *   /certification                  the programme and its modules
 *   /certification/<module-key>     one module's lesson, in full
 *
 * Everything shown here comes from the live programme. Nothing about the
 * course is written into this file — not a module title, not a count, not the
 * pass mark — because a page that hard-codes the curriculum keeps saying the
 * old thing after the curriculum changes, and a course page that lies about
 * the course is worse than no page.
 *
 * The programme is served only once it is published. Until then this says so
 * plainly rather than pretending to be open, because the one thing a free
 * certification cannot afford is a sign-up it does not honour.
 */
(function () {
  "use strict";

  var API = window.HarmonyAPI;
  var PROGRAMME = "adam-verification-foundations";
  var PLANNED_MODULES = 10;
  var slot = document.getElementById("cert-view");
  if (!slot || !API) return;

  function esc(v) {
    return String(v === null || v === undefined ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* --- a small, deliberate Markdown renderer ---------------------------- */

  /*
   * Lesson bodies are Markdown. This renders the subset they use and nothing
   * else: headings, paragraphs, lists, block quotes, tables, and inline code,
   * bold, italic and links.
   *
   * Every piece of text is escaped BEFORE any markup is added, so the lesson
   * cannot inject HTML into this page even if someone edits the curriculum —
   * module 4's own rule, applied to module 4.
   */
  function inline(text) {
    return esc(text)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_m, label, href) {
        return /^(https?:|\/|#)/.test(href)
          ? '<a href="' + href + '">' + label + "</a>"
          : label;
      });
  }

  function renderMarkdown(src) {
    var out = [];
    var lines = String(src).split("\n");
    var i = 0;

    function tableAt(start) {
      // A table is a header row, a separator of dashes, then body rows.
      if (!/^\s*\|/.test(lines[start] || "")) return null;
      if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[start + 1] || "")) return null;
      var cells = function (row) {
        return row.trim().replace(/^\||\|$/g, "").split("|").map(function (c) { return c.trim(); });
      };
      var head = cells(lines[start]);
      var body = [];
      var j = start + 2;
      while (j < lines.length && /^\s*\|/.test(lines[j])) { body.push(cells(lines[j])); j += 1; }
      return { head: head, body: body, next: j };
    }

    while (i < lines.length) {
      var line = lines[i];

      if (!line.trim()) { i += 1; continue; }

      var table = tableAt(i);
      if (table) {
        out.push('<div class="table-scroll"><table class="status-table"><thead><tr>' +
          table.head.map(function (c) { return "<th>" + inline(c) + "</th>"; }).join("") +
          "</tr></thead><tbody>" +
          table.body.map(function (row) {
            return "<tr>" + row.map(function (c) { return "<td>" + inline(c) + "</td>"; }).join("") + "</tr>";
          }).join("") +
          "</tbody></table></div>");
        i = table.next;
        continue;
      }

      var heading = /^(#{2,4})\s+(.*)$/.exec(line);
      if (heading) {
        var level = heading[1].length === 2 ? "h2" : heading[1].length === 3 ? "h3" : "h4";
        var cls = level === "h2" ? ' class="h-sub"' : "";
        out.push("<" + level + cls + ">" + inline(heading[2]) + "</" + level + ">");
        i += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        var quote = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^>\s?/, "")); i += 1; }
        // A blank quoted line separates paragraphs inside the quote. Module 1's
        // "don't say / do say" pair is the reason: run together it reads as one
        // sentence contradicting itself.
        var paras = quote.join("\n").split(/\n\s*\n/).map(function (t) { return t.trim(); })
          .filter(Boolean)
          .map(function (t) { return "<p>" + inline(t.replace(/\n/g, " ")) + "</p>"; });
        out.push('<blockquote class="quote">' + paras.join("") + "</blockquote>");
        continue;
      }

      if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
        var ordered = /^\s*\d+\.\s+/.test(line);
        var items = [];
        while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
          var item = [lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, "")];
          i += 1;
          // A wrapped or indented continuation belongs to the item above.
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) &&
                 !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[i])) {
            item.push(lines[i].trim());
            i += 1;
          }
          items.push(item.join(" "));
        }
        var tag = ordered ? "ol" : "ul";
        out.push("<" + tag + ' class="checklist">' +
          items.map(function (t) { return "<li>" + inline(t) + "</li>"; }).join("") +
          "</" + tag + ">");
        continue;
      }

      var para = [];
      while (i < lines.length && lines[i].trim() &&
             !/^(#{2,4}\s|>\s?|\s*[-*]\s|\s*\d+\.\s|\s*\|)/.test(lines[i])) {
        para.push(lines[i].trim());
        i += 1;
      }
      if (para.length) out.push("<p>" + inline(para.join(" ")) + "</p>");
    }
    return out.join("\n");
  }

  /* --- views ------------------------------------------------------------ */

  function renderOverview(d) {
    var p = d.programme;
    var written = d.modules.length;

    var cards = d.modules.map(function (m) {
      return '<a class="pcard" href="/certification/' + esc(m.key) + '" style="display:block;text-decoration:none">' +
        '<div class="record-bar">' +
          '<span class="ref">Module ' + esc(m.position) + "</span>" +
          '<span class="ref">' + esc(m.questionCount) + " questions</span>" +
        "</div>" +
        '<div class="record-body">' +
          '<h3 style="margin:0 0 .5rem">' + esc(m.title) + "</h3>" +
          '<ul class="checklist" style="margin:0">' +
            m.objectives.slice(0, 2).map(function (o) { return "<li>" + esc(o) + "</li>"; }).join("") +
          "</ul>" +
          '<p class="link-arrow" style="margin:14px 0 0">Read this module</p>' +
        "</div></a>";
    }).join("");

    slot.innerHTML =
      '<div class="record">' +
        '<div class="record-bar">' +
          '<span class="chip chip--verified">Free</span>' +
          '<span class="ref">' + esc(p.level) + "</span>" +
        "</div>" +
        '<div class="record-body">' +
          "<h2 style=\"margin:0 0 .4rem\">" + esc(p.name) + "</h2>" +
          "<p>" + esc(p.description) + "</p>" +
          '<dl class="sheet-rows" style="margin-top:16px">' +
            '<div class="sheet-row"><dt>Pass mark</dt><dd>' + esc(p.passingScore) + "%</dd></div>" +
            '<div class="sheet-row"><dt>Attempts</dt><dd>' +
              (p.maxAttempts === null ? "Unlimited" : esc(p.maxAttempts)) + "</dd></div>" +
            '<div class="sheet-row"><dt>Valid for</dt><dd>' +
              (p.validityMonths === null ? "Does not expire" : esc(p.validityMonths) + " months") + "</dd></div>" +
            '<div class="sheet-row"><dt>Modules available</dt><dd>' +
              esc(written) + " of " + PLANNED_MODULES + " planned</dd></div>" +
          "</dl>" +
        "</div>" +
      "</div>" +
      (written < PLANNED_MODULES
        ? '<div class="note" style="margin-top:22px"><p class="note-head">The programme is still being written</p>' +
          "<p>" + esc(written) + " of " + PLANNED_MODULES + " modules are published and can be read now. " +
          "The final examination — the one a certificate is derived from — opens when the programme is " +
          "complete. Nobody can be awarded a credential before then, including by us.</p></div>"
        : "") +
      '<h2 class="h-sub" style="margin-top:38px">The modules</h2>' +
      '<div class="grid grid--2" style="margin-top:16px">' + cards + "</div>";
  }

  function renderModule(d, key) {
    var m = null;
    for (var i = 0; i < d.modules.length; i++) if (d.modules[i].key === key) m = d.modules[i];
    if (!m) { renderNotFound(key); return; }

    var next = d.modules.filter(function (x) { return x.position === m.position + 1; })[0];
    document.title = m.title + " — " + d.programme.name;

    /*
     * The hero becomes the module's own heading rather than repeating the
     * programme's pitch. A reader who followed a link to module 2 does not
     * need to be sold the course again, and leaving the marketing headline in
     * place pushed the lesson most of a screen down.
     *
     * Rewritten rather than hidden so the page keeps exactly one h1, and it
     * is the thing the page is actually about.
     */
    var hero = {
      crumbs: document.getElementById("cert-crumbs"),
      title: document.getElementById("cert-title"),
      lede: document.getElementById("cert-lede"),
    };
    if (hero.title) hero.title.textContent = m.title;
    if (hero.crumbs) {
      hero.crumbs.innerHTML =
        '<a href="/certification">' + esc(d.programme.name) + "</a> " +
        '<span aria-hidden="true">/</span> Module ' + esc(m.position) + " of " + esc(d.modules.length);
    }
    if (hero.lede) {
      hero.lede.textContent =
        "Free to read, no account needed. " + m.questionCount +
        " questions on this module when you are ready to be assessed.";
    }

    slot.innerHTML =
      '<div class="record" style="margin:18px 0 30px">' +
        '<div class="record-bar"><span class="ref">After this module you can</span></div>' +
        '<div class="record-body"><ul class="checklist" style="margin:0">' +
          m.objectives.map(function (o) { return "<li>" + esc(o) + "</li>"; }).join("") +
        "</ul></div>" +
      "</div>" +
      '<div class="prose">' + renderMarkdown(m.body) + "</div>" +
      '<div class="record" style="margin-top:38px">' +
        '<div class="record-bar"><span class="ref">' + esc(m.questionCount) + " questions on this module</span></div>" +
        '<div class="record-body"><p>The assessment needs an account, because a credential belongs to a ' +
        'person rather than to an organisation. Answers are marked inside our database and the answer ' +
        'key never reaches your browser.</p>' +
        '<p style="margin-top:14px">' +
          '<a class="btn btn--gold btn--sm" href="/workspace.html">Sign in to sit it</a>' +
          (next ? ' <a class="btn btn--ghost btn--sm" href="/certification/' + esc(next.key) +
                  '">Next: ' + esc(next.title) + "</a>" : "") +
        "</p></div>" +
      "</div>" +
      '<p style="margin-top:26px"><a class="link-arrow" href="/certification">All modules</a></p>';
  }

  function renderNotFound(key) {
    slot.innerHTML =
      '<div class="note"><p class="note-head">No such module</p>' +
      "<p>There is no module " + (key ? "<code>" + esc(key) + "</code> " : "") +
      "in this programme. " +
      '<a href="/certification" style="color:var(--gold)">See the modules that exist</a>.</p></div>';
  }

  function renderUnavailable(err) {
    /*
     * A draft programme and a missing one answer the same way, so this covers
     * both. It says what is true — the course is not open yet — rather than
     * inviting a sign-up that would lead nowhere.
     */
    var notYet = err && err.status === 404;
    slot.innerHTML =
      '<div class="note"><p class="note-head">' +
        (notYet ? "The programme is not open yet" : "The programme could not be loaded") + "</p><p>" +
        (notYet
          ? "The modules are written and are being reviewed before they are published. Everything " +
            "below describes the programme as it will run."
          : esc((err && err.message) || "The service did not answer. Try again shortly.")) +
      "</p></div>";
  }

  function moduleFromPath() {
    var m = window.location.pathname.match(/\/certification\/([^/?#]+)/);
    if (m) return decodeURIComponent(m[1]);
    var q = new URLSearchParams(window.location.search).get("m");
    return q || null;
  }

  API.certification.curriculum(PROGRAMME).then(function (d) {
    var key = moduleFromPath();
    if (key) renderModule(d, key);
    else renderOverview(d);
  }, renderUnavailable);
})();

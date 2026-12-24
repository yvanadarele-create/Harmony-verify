/**
 * The certification programme, on the website.
 *
 * Four views in one page, chosen by the URL:
 *
 *   /certification                      the programme and its modules
 *   /certification/<module-key>         one module's lesson, in full
 *   /certification/<module-key>/assessment   that module's questions
 *   /certification/final                the final examination, and the claim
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

  /**
   * Turns the page's hero into the heading for whatever is being shown.
   *
   * A reader who followed a link to module 2 does not need the course pitched
   * to them again, and leaving the marketing headline in place pushed the
   * lesson most of a screen down. Rewritten rather than hidden, so the page
   * keeps exactly one h1 and it is the thing the page is actually about.
   */
  function setHero(d, m, crumbTail, lede) {
    var crumbs = document.getElementById("cert-crumbs");
    var title = document.getElementById("cert-title");
    var ledeEl = document.getElementById("cert-lede");
    if (title) title.textContent = m.title;
    if (crumbs) {
      crumbs.innerHTML =
        '<a href="/certification">' + esc(d.programme.name) + "</a> " +
        '<span aria-hidden="true">/</span> ' + esc(crumbTail);
    }
    if (ledeEl) ledeEl.textContent = lede;
  }

  /**
   * The final examination, as the overview advertises it.
   *
   * The count comes from the database, so this cannot claim an examination
   * that is not there, and cannot keep saying the programme is unfinished
   * after it has been finished. Both were true of the hard-coded "N of 10
   * planned" note this replaces.
   */
  function finalCard(d) {
    var p = d.programme;
    if (d.finalQuestionCount === 0) {
      return '<div class="note" style="margin-top:22px">' +
        '<p class="note-head">The final examination is not open yet</p>' +
        "<p>The modules above can be read now. The examination a certificate is derived from is not " +
        "in the database yet, so no credential can be issued — to anyone, including by us.</p></div>";
    }
    return '<div class="record" style="margin-top:22px">' +
      '<div class="record-bar">' +
        '<span class="chip chip--verified">The credential</span>' +
        '<span class="ref">' + esc(d.finalQuestionCount) + " questions</span>" +
      "</div>" +
      '<div class="record-body">' +
        '<h3 style="margin:0 0 .5rem">The final examination</h3>' +
        "<p>One paper over all " + esc(d.modules.length) + " modules. " + esc(p.passingScore) +
        "% to pass, and a pass is the only thing that issues a credential — module quizzes are " +
        "practice and are recorded, but they do not add up to a certificate.</p>" +
        '<ul class="checklist" style="margin:14px 0 0">' +
          "<li>" + (p.maxAttempts === null ? "Unlimited attempts" : esc(p.maxAttempts) + " attempts") +
            ", so read the modules before you sit it</li>" +
          "<li>Marked inside our database; the answer key never reaches your browser</li>" +
          "<li>Needs an account, because a credential belongs to a person</li>" +
        "</ul>" +
        '<p style="margin-top:18px">' +
          '<a class="btn btn--gold btn--sm" href="/certification/final">Sit the final examination</a>' +
        "</p>" +
      "</div></div>";
  }

  function renderOverview(d) {
    var p = d.programme;
    var written = d.modules.length;
    var final_ = d.finalQuestionCount;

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
            '<div class="sheet-row"><dt>Modules</dt><dd>' + esc(written) +
              ", free to read without an account</dd></div>" +
            '<div class="sheet-row"><dt>Final examination</dt><dd>' +
              (final_ > 0 ? esc(final_) + " questions" : "Not open yet") + "</dd></div>" +
          "</dl>" +
        "</div>" +
      "</div>" +
      finalCard(d) +
      '<h2 class="h-sub" style="margin-top:38px">The modules</h2>' +
      '<div class="grid grid--2" style="margin-top:16px">' + cards + "</div>";
  }

  function renderModule(d, key) {
    var m = null;
    for (var i = 0; i < d.modules.length; i++) if (d.modules[i].key === key) m = d.modules[i];
    if (!m) { renderNotFound(key); return; }

    var next = d.modules.filter(function (x) { return x.position === m.position + 1; })[0];
    document.title = m.title + " — " + d.programme.name;

    setHero(d, m, "Module " + m.position + " of " + d.modules.length,
      "Free to read, no account needed. " + m.questionCount +
      " questions on this module when you are ready to be assessed.");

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
          '<a class="btn btn--gold btn--sm" href="/certification/' + esc(m.key) + '/assessment">Sit the assessment</a>' +
          (next
            ? ' <a class="btn btn--ghost btn--sm" href="/certification/' + esc(next.key) +
              '">Next: ' + esc(next.title) + "</a>"
            : d.finalQuestionCount > 0
              ? ' <a class="btn btn--ghost btn--sm" href="/certification/final">Last module — sit the final examination</a>'
              : "") +
        "</p></div>" +
      "</div>" +
      '<p style="margin-top:26px"><a class="link-arrow" href="/certification">All modules</a></p>';
  }

  /* --- the assessment --------------------------------------------------- */

  /**
   * The final paper, shaped like a module so that one set of screens serves
   * both. `key: null` is what the API means by "the final examination" — the
   * same null the attempt records carry — so nothing below has to special-case
   * the request itself, only the wording around it.
   */
  function finalPaperOf(d) {
    return {
      key: null,
      title: "Final examination",
      position: null,
      questionCount: d.finalQuestionCount,
      objectives: [],
      body: "",
    };
  }

  function isFinal(m) {
    return m.key === null;
  }

  /** Where "back" goes from a paper: its module, or the programme. */
  function backHref(m) {
    return isFinal(m) ? "/certification" : "/certification/" + encodeURIComponent(m.key);
  }

  /**
   * Sitting a module's questions, or the final examination.
   *
   * Three things this deliberately does not do:
   *
   *   It does not mark anything. Every answer goes to the database and the
   *   score comes back; nothing in this file knows which option is right,
   *   because the answer key is never sent here.
   *
   *   It does not tell a learner which questions they got wrong. The API does
   *   not return that, on purpose — per-question marking would let a few
   *   attempts rebuild the key, and the key is what makes the credential
   *   worth holding.
   *
   *   It does not let you submit a half-finished paper by accident. Every
   *   question must be answered, and the count says how many remain.
   */
  function renderAssessment(d, m) {
    document.title = (isFinal(m) ? "Final examination — " : "Assessment — ") + m.title;
    setHero(d, m,
      isFinal(m) ? "Final examination" : "Assessment · module " + m.position,
      m.questionCount + " questions. " + d.programme.passingScore + "% to pass. " +
      (isFinal(m) ? "A pass here is what issues the credential. " : "") +
      "Marked in our database; the answer key never reaches your browser.");

    slot.innerHTML = '<p class="muted">Checking your account…</p>';

    API.me().then(function (who) {
      if (!who) return renderSignIn(d, m);
      loadQuestions(d, m);
    }, function () {
      renderSignIn(d, m);
    });
  }

  function renderSignIn(d, m) {
    slot.innerHTML =
      '<div class="record">' +
        '<div class="record-bar"><span class="ref">Sign in to be assessed</span></div>' +
        '<div class="record-body">' +
          "<p>The lessons are free to read without an account. The assessment needs one, because a " +
          "credential belongs to a person and has to be issued to someone.</p>" +
          '<form class="form" id="cert-signin" style="margin-top:18px" novalidate>' +
            '<div class="field-group"><label for="cert-email">Email</label>' +
              '<input id="cert-email" type="email" autocomplete="email" required></div>' +
            '<div class="field-group"><label for="cert-pass">Password</label>' +
              '<input id="cert-pass" type="password" autocomplete="current-password" required></div>' +
            '<div class="btn-row"><button class="btn btn--gold" type="submit">Sign in and begin</button></div>' +
            '<p class="field-error" id="cert-signin-err" role="alert"></p>' +
          "</form>" +
          '<p class="form-note">No account yet? ' +
            '<a href="/workspace.html" style="color:var(--gold)">Create one here</a>. ' +
            "Accounts are organisation accounts today, so you will be asked for an organisation " +
            "name — your own name is a fine answer if you are an individual.</p>" +
        "</div>" +
      "</div>" +
      '<p style="margin-top:22px"><a class="link-arrow" href="' + esc(backHref(m)) + '">' +
        (isFinal(m) ? "Back to the programme" : "Back to the module") + "</a></p>";

    document.getElementById("cert-signin").addEventListener("submit", function (e) {
      e.preventDefault();
      var err = document.getElementById("cert-signin-err");
      err.textContent = "Signing in…";
      API.signIn(document.getElementById("cert-email").value, document.getElementById("cert-pass").value)
        .then(function () { return API.me(); })
        .then(function () { loadQuestions(d, m); },
              function (e2) { err.textContent = (e2 && e2.message) || "That did not sign you in."; });
    });
  }

  function loadQuestions(d, m) {
    slot.innerHTML = '<p class="muted">Loading the questions…</p>';
    Promise.all([
      API.certification.assessment(PROGRAMME, m.key),
      API.certification.attempts(PROGRAMME).then(null, function () { return { attempts: [] }; }),
    ]).then(function (both) {
      renderPaper(d, m, both[0].questions, (both[1].attempts || []).filter(function (a) {
        return a.moduleKey === m.key;
      }));
    }, function (err) {
      slot.innerHTML = '<div class="note"><p class="note-head">The assessment could not be loaded</p><p>' +
        esc((err && err.message) || "The service did not answer.") + "</p></div>";
    });
  }

  /**
   * A learner who has already passed the final examination.
   *
   * Reached two ways: straight after the passing attempt, and on any later
   * visit to the examination, because once someone has passed, serving them
   * the paper again would be asking them to re-earn something they hold.
   *
   * The claim itself sends no name and no score. The database reads the
   * passing attempt from their record and the name from their account, so
   * this screen cannot ask for a credential that was not earned. Claiming
   * twice returns the same credential rather than issuing a second.
   */
  function renderClaim(d, m, past) {
    document.title = "Your credential — " + d.programme.name;
    setHero(d, { title: "You passed" }, "Final examination",
      "The credential is issued from your passing attempt, in your account's name.");

    slot.innerHTML =
      '<div class="record">' +
        '<div class="record-bar">' +
          '<span class="chip chip--verified">Passed</span>' +
          '<span class="ref">' + esc(d.programme.name) + "</span>" +
        "</div>" +
        '<div class="record-body">' +
          "<p>You passed the final examination. The credential carries the full name on your " +
          "account, because a certificate in someone else's name is worth nothing to either of " +
          "you — add or correct your name in the workspace before you claim if it is wrong.</p>" +
          '<div class="btn-row" style="margin-top:18px">' +
            '<button class="btn btn--gold" type="button" id="cert-claim">Issue my credential</button> ' +
            '<a class="btn btn--ghost btn--sm" href="/workspace.html">Check the name on my account</a>' +
          "</div>" +
          '<p class="field-error" id="cert-claim-err" role="alert"></p>' +
        "</div>" +
      "</div>" +
      '<div id="cert-credential"></div>' +
      '<p style="margin-top:22px"><a class="link-arrow" href="/certification">All modules</a></p>';

    document.getElementById("cert-claim").addEventListener("click", function () {
      var btn = document.getElementById("cert-claim");
      var err = document.getElementById("cert-claim-err");
      err.textContent = "";
      btn.disabled = true;
      btn.textContent = "Issuing…";
      API.certification.claim(PROGRAMME).then(function (res) {
        btn.textContent = "Issued";
        renderCredential(res.credential);
      }, function (e) {
        btn.disabled = false;
        btn.textContent = "Issue my credential";
        err.textContent = (e && e.message) || "The credential could not be issued.";
      });
    });
  }

  /**
   * The issued credential: its public address, and the certificate.
   *
   * Both links are public on purpose. A credential an employer has to sign up
   * to check is a picture of a credential.
   */
  function renderCredential(c) {
    var box = document.getElementById("cert-credential");
    if (!box) return;
    box.innerHTML =
      '<div class="record" style="margin-top:22px">' +
        '<div class="record-bar">' +
          '<span class="chip chip--verified">' + (c.newlyIssued ? "Issued" : "Already issued") + "</span>" +
          '<span class="ref">' + esc(c.publicId) + "</span>" +
        "</div>" +
        '<div class="record-body">' +
          '<dl class="sheet-rows" style="margin:0 0 16px">' +
            '<div class="sheet-row"><dt>Credential ID</dt><dd><code>' + esc(c.publicId) + "</code></dd></div>" +
            '<div class="sheet-row"><dt>Anyone can verify it at</dt><dd><a href="' + esc(c.verificationUrl) +
              '">' + esc(c.verificationUrl) + "</a></dd></div>" +
          "</dl>" +
          '<div class="btn-row">' +
            '<a class="btn btn--gold btn--sm" href="' + esc(c.certificateUrl) + '">Download the certificate</a> ' +
            '<a class="btn btn--ghost btn--sm" href="' + esc(c.verificationUrl) + '">See the public record</a>' +
          "</div>" +
          '<p class="form-note" style="margin-top:16px">The public record shows your name, the ' +
          "programme and whether the credential is current. It does not show your examination " +
          "score: a verifier needs to know you passed, not by how much.</p>" +
        "</div>" +
      "</div>";
    // "nearest", not "start": the site header is sticky, and starting the
    // scroll at the box puts its first line underneath it.
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderPaper(d, m, questions, past) {
    // Someone who has already passed is not asked to sit it again.
    if (isFinal(m) && past.some(function (a) { return a.passed; })) {
      renderClaim(d, m, past);
      return;
    }

    /*
     * The attempt cap is enforced in the database, which is where it belongs.
     * Checking it here as well is not duplication of the rule — it is the
     * difference between telling someone their attempts are used up and
     * letting them answer eighteen questions before the submit button tells
     * them. If the two ever disagree, the database wins: the submit fails and
     * its message is shown.
     */
    var cap = d.programme.maxAttempts;
    if (cap !== null && past.length >= cap) {
      var best = past.reduce(function (a, b) { return b.score > a.score ? b : a; }, past[0]);
      slot.innerHTML =
        '<div class="record">' +
          '<div class="record-bar"><span class="chip chip--flagged">No attempts left</span>' +
            '<span class="ref">' + esc(past.length) + " of " + esc(cap) + "</span></div>" +
          '<div class="record-body">' +
            "<p>You have used every attempt this programme allows for " +
            (isFinal(m) ? "the final examination" : "this module") + ". Your best result was " +
            esc(best.score) + "%" + (best.passed ? ", which passed." : ", which did not pass.") + "</p>" +
            '<p class="form-note" style="margin-top:14px">The cap exists because unlimited attempts ' +
            "against a fixed set of questions is not a generous policy, it is a brute-force budget. " +
            "If you believe something went wrong, write to us and a person will look at it.</p>" +
            '<p style="margin-top:14px"><a class="btn btn--ghost btn--sm" href="/contact.html">Contact us</a></p>' +
          "</div>" +
        "</div>" +
        '<p style="margin-top:22px"><a class="link-arrow" href="' + esc(backHref(m)) + '">' +
          (isFinal(m) ? "Back to the programme" : "Back to the module") + "</a></p>";
      return;
    }

    var history = past.length
      ? '<div class="record" style="margin-bottom:26px">' +
          '<div class="record-bar"><span class="ref">Your attempts at ' +
            (isFinal(m) ? "the final examination" : "this module") + "</span>" +
            (cap === null ? "" : '<span class="ref">' + esc(cap - past.length) + " left</span>") +
          "</div>" +
          '<div class="record-body"><dl class="sheet-rows" style="margin:0">' +
            past.map(function (a) {
              return '<div class="sheet-row"><dt>Attempt ' + esc(a.attemptNumber) + "</dt><dd>" +
                esc(a.score) + "% — " + (a.passed ? "passed" : "not passed") + "</dd></div>";
            }).join("") +
          "</dl></div></div>"
      : "";

    var paper = questions.map(function (q) {
      var options = (q.options || []).map(function (o) {
        var type = q.kind === "multiple" ? "checkbox" : "radio";
        var id = "q-" + q.questionId + "-" + o.key;
        return '<li style="list-style:none;margin:0 0 10px"><label for="' + esc(id) + '" style="display:flex;gap:10px;align-items:flex-start;cursor:pointer">' +
          '<input type="' + type + '" id="' + esc(id) + '" name="q-' + esc(q.questionId) + '" value="' + esc(o.key) + '" style="margin-top:5px">' +
          "<span>" + inline(o.text) + "</span></label></li>";
      }).join("");
      return '<div class="record" data-question="' + esc(q.questionId) + '" style="margin-bottom:18px">' +
        '<div class="record-bar">' +
          '<span class="ref">Question ' + esc(q.ordinal) + "</span>" +
          '<span class="ref">' + (q.kind === "multiple" ? "Select all that apply" : "One answer") + "</span>" +
        "</div>" +
        '<div class="record-body"><p style="margin-top:0"><strong>' + inline(q.prompt) + "</strong></p>" +
        '<ul style="margin:14px 0 0;padding:0">' + options + "</ul></div></div>";
    }).join("");

    slot.innerHTML =
      history +
      (isFinal(m)
        ? '<div class="note" style="margin-bottom:26px"><p class="note-head">This is the examination</p>' +
          "<p>A pass here issues the credential; nothing else does. " +
          (cap === null ? "" : "You have " + esc(cap - past.length) + " of " + esc(cap) + " attempts left. ") +
          "The questions cover all " + esc(d.modules.length) +
          " modules, including the parts that are easy to misread.</p></div>"
        : "") +
      '<form id="cert-paper">' + paper +
        '<div class="record"><div class="record-body">' +
          '<p id="cert-remaining" class="form-note" style="margin:0 0 14px"></p>' +
          '<button class="btn btn--gold" type="submit" id="cert-submit">Submit for marking</button>' +
          '<p class="field-error" id="cert-paper-err" role="alert"></p>' +
        "</div></div>" +
      "</form>" +
      '<p style="margin-top:22px"><a class="link-arrow" href="' + esc(backHref(m)) + '">' +
        (isFinal(m) ? "Back to the programme" : "Back to the module") + "</a></p>";

    var form = document.getElementById("cert-paper");
    var remaining = document.getElementById("cert-remaining");
    var submit = document.getElementById("cert-submit");

    function unanswered() {
      return questions.filter(function (q) {
        return form.querySelectorAll('input[name="q-' + q.questionId + '"]:checked').length === 0;
      }).length;
    }
    function refresh() {
      var left = unanswered();
      submit.disabled = left > 0;
      remaining.textContent = left === 0
        ? "All " + questions.length + " answered."
        : left + " of " + questions.length + " still to answer.";
    }
    form.addEventListener("change", refresh);
    refresh();

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var err = document.getElementById("cert-paper-err");
      err.textContent = "";
      submit.disabled = true;
      submit.textContent = "Marking…";

      var responses = questions.map(function (q) {
        var picked = [];
        form.querySelectorAll('input[name="q-' + q.questionId + '"]:checked')
          .forEach(function (el) { picked.push(el.value); });
        return { questionId: q.questionId, keys: picked };
      });

      API.certification.submit(PROGRAMME, m.key, responses).then(function (res) {
        renderResult(d, m, res.attempt);
      }, function (e2) {
        submit.disabled = false;
        submit.textContent = "Submit for marking";
        err.textContent = (e2 && e2.message) || "The marking service did not answer.";
      });
    });
  }

  function renderResult(d, m, attempt) {
    var passed = attempt.passed;

    // A passing FINAL attempt leads straight to the claim: that is the whole
    // point of the examination, and making someone navigate back to find it
    // would be hiding the thing they just earned.
    if (passed && isFinal(m)) {
      renderClaim(d, m, [attempt]);
      return;
    }

    var retry = isFinal(m) ? "/certification/final" : "/certification/" + encodeURIComponent(m.key) + "/assessment";
    slot.innerHTML =
      '<div class="record">' +
        '<div class="record-bar">' +
          '<span class="chip ' + (passed ? "chip--verified" : "chip--flagged") + '">' +
            (passed ? "Passed" : "Not passed") + "</span>" +
          '<span class="ref">Attempt ' + esc(attempt.attemptNumber) + "</span>" +
        "</div>" +
        '<div class="record-body">' +
          '<p style="font-size:1.6rem;margin:0 0 .5rem"><strong>' + esc(attempt.score) + "%</strong>" +
          '<span class="muted" style="font-size:1rem"> · ' + esc(attempt.pointsAwarded) + " of " +
            esc(attempt.pointsPossible) + " points</span></p>" +
          "<p>" + (passed
            ? "You passed this module. It is recorded against your account."
            : "You did not reach " + esc(d.programme.passingScore) + "% this time.") + "</p>" +
          '<p class="form-note" style="margin-top:14px">We do not tell you which questions you got ' +
          "wrong. Per-question marking would let a few attempts rebuild the answer key, and the key " +
          "is what makes the credential worth holding. Re-read " +
          (isFinal(m) ? "the modules" : "the module") + " and try again.</p>" +
          '<div class="btn-row" style="margin-top:18px">' +
            '<a class="btn btn--ghost btn--sm" href="' + esc(backHref(m)) + '">' +
              (isFinal(m) ? "Re-read the modules" : "Re-read the module") + "</a> " +
            '<a class="btn btn--ghost btn--sm" href="' + esc(retry) + '">Try again</a> ' +
            '<a class="btn btn--gold btn--sm" href="/certification">All modules</a>' +
          "</div>" +
        "</div>" +
      "</div>" +
      (isFinal(m)
        ? ""
        : '<div class="note" style="margin-top:24px"><p class="note-head">About the certificate</p>' +
          "<p>Module results are recorded, but a certificate is issued from the programme's FINAL " +
          "examination rather than from any single module. " +
          (d.finalQuestionCount > 0
            ? 'It is open: <a href="/certification/final" style="color:var(--gold)">sit it here</a> ' +
              "once you have read the modules."
            : "It is not open yet, so no credential can be issued to anyone.") +
          "</p></div>");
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

  function routeFromPath() {
    var m = window.location.pathname.match(/\/certification\/([^/?#]+)(\/assessment)?/);
    if (m) return { module: decodeURIComponent(m[1]), assess: Boolean(m[2]) };
    var q = new URLSearchParams(window.location.search);
    return { module: q.get("m"), assess: q.get("assess") === "1" };
  }

  /**
   * Resolve the URL against the programme that actually came back.
   *
   * `/certification/final` is the examination, but a module is looked up
   * first: if a programme ever ships a module whose key is literally "final",
   * its lesson wins and the examination moves to the query form. A real
   * module is content someone wrote; the word "final" is a convention of this
   * file, and content outranks convention.
   */
  function dispatch(d, where) {
    if (!where.module) { renderOverview(d); return; }

    var m = null;
    for (var i = 0; i < d.modules.length; i++) if (d.modules[i].key === where.module) m = d.modules[i];

    if (m) {
      if (where.assess) renderAssessment(d, m);
      else renderModule(d, where.module);
      return;
    }

    if (where.module === "final") {
      if (d.finalQuestionCount === 0) {
        slot.innerHTML =
          '<div class="note"><p class="note-head">The final examination is not open yet</p>' +
          "<p>There is no examination in the database for this programme, so there is nothing to " +
          'sit and no credential to issue. <a href="/certification" style="color:var(--gold)">Read ' +
          "the modules</a> in the meantime.</p></div>";
        return;
      }
      renderAssessment(d, finalPaperOf(d));
      return;
    }

    renderNotFound(where.module);
  }

  API.certification.curriculum(PROGRAMME).then(function (d) {
    dispatch(d, routeFromPath());
  }, renderUnavailable);
})();

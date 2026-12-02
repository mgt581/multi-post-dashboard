// Microsoft Clarity heatmaps and session replays, only after the person taps "Allow".
// Works on the website and inside the Android app (which shows these same pages).
// Everything people type (inputs, text boxes) is masked so it is never recorded.
(function () {
  "use strict";
  var PROJECT_ID = "zmi0fsewjz"; // Clarity project "MultiPost"
  var KEY = "mp_analytics_consent";
  var loaded = false;

  function get() { try { return localStorage.getItem(KEY); } catch (_) { return null; } }
  function set(value) { try { localStorage.setItem(KEY, value); } catch (_) {} }

  function maskTyping(root) {
    var nodes = (root || document).querySelectorAll ? (root || document).querySelectorAll("input, textarea, select, [contenteditable]") : [];
    for (var i = 0; i < nodes.length; i++) nodes[i].setAttribute("data-clarity-mask", "True");
  }

  function load() {
    if (loaded) return;
    loaded = true;
    maskTyping(document);
    if (window.MutationObserver) {
      new MutationObserver(function (list) {
        for (var i = 0; i < list.length; i++) {
          for (var j = 0; j < list[i].addedNodes.length; j++) {
            var n = list[i].addedNodes[j];
            if (n.nodeType !== 1) continue;
            if (/^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) || n.isContentEditable) n.setAttribute("data-clarity-mask", "True");
            maskTyping(n);
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    }
    (function (c, l, a, r, i, t, y) {
      c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
      t = l.createElement(r); t.async = 1; t.src = "https://www.clarity.ms/tag/" + i;
      y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y);
    })(window, document, "clarity", "script", PROJECT_ID);
    window.clarity("consent");
  }

  // Lets the privacy page offer "change my choice".
  window.mpResetAnalyticsConsent = function () {
    try { localStorage.removeItem(KEY); } catch (_) {}
    location.reload();
  };

  function showPrompt() {
    if (document.getElementById("mp-analytics")) return;
    var css = document.createElement("style");
    css.textContent =
      "#mp-analytics{position:fixed;left:16px;right:16px;bottom:16px;z-index:2147482999;max-width:560px;margin:0 auto;" +
      "background:#0b1829;color:#e2e8f0;border:1px solid rgba(255,255,255,.14);border-radius:16px;padding:16px 18px;" +
      "box-shadow:0 18px 50px rgba(0,0,0,.45);font:14px/1.5 Manrope,system-ui,-apple-system,sans-serif}" +
      "#mp-analytics p{margin:0 0 12px}#mp-analytics a{color:#7dd3fc}" +
      "#mp-analytics .row{display:flex;gap:10px;flex-wrap:wrap}" +
      "#mp-analytics button{flex:1;min-width:120px;padding:11px 14px;border-radius:11px;font:inherit;font-weight:800;cursor:pointer;border:1px solid rgba(255,255,255,.14)}" +
      "#mp-analytics .yes{background:linear-gradient(135deg,#7c3aed,#0ea5e9);color:#fff;border:0}" +
      "#mp-analytics .no{background:rgba(255,255,255,.06);color:#fff}";
    document.head.appendChild(css);
    var box = document.createElement("div");
    box.id = "mp-analytics";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Help improve MultiPost");
    box.innerHTML =
      "<p><strong>Help us improve MultiPost?</strong> We'd like to see where people tap and scroll (using Microsoft Clarity cookies) " +
      "so we can make the app easier. We never record what you type. <a href=\"privacy.html#analytics\">Learn more</a></p>" +
      '<div class="row"><button type="button" class="no">No thanks</button>' +
      '<button type="button" class="yes">Allow</button></div>';
    document.body.appendChild(box);
    box.querySelector(".yes").addEventListener("click", function () { set("granted"); box.remove(); load(); });
    box.querySelector(".no").addEventListener("click", function () { set("denied"); box.remove(); });
  }

  // Don't stack on top of the ads cookie banner: wait until it has been answered.
  function whenReady() {
    if (!document.getElementById("mp-consent")) return showPrompt();
    if (!window.MutationObserver) return;
    var obs = new MutationObserver(function () {
      if (!document.getElementById("mp-consent")) { obs.disconnect(); showPrompt(); }
    });
    obs.observe(document.body, { childList: true });
  }

  var choice = get();
  if (choice === "granted") {
    if (document.body) load(); else document.addEventListener("DOMContentLoaded", load);
  } else if (choice !== "denied") {
    // Give the ads banner (meta-pixel.js, also deferred) a moment to appear first.
    var start = function () { setTimeout(whenReady, 300); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
  }
})();

// Counts how far people get on the way to their first post, so we can see which step loses them.
// Each step is counted once per browser session, as an anonymous daily total (no user details).
(function () {
  var STEPS = ["connect_card", "connect_click", "first_post_card", "first_post_click", "choose_type", "video_page", "image_page",
    "video_picked", "image_picked", "ai_caption", "publish_pressed"];

  function apiBase() {
    var host = window.location.hostname;
    if (host === "multipostapp.co.uk" || host === "www.multipostapp.co.uk") return "/api";
    if (host.endsWith(".pages.dev")) return "https://multipost-seo-worker-preview.alexbryant.workers.dev/api";
    return "https://multipost-seo-worker.alexbryant.workers.dev/api";
  }

  function step(name) {
    if (STEPS.indexOf(name) < 0) return;
    var key = "mp_step_" + name;
    try { if (sessionStorage.getItem(key) === "1") return; sessionStorage.setItem(key, "1"); } catch (_) {}
    try { fetch(apiBase() + "/step?s=" + name, { method: "POST", keepalive: true, mode: "no-cors" }).catch(function () {}); } catch (_) {}
  }
  window.mpStep = step;

  var page = (window.location.pathname.split("/").pop() || "").toLowerCase();
  if (page === "publish-choice.html") step("choose_type");
  if (page === "create-post.html") step("video_page");
  if (page === "uploadimages.html") step("image_page");

  document.addEventListener("change", function (e) {
    var el = e.target;
    if (!el || el.type !== "file" || !el.files || !el.files.length) return;
    var accept = String(el.accept || "");
    if (/video/.test(accept)) step("video_picked");
    else if (page === "uploadimages.html") step("image_picked");
  }, true);

  document.addEventListener("click", function (e) {
    var el = e.target && e.target.closest ? e.target.closest("button, a") : null;
    if (!el) return;
    if (el.id === "firstPostLink") step("first_post_click");
    if (el.id === "generateBtn") step("ai_caption");
    if (/^publish[A-Za-z]*\(\)$/.test(String(el.getAttribute("onclick") || ""))) step("publish_pressed");
  }, true);

  function watchCard() {
    var card = document.getElementById("firstPostCard");
    if (!card) return;
    var check = function () { if (!card.hidden) step("first_post_card"); };
    check();
    if (window.MutationObserver) new MutationObserver(check).observe(card, { attributes: true, attributeFilter: ["hidden"] });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchCard); else watchCard();
})();

/* leafsong-banner.js
   One-time popup: "temporarily hosted by Leafsong until Ethan gets everything sorted out".
   Standalone (touches nothing in the chat engine or its integrity regions). ES5, no flexbox,
   no emoji glyphs, so it renders on Kobo too. Works on the sign-in screen and inside the app. */
(function () {
  var MESSAGE_TITLE = "Heads up!";
  var MESSAGE_BODY = "This site is temporarily being hosted by Leafsong until Ethan gets everything sorted out. Thanks for your patience!";
  var STORAGE_KEY = "kc_leafsong_banner_v1";  /* change v1 -> v2 to show it again to everyone */
  var SHOW_EVERY_LOAD = false;                  /* true = show on every page load */

  function seen() { try { return window.localStorage.getItem(STORAGE_KEY) === "1"; } catch (e) { return false; } }
  function remember() { try { window.localStorage.setItem(STORAGE_KEY, "1"); } catch (e) {} }

  function show() {
    var wrap, card, h, p, btn;
    if (document.getElementById("kcLeafBanner")) { return; }
    if (!SHOW_EVERY_LOAD && seen()) { return; }

    wrap = document.createElement("div");
    wrap.id = "kcLeafBanner";
    wrap.setAttribute("style", "position:fixed;left:0;top:0;right:0;bottom:0;z-index:2100000;background:rgba(0,0,0,0.5);text-align:center;overflow:auto;");

    card = document.createElement("div");
    card.setAttribute("style", "display:inline-block;width:88%;max-width:380px;margin-top:18%;padding:18px;background:#ffffff;color:#0f0f0f;border:2px solid #0f0f0f;border-radius:16px;text-align:left;font-family:Roboto,'Helvetica Neue',Arial,sans-serif;box-sizing:border-box;");

    h = document.createElement("div");
    h.setAttribute("style", "font-size:20px;line-height:26px;font-weight:700;margin-bottom:8px;");
    h.appendChild(document.createTextNode(MESSAGE_TITLE));

    p = document.createElement("div");
    p.setAttribute("style", "font-size:15px;line-height:21px;margin-bottom:14px;");
    p.appendChild(document.createTextNode(MESSAGE_BODY));

    btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("style", "display:block;width:100%;height:44px;border:2px solid #0f0f0f;border-radius:22px;background:#0f0f0f;color:#ffffff;font-size:15px;font-weight:700;padding:0;margin:0;font-family:inherit;");
    btn.appendChild(document.createTextNode("Got it"));
    btn.onclick = function () {
      remember();
      if (wrap.parentNode) { wrap.parentNode.removeChild(wrap); }
      return false;
    };

    card.appendChild(h); card.appendChild(p); card.appendChild(btn);
    wrap.appendChild(card);
    document.body.appendChild(wrap);
  }

  if (document.readyState === "complete" || document.readyState === "interactive") { show(); }
  else if (document.addEventListener) { document.addEventListener("DOMContentLoaded", show, false); }
  else { window.onload = show; }
})();

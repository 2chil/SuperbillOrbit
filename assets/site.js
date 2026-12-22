/* SuperbillOrbit — tiny navigation helper for static pages (no tracking, no network). */
(function () {
  "use strict";
  var t = document.getElementById("navToggle");
  var n = document.getElementById("siteNav");
  if (t && n) {
    t.addEventListener("click", function () {
      var open = n.classList.toggle("open");
      t.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }
})();

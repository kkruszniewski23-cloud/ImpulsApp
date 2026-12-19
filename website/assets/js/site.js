/* Impuls – impulsapp.pl. Tylko menu na telefonach i rok w stopce.
   Bez analityki, ciasteczek i zewnętrznych skryptów.
   Ładowany w <head> bez "defer": klasa "js" ustawia się przed pierwszym
   malowaniem strony, a obsługa menu startuje po wczytaniu dokumentu. */
(function () {
  "use strict";

  var root = document.documentElement;
  root.classList.remove("no-js");
  root.classList.add("js");

  function init() {
    var button = document.querySelector(".menu-btn");
    var nav = document.getElementById("site-nav");

    function setOpen(open) {
      nav.classList.toggle("is-open", open);
      button.setAttribute("aria-expanded", open ? "true" : "false");
    }

    if (button && nav) {
      button.addEventListener("click", function () {
        setOpen(button.getAttribute("aria-expanded") !== "true");
      });
      nav.addEventListener("click", function (event) {
        if (event.target.closest && event.target.closest("a")) setOpen(false);
      });
      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && button.getAttribute("aria-expanded") === "true") {
          setOpen(false);
          button.focus();
        }
      });
      window.addEventListener("resize", function () {
        if (window.innerWidth > 900) setOpen(false);
      });
    }

    var years = document.querySelectorAll("[data-year]");
    for (var i = 0; i < years.length; i++) {
      years[i].textContent = String(new Date().getFullYear());
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

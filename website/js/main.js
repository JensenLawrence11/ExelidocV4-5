(() => {
  "use strict";

  const header = document.getElementById("site-header");
  const toggle = document.querySelector(".nav-toggle");
  const nav = document.getElementById("site-nav");

  if (header && !header.classList.contains("site-header--solid")) {
    const syncHeader = () => header.classList.toggle("is-scrolled", window.scrollY > 8);
    syncHeader();
    window.addEventListener("scroll", syncHeader, { passive: true });
  }

  if (header && toggle && nav) {
    const setOpen = (open) => {
      header.classList.toggle("nav-open", open);
      toggle.setAttribute("aria-expanded", String(open));
    };
    toggle.addEventListener("click", () => setOpen(toggle.getAttribute("aria-expanded") !== "true"));
    nav.addEventListener("click", (event) => {
      if (event.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setOpen(false);
    });
    window.matchMedia("(min-width: 901px)").addEventListener("change", (event) => {
      if (event.matches) setOpen(false);
    });
  }

  initTour(document.querySelector(".tour"));
  showCheckoutReturnNotice();

  function initTour(tour) {
    if (!tour) return;
    const tabs = Array.from(tour.querySelectorAll('[role="tab"]'));
    const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
    if (!tabs.length || panels.some((panel) => !panel)) return;
    tour.setAttribute("data-enhanced", "");

    const activate = (tab, focus = false) => {
      tabs.forEach((item, index) => {
        const selected = item === tab;
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
        panels[index].classList.toggle("is-active", selected);
      });
      if (focus) tab.focus();
    };

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activate(tab));
      tab.addEventListener("keydown", (event) => {
        const last = tabs.length - 1;
        const targets = {
          ArrowRight: index === last ? 0 : index + 1,
          ArrowLeft: index === 0 ? last : index - 1,
          Home: 0,
          End: last,
        };
        if (!(event.key in targets)) return;
        event.preventDefault();
        activate(tabs[targets[event.key]], true);
      });
    });

    const openFromHash = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const index = panels.findIndex((panel) => panel.id === id);
      if (index < 0) return;
      activate(tabs[index]);
      panels[index].scrollIntoView();
    };

    document.querySelectorAll("[data-tour-link]").forEach((link) => {
      link.addEventListener("click", (event) => {
        const tab = document.getElementById(`tour-tab-${link.dataset.tourLink}`);
        if (!tab) return;
        event.preventDefault();
        activate(tab);
        tour.scrollIntoView();
        window.history.replaceState(null, "", `#tour-${link.dataset.tourLink}`);
      });
    });

    window.addEventListener("hashchange", openFromHash);
    openFromHash();
  }

  function showCheckoutReturnNotice() {
    try {
      const host = document.referrer ? new URL(document.referrer).hostname : "";
      if (host === "stripe.com" || host.endsWith(".stripe.com")) {
        document.querySelectorAll("[data-from-checkout]").forEach((element) => {
          element.hidden = false;
        });
      }
    } catch (error) {
      // A malformed referrer only means the notice stays hidden.
    }
  }
})();

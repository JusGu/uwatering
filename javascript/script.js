import { makeRingChart } from "./d3-ring-chart.js";
import { formatUrl, matchesMember, resolveFragment } from "./helpers.js";

function makeMemberRow(site) {
  const row = document.createElement("div");
  const name = document.createElement("span");
  const year = document.createElement("span");
  const link = document.createElement("a");

  row.className = "member-row";
  name.className = "font-latinRomanCaps";
  name.textContent = site.name;
  year.className = "font-latinRoman";
  year.textContent = site.year;
  link.className = "font-latinMonoRegular underline";
  link.href = site.website;
  link.textContent = formatUrl(site.website);
  row.append(name, year, link);
  return row;
}

function setupDrawer() {
  const dock = document.querySelector(".ring-dock");
  const toggle = document.getElementById("ring-toggle");
  const info = document.getElementById("ring-info");
  const page = document.querySelector(".webring-page");
  const search = dock.querySelector(".search-mobile");
  const viewport = window.visualViewport;

  function setOpen(open) {
    dock.dataset.open = String(open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.querySelector("span").textContent = open ? "CLOSE" : "MORE INFO";
    info.inert = !open;
  }
  toggle.addEventListener("click", () => setOpen(dock.dataset.open === "false"));
  search.addEventListener("focusin", () => setOpen(false));

  new ResizeObserver(() => {
    if (dock.offsetHeight) page.style.setProperty("--dock-height", `${dock.offsetHeight}px`);
  }).observe(dock, { box: "border-box" });

  function keyboardViewport() {
    return viewport?.scale === 1 && search.contains(document.activeElement) ? viewport : null;
  }

  let frame;
  let inset = 0;
  let openingScroll;
  let restoreTimer;

  function cancelScrollRestore() {
    clearTimeout(restoreTimer);
    openingScroll = undefined;
  }

  function rememberScroll() {
    openingScroll ??= window.scrollY;
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(cancelScrollRestore, 600);
  }

  function restoreScrollAfterOpening() {
    if (openingScroll === undefined || !inset || !keyboardViewport()) return;
    clearTimeout(restoreTimer);
    restoreTimer = setTimeout(() => {
      const top = openingScroll;
      cancelScrollRestore();
      if (inset && keyboardViewport() && window.scrollY !== top) {
        window.scrollTo({ top, behavior: "instant" });
      }
    }, 180);
  }

  search.querySelector("input").addEventListener("pointerdown", () => {
    if (!search.contains(document.activeElement)) rememberScroll();
  });
  search.addEventListener("focusin", () => {
    if (!inset) rememberScroll();
  });
  search.addEventListener("focusout", cancelScrollRestore);
  search.addEventListener("input", cancelScrollRestore);
  window.addEventListener("scroll", restoreScrollAfterOpening, { passive: true });
  window.addEventListener("touchmove", cancelScrollRestore, { passive: true });
  window.addEventListener("wheel", cancelScrollRestore, { passive: true });

  function updateInset() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const visible = keyboardViewport();
      const next = visible ? Math.max(0, window.innerHeight - visible.height - visible.offsetTop) : 0;
      if (next !== inset) {
        inset = next;
        page.style.setProperty("--keyboard-inset", `${inset}px`);
      }
      restoreScrollAfterOpening();
    });
  }
  viewport?.addEventListener("resize", updateInset);
  viewport?.addEventListener("scroll", updateInset);
  search.addEventListener("focusin", updateInset);
  search.addEventListener("focusout", updateInset);

  return function revealMatch(row, behavior) {
    if (!dock.offsetHeight) {
      row.scrollIntoView({ block: "center", behavior });
      return;
    }

    const visible = keyboardViewport();
    const top = visible?.offsetTop ?? 0;
    const bottom = Math.min(dock.getBoundingClientRect().top, visible ? top + visible.height : window.innerHeight);
    const rect = row.getBoundingClientRect();
    if (bottom > top && (rect.top < top || rect.bottom > bottom)) {
      window.scrollBy({ top: (rect.top + rect.bottom - top - bottom) / 2, behavior });
    }
  };
}

document.addEventListener("DOMContentLoaded", () => {
  const sites = webringData.sites;
  const fragment = resolveFragment(location.hash, sites);
  if (fragment.destination) {
    location.assign(fragment.destination);
    return;
  }

  console.log(
    "%c👋 Hey there" +
      "\n\n%cLooks like you're poking around in the console. Why not add your site to the webring?" +
      "\n\n%c→ https://github.com/JusGu/uwatering",
    "font-size: 18px; font-weight: bold; color: #FF3366;",
    "font-size: 14px; color: #00FF00;",
    "font-size: 14px; color: #3399FF; text-decoration: underline;"
  );

  const desktop = window.matchMedia("(min-width: 1024px)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const inputs = [...document.querySelectorAll(".member-search input")];
  const list = document.getElementById("webring-list");
  const status = document.getElementById("search-status");
  const rows = sites.map(makeMemberRow);
  list.replaceChildren(...rows);

  const revealMatch = setupDrawer();
  const chartContainer = document.getElementById("chart-container");
  function placeChart() {
    const host = document.getElementById(desktop.matches ? "ring-desktop" : "ring-mobile");
    host.append(chartContainer);
  }
  placeChart();
  desktop.addEventListener("change", placeChart);
  const chart = window.d3 ? makeRingChart(window.d3, chartContainer, sites, reducedMotion) : null;

  function search(value, scroll = false) {
    for (const input of inputs) {
      if (input.value !== value) input.value = value;
      input.nextElementSibling.hidden = !value;
    }

    const query = value.trim();
    const matches = sites.map(site => Boolean(query && matchesMember(site, query)));
    const firstMatch = matches.indexOf(true);
    const noResults = Boolean(query && firstMatch === -1);
    rows.forEach((row, index) => {
      row.toggleAttribute("data-match", matches[index]);
      row.hidden = noResults;
    });
    const message = noResults ? "No matching members." : "";
    if (status.textContent !== message) status.textContent = message;
    chart?.highlight(matches, Boolean(query));

    if (scroll && firstMatch !== -1) {
      revealMatch(rows[firstMatch], reducedMotion.matches ? "instant" : "smooth");
    }
  }

  for (const input of inputs) {
    input.addEventListener("input", () => search(input.value, true));
    input.nextElementSibling.addEventListener("click", () => {
      search("");
      input.focus({ preventScroll: true });
    });
  }

  window.addEventListener("hashchange", () => {
    const next = resolveFragment(location.hash, sites);
    if (next.destination) location.assign(next.destination);
    else search(next.query, true);
  });
  search(fragment.query, true);
});

import { formatUrl, matchesMember, resolveFragment } from "./helpers.js";

function loadD3() {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://d3js.org/d3.v7.min.js";
    script.addEventListener("load", () => resolve(window.d3), { once: true });
    script.addEventListener("error", () => {
      script.remove();
      reject(new Error("Could not load D3."));
    }, { once: true });
    document.head.append(script);
  });
}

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

function setupDrawer(desktop, list, scheduleVisibleFocus, onOpen) {
  const dock = document.querySelector(".ring-dock");
  const toggle = document.getElementById("ring-toggle");
  const info = document.getElementById("ring-info");
  const search = document.querySelector(".search-mobile");
  const viewport = window.visualViewport;

  function setOpen(open) {
    dock.dataset.open = String(open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.lastElementChild.textContent = open ? "CLOSE" : "MORE INFO";
    info.inert = !open;
    if (open && !desktop.matches) onOpen();
    scheduleVisibleFocus();
  }
  toggle.addEventListener("click", () => setOpen(dock.dataset.open === "false"));

  function revealMatch(row, behavior) {
    if (desktop.matches) {
      row.scrollIntoView({ block: "center", behavior });
      return;
    }

    const { top, bottom } = list.getBoundingClientRect();
    const visibleBottom = viewport && viewport.scale === 1
      ? Math.min(bottom, viewport.offsetTop + viewport.height)
      : bottom;
    const rect = row.getBoundingClientRect();
    if (visibleBottom > top && (rect.top < top || rect.bottom > visibleBottom)) {
      const maxTop = Math.max(0, list.scrollHeight - list.clientHeight);
      const targetTop = Math.min(
        maxTop,
        Math.max(0, list.scrollTop + (rect.top + rect.bottom - top - visibleBottom) / 2)
      );
      list.scrollTo({ top: targetTop, behavior });
    }
  }

  if (viewport) {
    let frame;
    let keyboardInset = 0;
    function syncListViewport() {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        scheduleVisibleFocus();
        const inset = !desktop.matches && viewport.scale === 1
          ? Math.max(0, Math.ceil(list.getBoundingClientRect().bottom - (viewport.offsetTop + viewport.height)))
          : 0;
        if (inset === keyboardInset) return;

        if (inset === 0) list.style.removeProperty("--keyboard-inset");
        else list.style.setProperty("--keyboard-inset", `${inset}px`);

        const grew = inset > keyboardInset;
        keyboardInset = inset;
        if (grew && search.contains(document.activeElement)) {
          const match = list.querySelector("[data-match]");
          if (match) revealMatch(match, "instant");
        }
      });
    }
    viewport.addEventListener("resize", syncListViewport);
    viewport.addEventListener("scroll", syncListViewport);
    desktop.addEventListener("change", syncListViewport);
    syncListViewport();
  }

  return revealMatch;
}

function initDirectory() {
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
  const memberList = document.querySelector(".member-list");
  const status = document.getElementById("search-status");
  const rows = sites.map(makeMemberRow);
  list.replaceChildren(...rows);

  const chartContainer = document.getElementById("chart-container");
  function placeChart() {
    const host = document.getElementById(desktop.matches ? "ring-desktop" : "ring-mobile");
    host.append(chartContainer);
  }

  let chart;
  let chartPromise;
  let hasActiveQuery = false;
  let matches = [];
  let lastVisibleItems = [];
  let visibleFocusFrame;
  function scheduleVisibleFocus() {
    if (!chart || hasActiveQuery || visibleFocusFrame !== undefined) return;
    visibleFocusFrame = requestAnimationFrame(() => {
      visibleFocusFrame = undefined;
      if (hasActiveQuery) return;

      let top = 0;
      let bottom = window.innerHeight;
      if (!desktop.matches) {
        ({ top, bottom } = memberList.getBoundingClientRect());
        const viewport = window.visualViewport;
        if (viewport && viewport.scale === 1) {
          top = Math.max(top, viewport.offsetTop);
          bottom = Math.min(bottom, viewport.offsetTop + viewport.height);
        }
      }

      const items = [];
      if (top < bottom) {
        rows.forEach((row, index) => {
          const rect = row.getBoundingClientRect();
          const overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
          if (overlap > 0 && rect.height > 0) items.push({ index, weight: Math.min(1, overlap / rect.height) });
        });
      }
      if (items.length === lastVisibleItems.length && items.every(({ index, weight }, i) =>
        index === lastVisibleItems[i].index && weight === lastVisibleItems[i].weight
      )) return;
      lastVisibleItems = items;
      chart.focusVisible(items);
    });
  }

  function loadChart() {
    chartPromise ??= Promise.all([
      window.d3 || loadD3(),
      import("./d3-ring-chart.js"),
    ]).then(([d3, { makeRingChart }]) => {
      chart = makeRingChart(d3, chartContainer, sites, reducedMotion);
      chart.highlight(matches, hasActiveQuery);
      memberList.addEventListener("scroll", scheduleVisibleFocus, { passive: true });
      window.addEventListener("scroll", scheduleVisibleFocus, { passive: true });
      window.addEventListener("resize", scheduleVisibleFocus);
      new ResizeObserver(scheduleVisibleFocus).observe(memberList);
      scheduleVisibleFocus();
    }, () => {
      chartPromise = undefined;
    });
  }

  function updateChartHost() {
    placeChart();
    if (desktop.matches && !chartPromise) {
      requestAnimationFrame(() => setTimeout(() => {
        if (desktop.matches) loadChart();
      }, 0));
    }
  }
  updateChartHost();
  desktop.addEventListener("change", updateChartHost);
  const revealMatch = setupDrawer(desktop, memberList, scheduleVisibleFocus, loadChart);

  function search(value, scroll = false) {
    for (const input of inputs) {
      if (input.value !== value) input.value = value;
      input.nextElementSibling.hidden = !value;
    }

    const query = value.trim();
    hasActiveQuery = Boolean(query);
    matches = sites.map(site => Boolean(query && matchesMember(site, query)));
    const firstMatch = matches.indexOf(true);
    const noResults = Boolean(query && firstMatch === -1);
    rows.forEach((row, index) => {
      row.toggleAttribute("data-match", matches[index]);
      row.hidden = noResults;
    });
    const message = noResults ? "No matching members." : "";
    if (status.textContent !== message) status.textContent = message;
    chart?.highlight(matches, hasActiveQuery);
    scheduleVisibleFocus();

    if (scroll && firstMatch !== -1) {
      revealMatch(rows[firstMatch], reducedMotion.matches ? "instant" : "smooth");
    }
  }

  for (const input of inputs) {
    input.addEventListener("input", () => search(input.value, true));
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        input.blur();
      }
    });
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
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initDirectory, { once: true });
} else {
  initDirectory();
}

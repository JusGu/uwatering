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

  toggle.addEventListener("click", () => {
    const open = dock.dataset.open === "false";
    dock.dataset.open = String(open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.querySelector("span").textContent = open ? "Close ring" : "Ring & info";
    info.inert = !open;
  });

  new ResizeObserver(() => {
    if (dock.offsetHeight) page.style.setProperty("--dock-height", `${dock.offsetHeight}px`);
  }).observe(dock);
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

  setupDrawer();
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
      rows[firstMatch].scrollIntoView({ block: "center", behavior: reducedMotion.matches ? "instant" : "smooth" });
    }
  }

  for (const input of inputs) {
    input.addEventListener("input", () => search(input.value, true));
    input.nextElementSibling.addEventListener("click", () => {
      search("");
      input.focus();
    });
  }

  window.addEventListener("hashchange", () => {
    const next = resolveFragment(location.hash, sites);
    if (next.destination) location.assign(next.destination);
    else search(next.query, true);
  });
  search(fragment.query, true);
});

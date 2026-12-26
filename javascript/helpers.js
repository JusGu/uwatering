export function formatUrl(url) {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
}

export function matchesMember(site, query) {
  const term = query.trim().toLowerCase();
  const url = formatUrl(term);
  return site.name.toLowerCase().includes(term) ||
    String(site.year).includes(term) ||
    Boolean(url && formatUrl(site.website).toLowerCase().includes(url));
}

function memberUrl(value) {
  const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  const path = url.pathname.replace(/\/$/, "").replace(/\/index\.html?$/, "");
  return `${url.host.replace(/^www\./, "")}${path}${url.search}${url.hash}`;
}

export function resolveFragment(hash, sites) {
  const fragment = hash.slice(1);
  const navAt = fragment.lastIndexOf("?nav=");
  try {
    if (navAt < 0) return { query: decodeURIComponent(fragment) };

    const current = memberUrl(decodeURIComponent(fragment.slice(0, navAt)));
    const direction = new URLSearchParams(fragment.slice(navAt + 1)).get("nav").replace(/\/+$/, "").trim();
    if (direction === "next" || direction === "prev") {
      const matches = sites.map((site, i) => memberUrl(site.website) === current ? i : -1).filter(i => i !== -1);
      if (matches.length === 1) {
        const step = direction === "next" ? 1 : -1;
        return { destination: sites[(matches[0] + step + sites.length) % sites.length].website };
      }
    }
  } catch (error) {
    if (!(error instanceof URIError || error instanceof TypeError)) throw error;
  }
  return { query: "" };
}

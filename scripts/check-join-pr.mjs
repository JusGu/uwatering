#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const COMMENT_MARKER = "<!-- uwatering-join-check -->";
const EXPECTED_KEYS = new Set(["name", "website", "year"]);
const PLACEHOLDER_NAMES = new Set(["your name", "name", "test", "example"]);
const PLACEHOLDER_HOSTS = new Set([
  "your-website.com",
  "your-site-here",
  "example.com",
  "localhost",
  "127.0.0.1",
]);

const REQUEST_TIMEOUT_MS = 15_000;
const SCRIPT_TIMEOUT_MS = 8_000;
const MAX_SCRIPTS_TO_INSPECT = 25;
const MAX_SCRIPT_DEPTH = 3;
const MAX_SCRIPT_BYTES = 2 * 1024 * 1024;
const SCRIPT_SCAN_BUDGET_MS = 20_000;
const USER_AGENT =
  "Mozilla/5.0 (compatible; uwatering-join-check/1.0; +https://cs.uwatering.com)";

const BOT_CHALLENGE_PATTERNS = [
  /making sure you['’]?re not a bot/i,
  /anubis_challenge|id=["']anubis_|\.within\.website\/x\/cmd\/anubis/i,
  /cf-browser-verification|<title>\s*just a moment\.\.\.\s*<\/title>/i,
  /vercel security checkpoint/i,
  /attention required!\s*\|\s*cloudflare/i,
];

const ASSET_PATH_RE = /^\/(?:icon\.[a-z0-9_-]+\.svg|webAssets\/)/i;
const RING_URL_RE =
  /(?:https?:)?(?:\\\/\\\/|\/\/)cs\.uwatering\.com(?:(?:\\\/|\/|[?#])[^\s"'`<>\\)]*)?(?=$|[\s"'`<>\\),;])/gi;

function escapeInline(value, maxLen = 200) {
  const cleaned = String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[`*_\[\]<>@#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) + "…" : cleaned;
}

export function formatUrl(url) {
  return String(url)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/\/+$/, "")
    .replace(/^www\./, "");
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Safely parses `const webringData = { ... };` from index.html without eval.
 * Preserves line numbers so syntax errors point to the exact line in index.html.
 */
export function parseWebringData(html) {
  const match = html.match(/const\s+webringData\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!match) {
    return {
      ok: false,
      error: "Could not find `const webringData = { ... };` in `index.html`.",
      line: 1,
    };
  }

  const rawObject = match[1];
  const objectStartIndex = match.index + match[0].indexOf(rawObject);
  const startLine = lineNumberAt(html, objectStartIndex);

  // Replace full-line // comments with spaces to preserve line numbers and offsets.
  const withoutComments = rawObject.replace(
    /^([ \t]*)\/\/.*$/gm,
    (full, indent) => indent + " ".repeat(full.length - indent.length)
  );

  // Allow trailing commas before ] or } (valid in JS, invalid in strict JSON).
  const jsonText = withoutComments.replace(/,(\s*[\]}])/g, " $1");

  let data;
  try {
    data = JSON.parse(jsonText);
  } catch (err) {
    let errorLine = startLine;
    const lineColMatch = err.message.match(/line\s+(\d+)/i);
    const posMatch = err.message.match(/position\s+(\d+)/i);
    if (lineColMatch) {
      errorLine = startLine + Number(lineColMatch[1]) - 1;
    } else if (posMatch) {
      errorLine = startLine + lineNumberAt(jsonText, Number(posMatch[1])) - 1;
    }
    return {
      ok: false,
      error:
        `Invalid syntax in \`webringData\` near line ${errorLine}: ${escapeInline(err.message)}. ` +
        `Check for a missing comma after the previous entry's \`}\`, unquoted keys, or mismatched quotes.`,
      line: errorLine,
    };
  }

  if (!data || !Array.isArray(data.sites)) {
    return {
      ok: false,
      error: "`webringData.sites` must be an array in `index.html`.",
      line: startLine,
    };
  }

  const markerMatch = rawObject.match(/\/\/\s*↑\s*ADD YOUR SITE ABOVE\s*↑/);
  const markerIndex = markerMatch ? markerMatch.index : -1;
  const markerLine =
    markerIndex >= 0 ? startLine + lineNumberAt(rawObject, markerIndex) - 1 : null;

  // Locate approximate line number for each site entry in rawObject.
  const entryLines = [];
  const sitesArrayMatch = rawObject.match(/"sites"\s*:\s*\[/);
  if (sitesArrayMatch) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    const scanStart = sitesArrayMatch.index + sitesArrayMatch[0].length;
    for (let i = scanStart; i < rawObject.length; i++) {
      const ch = rawObject[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === "/" && rawObject[i + 1] === "/") {
        const nl = rawObject.indexOf("\n", i);
        i = nl === -1 ? rawObject.length : nl;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        if (depth === 0) {
          entryLines.push(startLine + lineNumberAt(rawObject, i) - 1);
        }
        depth++;
      } else if (ch === "}") {
        depth--;
      } else if (ch === "]" && depth === 0) {
        break;
      }
    }
  }

  return {
    ok: true,
    sites: data.sites,
    startLine,
    markerLine,
    entryLines,
  };
}

function entriesEqual(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return (
    a.name === b.name &&
    a.website === b.website &&
    String(a.year) === String(b.year) &&
    Object.keys(a).length === Object.keys(b).length
  );
}

/**
 * Compares base and head `webringData.sites` to determine added entries and
 * verify placement at the bottom without altering existing entries.
 */
export function diffSites(baseParsed, headParsed) {
  const baseSites = baseParsed.sites;
  const headSites = headParsed.sites;

  if (
    baseSites.length === headSites.length &&
    baseSites.every((s, i) => entriesEqual(s, headSites[i]))
  ) {
    return {
      isJoinPr: false,
      added: [],
      placementOk: true,
      placementErrors: [],
    };
  }

  // Fast path: all base entries intact in order at the top, new entries appended at bottom.
  if (
    headSites.length > baseSites.length &&
    baseSites.every((s, i) => entriesEqual(s, headSites[i]))
  ) {
    const added = headSites.slice(baseSites.length).map((entry, offset) => {
      const idx = baseSites.length + offset;
      return {
        entry,
        index: idx,
        line: headParsed.entryLines[idx] ?? headParsed.startLine,
      };
    });

    const placementErrors = [];
    if (headParsed.markerLine !== null) {
      for (const item of added) {
        if (item.line > headParsed.markerLine) {
          placementErrors.push({
            message:
              "Entry was added below `// ↑ ADD YOUR SITE ABOVE ↑`. Please place it right above that comment.",
            line: item.line,
          });
        }
      }
    }

    return {
      isJoinPr: true,
      added,
      placementOk: placementErrors.length === 0,
      placementErrors,
    };
  }

  // If the array length did not grow and every changed slot keeps the same
  // normalized website (e.g. fixing a graduation year or name spelling), treat
  // it as a member correction rather than a join PR. Website changes still run
  // through validation so duplicate URLs are caught.
  if (headSites.length === baseSites.length) {
    let allInPlaceCorrections = true;
    for (let i = 0; i < baseSites.length; i++) {
      if (entriesEqual(baseSites[i], headSites[i])) continue;
      const sameSite =
        typeof baseSites[i]?.website === "string" &&
        typeof headSites[i]?.website === "string" &&
        formatUrl(baseSites[i].website) === formatUrl(headSites[i].website);
      if (!sameSite) {
        allInPlaceCorrections = false;
        break;
      }
    }
    if (allInPlaceCorrections) {
      return {
        isJoinPr: false,
        added: [],
        placementOk: true,
        placementErrors: [],
      };
    }
  }

  // Slower path: find which entries are new vs modified/removed/misplaced,
  // tracking entry multiplicities so exact duplicate insertions are caught.
  const entryKey = (s) => JSON.stringify([s?.name, s?.website, String(s?.year)]);
  const remainingBaseCounts = new Map();
  for (const s of baseSites) {
    const k = entryKey(s);
    remainingBaseCounts.set(k, (remainingBaseCounts.get(k) || 0) + 1);
  }
  const headKeySet = new Set(headSites.map(entryKey));

  const added = [];
  for (let i = 0; i < headSites.length; i++) {
    const s = headSites[i];
    const key = entryKey(s);
    const count = remainingBaseCounts.get(key) || 0;
    if (count > 0) {
      remainingBaseCounts.set(key, count - 1);
    } else {
      added.push({
        entry: s,
        index: i,
        line: headParsed.entryLines[i] ?? headParsed.startLine,
      });
    }
  }

  // If no new entries were added (e.g. a maintainer PR removing broken sites), skip join checks.
  if (added.length === 0) {
    return {
      isJoinPr: false,
      added: [],
      placementOk: true,
      placementErrors: [],
    };
  }

  const placementErrors = [];

  // Check if all base entries still exist in order, meaning new entries were inserted above the bottom.
  const remainingHead = headSites.filter(
    (_, i) => !added.some((a) => a.index === i)
  );
  const baseIntact =
    remainingHead.length === baseSites.length &&
    baseSites.every((s, i) => entriesEqual(s, remainingHead[i]));

  if (baseIntact) {
    for (const item of added) {
      if (item.index < baseSites.length) {
        placementErrors.push({
          message:
            `Entry must be added at the **bottom** of \`webringData.sites\` ` +
            `(right above \`// ↑ ADD YOUR SITE ABOVE ↑\`), not at position ${item.index + 1}.`,
          line: item.line,
        });
      }
    }
  } else {
    const missingFromHead = baseSites.filter(
      (s) => !headKeySet.has(JSON.stringify([s?.name, s?.website, String(s?.year)]))
    );
    if (missingFromHead.length > 0) {
      const names = missingFromHead
        .slice(0, 3)
        .map((s) => `\`${escapeInline(s?.name ?? "unknown")}\``)
        .join(", ");
      placementErrors.push({
        message:
          `Existing member ${missingFromHead.length === 1 ? "entry was" : "entries were"} modified or removed (${names}). ` +
          `Join PRs should only append your own entry to the bottom of \`webringData.sites\`.`,
        line: added[0]?.line ?? headParsed.startLine,
      });
    } else {
      placementErrors.push({
        message:
          "Existing entries in `webringData.sites` were reordered. Only append your entry at the bottom of the list.",
        line: added[0]?.line ?? headParsed.startLine,
      });
    }
  }

  if (headParsed.markerLine !== null) {
    for (const item of added) {
      if (item.line > headParsed.markerLine) {
        placementErrors.push({
          message:
            "Entry was added below `// ↑ ADD YOUR SITE ABOVE ↑`. Please place it right above that comment.",
          line: item.line,
        });
      }
    }
  }

  return {
    isJoinPr: true,
    added,
    placementOk: placementErrors.length === 0,
    placementErrors,
  };
}

/**
 * Validates a single new entry's schema, fields, URL syntax, and duplicate status.
 */
export function validateEntry(entry, existingSites, line) {
  const errors = [];

  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return {
      ok: false,
      errors: [{ message: "Entry must be a JSON object with `name`, `website`, and `year`.", line }],
      normalizedUrl: null,
    };
  }

  const keys = Object.keys(entry);
  const extraKeys = keys.filter((k) => !EXPECTED_KEYS.has(k));
  if (extraKeys.length > 0) {
    errors.push({
      message: `Unexpected field(s): ${extraKeys.map((k) => `\`${escapeInline(k)}\``).join(", ")}. Expected only \`name\`, \`website\`, and \`year\`.`,
      line,
    });
  }

  // Name validation
  if (typeof entry.name !== "string" || entry.name.trim().length === 0) {
    errors.push({
      message: "Missing or empty `name` field (must be a non-empty string).",
      line,
    });
  } else if (PLACEHOLDER_NAMES.has(entry.name.trim().toLowerCase())) {
    errors.push({
      message: `\`name\` looks like a placeholder (\`${escapeInline(entry.name)}\`). Replace it with your actual name.`,
      line,
    });
  }

  // Year validation (accepts 4-digit string like "2028" or 4-digit integer like 2028)
  const maxYear = new Date().getUTCFullYear() + 10;
  const yearVal = entry.year;
  const yearStr =
    typeof yearVal === "number" && Number.isInteger(yearVal)
      ? String(yearVal)
      : typeof yearVal === "string"
        ? yearVal.trim()
        : null;

  if (!yearStr || !/^\d{4}$/.test(yearStr)) {
    errors.push({
      message: `Invalid \`year\` (\`${escapeInline(yearVal)}\`). Must be a 4-digit graduation year like \`"2028"\`.`,
      line,
    });
  } else {
    const yearNum = Number(yearStr);
    if (yearNum < 1960 || yearNum > maxYear) {
      errors.push({
        message: `\`year\` (\`${yearStr}\`) is out of range (expected between 1960 and ${maxYear}).`,
        line,
      });
    }
  }

  // Website validation
  let normalizedUrl = null;
  if (typeof entry.website !== "string" || entry.website.trim().length === 0) {
    errors.push({
      message: "Missing or empty `website` field (must be a full `https://` URL).",
      line,
    });
  } else {
    const rawUrl = entry.website.trim();
    const safeUrl = escapeInline(rawUrl);
    if (!/^https?:\/\//i.test(rawUrl)) {
      errors.push({
        message: `\`website\` (\`${safeUrl}\`) must start with \`https://\` (or \`http://\`).`,
        line,
      });
    } else {
      let parsedUrl;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        errors.push({
          message: `\`website\` (\`${safeUrl}\`) is not a valid URL.`,
          line,
        });
      }
      if (parsedUrl) {
        const host = parsedUrl.hostname.toLowerCase();
        if (!host.includes(".") || PLACEHOLDER_HOSTS.has(host)) {
          errors.push({
            message: `\`website\` (\`${safeUrl}\`) must use your real public domain (not \`${escapeInline(host)}\`).`,
            line,
          });
        } else {
          normalizedUrl = formatUrl(rawUrl);
          const dup = existingSites.find(
            (s) => s?.website && formatUrl(s.website) === normalizedUrl
          );
          if (dup) {
            errors.push({
              message: `Duplicate website: \`${safeUrl}\` is already in the webring under \`${escapeInline(dup.name)}\` (\`${escapeInline(dup.website)}\`).`,
              line,
            });
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    normalizedUrl,
  };
}

/**
 * Extracts `cs.uwatering.com` URLs from text, separating real ring links from icon-only asset URLs.
 */
export function extractRingLinks(text, { isHtml = false } = {}) {
  const searchable = isHtml ? text.replace(/<!--[\s\S]*?-->/g, "") : text;
  const rawMatches = searchable.match(RING_URL_RE) || [];
  const ringLinks = new Set();
  const iconOnlyLinks = new Set();

  for (const raw of rawMatches) {
    const cleaned = raw.replace(/\\\//g, "/").replace(/[),.;]+$/, "");
    const pathPart = cleaned.replace(/^(?:https?:)?\/\/cs\.uwatering\.com/i, "");
    if (ASSET_PATH_RE.test(pathPart)) {
      iconOnlyLinks.add(cleaned);
    } else {
      ringLinks.add(cleaned);
    }
  }

  return {
    ringLinks: [...ringLinks],
    iconOnlyLinks: [...iconOnlyLinks],
  };
}

function resolveSameOriginJsUrl(rawRef, baseUrl, origin) {
  try {
    const resolved = new URL(rawRef, baseUrl);
    if (
      (resolved.protocol === "http:" || resolved.protocol === "https:") &&
      resolved.origin === origin
    ) {
      return resolved.href;
    }
  } catch {
    // Ignore malformed script URLs.
  }
  return null;
}

function extractSameOriginScriptUrls(html, pageUrl) {
  const origin = new URL(pageUrl).origin;
  const urls = new Set();

  const patterns = [
    /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi,
    /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi,
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']modulepreload["'][^>]*>/gi,
    /\bimport\(\s*["']([^"']+\.m?js(?:\?[^"']*)?)["']\s*\)/gi,
  ];

  for (const re of patterns) {
    for (const m of html.matchAll(re)) {
      const resolved = resolveSameOriginJsUrl(m[1], pageUrl, origin);
      if (resolved) urls.add(resolved);
    }
  }

  return [...urls];
}

const CHILD_CHUNK_URL_RE =
  /^(?:\.\.?\/|\/|assets\/|_app\/|_next\/|https?:\/\/)[^?]+\.m?js(?:\?.*)?$/;

function extractChildChunkUrls(jsText, scriptUrl, pageUrl, origin) {
  const urls = new Set();
  // Match short quoted non-whitespace literals in linear time without consuming quotes
  // (so empty strings or adjacent quotes in minified bundles never swallow the next URL's opening quote).
  const literalRe = /(?<=["'`])([^"'`\s\\]{1,500})(?=["'`])/g;
  for (const m of jsText.matchAll(literalRe)) {
    const ref = m[1];
    if (!CHILD_CHUNK_URL_RE.test(ref)) continue;
    // Relative ./ or ../ resolves against the current script; root-like assets/ resolves against the page.
    const base = ref.startsWith(".") ? scriptUrl : pageUrl;
    const resolved = resolveSameOriginJsUrl(ref, base, origin);
    if (resolved) urls.add(resolved);
  }
  return [...urls];
}

export function detectBotChallenge(status, headers, body) {
  const cfMitigated = headers?.get?.("cf-mitigated") || "";
  if (/challenge/i.test(cfMitigated)) {
    return "Cloudflare bot challenge";
  }
  const vercelMitigated = headers?.get?.("x-vercel-mitigated") || "";
  if (/challenge/i.test(vercelMitigated)) {
    return "Vercel bot challenge";
  }
  if (headers?.get?.("x-anubis-status") || headers?.get?.("x-anubis-rule")) {
    return "Anubis bot challenge";
  }
  if (body && BOT_CHALLENGE_PATTERNS.some((re) => re.test(body))) {
    return "bot protection challenge page";
  }
  return null;
}

/**
 * Checks that `websiteUrl` responds with HTTP 2xx and contains a link back to `cs.uwatering.com`
 * (searching raw HTML first, then same-origin JS bundles and lazy chunks for SPAs).
 * Bot-protection challenge pages return `unverified: true` (soft warning, not a hard failure).
 */
export async function checkLiveSite(websiteUrl, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(websiteUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      },
    });
  } catch (err) {
    const reason = err?.cause?.code || err?.name || err?.message || "network error";
    return {
      reachable: false,
      unverified: false,
      unverifiedReason: null,
      status: null,
      finalUrl: websiteUrl,
      reachableError: `Could not load \`${escapeInline(websiteUrl)}\` (${escapeInline(reason)}). Make sure your site is deployed and publicly accessible.`,
      hasBacklink: false,
      backlinkError: null,
      foundLinks: [],
    };
  }

  const finalUrl = response.url || websiteUrl;
  let html = "";
  try {
    html = await response.text();
  } catch (err) {
    if (!response.ok) {
      return {
        reachable: false,
        unverified: false,
        unverifiedReason: null,
        status: response.status,
        finalUrl,
        reachableError: `\`${escapeInline(websiteUrl)}\` returned HTTP ${response.status}${response.statusText ? ` ${escapeInline(response.statusText)}` : ""}. Your site must load with an HTTP 2xx status.`,
        hasBacklink: false,
        backlinkError: null,
        foundLinks: [],
      };
    }
    const reason = err?.cause?.code || err?.name || err?.message || "body read error";
    return {
      reachable: false,
      unverified: false,
      unverifiedReason: null,
      status: response.status,
      finalUrl,
      reachableError: `Could not read response body from \`${escapeInline(finalUrl)}\` (${escapeInline(reason)}). Make sure your site finishes loading cleanly.`,
      hasBacklink: false,
      backlinkError: null,
      foundLinks: [],
    };
  }

  if (!response.ok) {
    const challenge = detectBotChallenge(response.status, response.headers, html);
    if (challenge) {
      return {
        reachable: true,
        unverified: true,
        unverifiedReason: `Could not automatically verify \`${escapeInline(finalUrl)}\` (${escapeInline(challenge)}) — a maintainer will check manually.`,
        status: response.status,
        finalUrl,
        reachableError: null,
        hasBacklink: false,
        backlinkError: null,
        foundLinks: [],
      };
    }
    return {
      reachable: false,
      unverified: false,
      unverifiedReason: null,
      status: response.status,
      finalUrl,
      reachableError: `\`${escapeInline(websiteUrl)}\` returned HTTP ${response.status}${response.statusText ? ` ${escapeInline(response.statusText)}` : ""}. Your site must load with an HTTP 2xx status.`,
      hasBacklink: false,
      backlinkError: null,
      foundLinks: [],
    };
  }

  const htmlFound = extractRingLinks(html, { isHtml: true });
  let ringLinks = [...htmlFound.ringLinks];
  let iconOnlyLinks = [...htmlFound.iconOnlyLinks];

  // If 2xx HTML is a genuine bot-protection interstitial (e.g. Anubis/Cloudflare/Vercel),
  // return a soft unverified warning immediately without scanning challenge scripts.
  if (ringLinks.length === 0) {
    const challenge = detectBotChallenge(response.status, response.headers, html);
    if (challenge) {
      return {
        reachable: true,
        unverified: true,
        unverifiedReason: `Could not automatically verify \`${escapeInline(finalUrl)}\` (${escapeInline(challenge)}) — a maintainer will check manually.`,
        status: response.status,
        finalUrl,
        reachableError: null,
        hasBacklink: false,
        backlinkError: null,
        foundLinks: [],
      };
    }
  }

  // If not found in initial HTML, BFS same-origin JS bundles & code-split chunks
  // (React/Vite/SvelteKit/Vue/Next.js SPAs).
  if (ringLinks.length === 0) {
    const origin = new URL(finalUrl).origin;
    const seen = new Set();
    const queue = extractSameOriginScriptUrls(html, finalUrl).map((u) => ({
      url: u,
      depth: 0,
    }));
    const deadline = Date.now() + SCRIPT_SCAN_BUDGET_MS;

    while (queue.length > 0 && seen.size < MAX_SCRIPTS_TO_INSPECT && Date.now() < deadline) {
      const { url: scriptUrl, depth } = queue.shift();
      if (seen.has(scriptUrl)) continue;
      seen.add(scriptUrl);

      try {
        const sRes = await fetchImpl(scriptUrl, {
          redirect: "follow",
          signal: AbortSignal.timeout(SCRIPT_TIMEOUT_MS),
          headers: { "User-Agent": USER_AGENT },
        });
        if (!sRes.ok) continue;
        const contentLen = Number(sRes.headers.get("content-length") || 0);
        if (contentLen > MAX_SCRIPT_BYTES) continue;
        const jsText = await sRes.text();
        if (jsText.length > MAX_SCRIPT_BYTES) continue;

        const jsFound = extractRingLinks(jsText);
        ringLinks.push(...jsFound.ringLinks);
        iconOnlyLinks.push(...jsFound.iconOnlyLinks);
        if (ringLinks.some((l) => !/your-site-here/i.test(l))) break;

        if (depth < MAX_SCRIPT_DEPTH) {
          const resolvedScriptUrl = sRes.url || scriptUrl;
          for (const childUrl of extractChildChunkUrls(jsText, resolvedScriptUrl, finalUrl, origin)) {
            if (!seen.has(childUrl)) {
              queue.push({ url: childUrl, depth: depth + 1 });
            }
          }
        }
      } catch {
        // Ignore individual script fetch failures and continue checking others.
      }
    }
  }

  ringLinks = [...new Set(ringLinks)];
  iconOnlyLinks = [...new Set(iconOnlyLinks)];

  if (ringLinks.length === 0) {
    const iconHint =
      iconOnlyLinks.length > 0
        ? " Found the webring icon image, but no clickable link to `https://cs.uwatering.com`."
        : "";
    return {
      reachable: true,
      unverified: false,
      unverifiedReason: null,
      status: response.status,
      finalUrl,
      reachableError: null,
      hasBacklink: false,
      backlinkError:
        `No link back to \`https://cs.uwatering.com\` found on \`${escapeInline(finalUrl)}\`.${iconHint} ` +
        `Add the webring widget (see the [widget template](https://github.com/JusGu/uwatering#widget-template)) before merging.`,
      foundLinks: [],
    };
  }

  const nonPlaceholderLinks = ringLinks.filter(
    (link) => !/your-site-here/i.test(link)
  );
  if (nonPlaceholderLinks.length === 0) {
    return {
      reachable: true,
      unverified: false,
      unverifiedReason: null,
      status: response.status,
      finalUrl,
      reachableError: null,
      hasBacklink: false,
      backlinkError:
        `Found a webring link (\`${escapeInline(ringLinks[0])}\`), but it still contains the placeholder \`your-site-here\`. ` +
        `Replace \`your-site-here\` with your actual site URL.`,
      foundLinks: ringLinks,
    };
  }

  return {
    reachable: true,
    unverified: false,
    unverifiedReason: null,
    status: response.status,
    finalUrl,
    reachableError: null,
    hasBacklink: true,
    backlinkError: null,
    foundLinks: nonPlaceholderLinks,
  };
}

/**
 * Runs all join PR checks against base and head `index.html` strings.
 */
export async function runJoinChecks(
  baseHtml,
  headHtml,
  { skipNetwork = false, fetchImpl = fetch } = {}
) {
  const baseParsed = parseWebringData(baseHtml);
  if (!baseParsed.ok) {
    return {
      ok: false,
      isJoinPr: true,
      summary: `Base \`index.html\` could not be parsed: ${baseParsed.error}`,
      errors: [{ check: "Parse", message: baseParsed.error, line: baseParsed.line }],
      entryResults: [],
    };
  }

  const headParsed = parseWebringData(headHtml);
  if (!headParsed.ok) {
    return {
      ok: false,
      isJoinPr: true,
      summary: headParsed.error,
      errors: [{ check: "Entry format", message: headParsed.error, line: headParsed.line }],
      entryResults: [],
    };
  }

  const diff = diffSites(baseParsed, headParsed);
  if (!diff.isJoinPr) {
    return {
      ok: true,
      isJoinPr: false,
      summary: "No new member entry added to `webringData.sites` — skipping join PR checks.",
      errors: [],
      entryResults: [],
    };
  }

  const errors = [];
  for (const err of diff.placementErrors) {
    errors.push({ check: "Placement", message: err.message, line: err.line });
  }

  const seenAdded = [];
  const entryResults = [];

  for (const item of diff.added) {
    const formatResult = validateEntry(
      item.entry,
      [...baseParsed.sites, ...seenAdded],
      item.line
    );
    seenAdded.push(item.entry);

    for (const err of formatResult.errors) {
      errors.push({ check: "Entry format", message: err.message, line: err.line });
    }

    let liveResult = null;
    if (formatResult.ok && !skipNetwork) {
      liveResult = await checkLiveSite(item.entry.website.trim(), fetchImpl);
      if (!liveResult.reachable) {
        errors.push({
          check: "Site reachable",
          message: liveResult.reachableError,
          line: item.line,
        });
      } else if (!liveResult.hasBacklink && !liveResult.unverified) {
        errors.push({
          check: "Webring link",
          message: liveResult.backlinkError,
          line: item.line,
        });
      }
    }

    entryResults.push({
      entry: item.entry,
      line: item.line,
      placementOk: diff.placementOk,
      formatResult,
      liveResult,
    });
  }

  return {
    ok: errors.length === 0,
    isJoinPr: true,
    placementOk: diff.placementOk,
    placementErrors: diff.placementErrors,
    errors,
    entryResults,
  };
}

export function formatMarkdownReport(result) {
  if (!result.isJoinPr) {
    return `${COMMENT_MARKER}\nNo new member entry in \`webringData.sites\` — join PR checks skipped.\n`;
  }

  const lines = [COMMENT_MARKER];

  if (result.ok) {
    lines.push("## Webring Join Check: Passed", "");
    for (const item of result.entryResults) {
      const name = escapeInline(item.entry.name);
      const website = escapeInline(item.entry.website);
      const year = escapeInline(item.entry.year);
      lines.push(
        `All automated checks passed for **${name}** (\`${website}\`, \`${year}\`):`,
        ""
      );
      lines.push("- ✅ **Placement**: Added at the bottom of `webringData.sites`");
      lines.push("- ✅ **Entry format**: Valid `name`, `website`, and `year` (no duplicate URL)");
      if (item.liveResult) {
        if (item.liveResult.unverified) {
          lines.push(
            `- ⚠️ **Live site & webring link**: ${item.liveResult.unverifiedReason}`
          );
        } else {
          lines.push(
            `- ✅ **Site reachable**: \`${website}\` returned HTTP ${item.liveResult.status}`
          );
          lines.push(
            `- ✅ **Webring link**: Found link back to \`cs.uwatering.com\` (\`${escapeInline(item.liveResult.foundLinks[0])}\`)`
          );
        }
      }
      lines.push("");
    }
    lines.push("A maintainer will review and merge your PR soon!");
    return lines.join("\n") + "\n";
  }

  lines.push("## Webring Join Check: Action Needed", "");
  lines.push(
    "Thanks for applying to the UWaterloo CS Webring! Please fix the issue(s) below so your PR is ready to merge:",
    ""
  );

  if (result.entryResults.length === 0) {
    for (const err of result.errors) {
      lines.push(`- ❌ **${err.check}**: ${err.message}`);
    }
  } else {
    if (result.placementOk) {
      lines.push("- ✅ **Placement**: Added at the bottom of `webringData.sites`");
    } else {
      for (const err of result.placementErrors || []) {
        lines.push(`- ❌ **Placement**: ${err.message}`);
      }
    }

    for (const item of result.entryResults) {
      const label = item.entry?.name ? ` (${escapeInline(item.entry.name)})` : "";
      if (item.formatResult.ok) {
        lines.push(`- ✅ **Entry format**${label}: Valid \`name\`, \`website\`, and \`year\``);
      } else {
        for (const err of item.formatResult.errors) {
          lines.push(`- ❌ **Entry format**${label}: ${err.message}`);
        }
      }

      if (item.liveResult) {
        if (item.liveResult.unverified) {
          lines.push(
            `- ⚠️ **Live site & webring link**${label}: ${item.liveResult.unverifiedReason}`
          );
        } else if (item.liveResult.reachable) {
          lines.push(
            `- ✅ **Site reachable**${label}: \`${escapeInline(item.entry.website)}\` returned HTTP ${item.liveResult.status}`
          );
          if (item.liveResult.hasBacklink) {
            lines.push(
              `- ✅ **Webring link**${label}: Found \`${escapeInline(item.liveResult.foundLinks[0])}\``
            );
          } else {
            lines.push(
              `- ❌ **Webring link**${label}: ${item.liveResult.backlinkError}`
            );
          }
        } else {
          lines.push(
            `- ❌ **Site reachable**${label}: ${item.liveResult.reachableError}`
          );
        }
      }
    }
  }

  lines.push(
    "",
    "Push your fixes to this branch and the check will re-run automatically. See the [joining instructions](https://github.com/JusGu/uwatering#joining-the-webring) for the expected format."
  );

  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const args = {
    base: null,
    baseRef: null,
    head: "index.html",
    reportDir: null,
    prNumber: null,
    skipNetwork: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--base") args.base = argv[++i];
    else if (flag === "--base-ref") args.baseRef = argv[++i];
    else if (flag === "--head") args.head = argv[++i];
    else if (flag === "--report-dir") args.reportDir = argv[++i];
    else if (flag === "--pr-number") args.prNumber = Number(argv[++i]);
    else if (flag === "--skip-network") args.skipNetwork = true;
    else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

function loadBaseHtml(args) {
  if (args.base) {
    return fs.readFileSync(args.base, "utf8");
  }
  const ref = args.baseRef || process.env.BASE_SHA || "origin/main";
  return execFileSync("git", ["show", `${ref}:index.html`], {
    encoding: "utf8",
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseHtml = loadBaseHtml(args);
  const headHtml = fs.readFileSync(args.head, "utf8");

  const result = await runJoinChecks(baseHtml, headHtml, {
    skipNetwork: args.skipNetwork,
  });
  const markdown = formatMarkdownReport(result);

  console.log(markdown);

  if (process.env.GITHUB_ACTIONS === "true") {
    for (const err of result.errors) {
      const cleanMsg = err.message.replace(/\n/g, " ");
      const linePart = err.line ? `,line=${err.line}` : "";
      console.log(`::error file=index.html${linePart}::${err.check}: ${cleanMsg}`);
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + "\n");
  }

  if (args.reportDir) {
    fs.mkdirSync(args.reportDir, { recursive: true });
    fs.writeFileSync(path.join(args.reportDir, "comment.md"), markdown, "utf8");
    fs.writeFileSync(
      path.join(args.reportDir, "result.json"),
      JSON.stringify(
        {
          prNumber: args.prNumber || null,
          isJoinPr: result.isJoinPr,
          ok: result.ok,
          errorCount: result.errors.length,
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
  }

  if (!result.ok) {
    process.exitCode = 1;
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error("Join PR check crashed:", err);
    process.exitCode = 1;
  });
}

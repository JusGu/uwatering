import assert from "node:assert/strict";
import test from "node:test";
import {
  formatMarkdownReport,
  parseWebringData,
  runJoinChecks,
} from "./check-join-pr.mjs";

const BASE_HTML = `<!DOCTYPE html>
<html>
<head>
  <script>
    const webringData = {
      "sites": [
        {
          "name": "Justin Gu",
          "year": 2026,
          "website": "https://justin.run"
        },
        {
          "name": "Andy He",
          "website": "https://andyhe.ca",
          "year": "2030"
        }
        // ↑ ADD YOUR SITE ABOVE ↑
        // https://github.com/JusGu/uwatering
      ]
    };
  </script>
</head>
<body></body>
</html>
`;

function appendEntry(baseHtml, entryJson, { belowMarker = false, comma = true } = {}) {
  const marker = "        // ↑ ADD YOUR SITE ABOVE ↑";
  if (belowMarker) {
    return baseHtml.replace(
      "        // https://github.com/JusGu/uwatering",
      `        // https://github.com/JusGu/uwatering\n        ,${entryJson}`
    );
  }
  return baseHtml.replace(
    `        }\n${marker}`,
    `        }${comma ? "," : ""}\n${entryJson}\n${marker}`
  );
}

function mockFetch(routes) {
  return async (url) => {
    const key = String(url);
    if (!(key in routes)) {
      throw new Error(`ENOTFOUND ${key}`);
    }
    const route = routes[key];
    if (route instanceof Error) throw route;
    const status = route.status ?? 200;
    const body = route.body ?? "";
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: route.statusText ?? (status === 200 ? "OK" : "Error"),
      url: route.finalUrl ?? key,
      headers: new Headers(route.headers ?? {}),
      text: async () => body,
    };
  };
}

test("passes on a valid entry with SSR webring link", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Alice Chen",\n          "website": "https://alicechen.dev",\n          "year": "2028"\n        }`
  );
  const fetchImpl = mockFetch({
    "https://alicechen.dev": {
      status: 200,
      body: `<html><footer><a href="https://cs.uwatering.com/#alicechen.dev">CS Webring</a></footer></html>`,
    },
  });

  const result = await runJoinChecks(BASE_HTML, headHtml, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.isJoinPr, true);
  assert.equal(result.errors.length, 0);
  const report = formatMarkdownReport(result);
  assert.match(report, /Webring Join Check: Passed/);
  assert.match(report, /Alice Chen/);
});

test("passes on a valid entry with client-rendered SPA JS bundle backlink", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Bob Li",\n          "website": "https://bobli.dev",\n          "year": "2029"\n        }`
  );
  const fetchImpl = mockFetch({
    "https://bobli.dev": {
      status: 200,
      body: `<html><head><script type="module" src="/assets/index.js"></script></head><body><div id="root"></div></body></html>`,
    },
    "https://bobli.dev/assets/index.js": {
      status: 200,
      body: `const link = "https://cs.uwatering.com/#bobli.dev?nav=next";`,
    },
  });

  const result = await runJoinChecks(BASE_HTML, headHtml, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.entryResults[0].liveResult.hasBacklink, true);
});

test("passes on code-split Vite and SvelteKit lazy-loaded JS chunks", async () => {
  const viteHead = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Vite User",\n          "website": "https://viteuser.dev",\n          "year": "2028"\n        }`
  );
  const viteRes = await runJoinChecks(BASE_HTML, viteHead, {
    fetchImpl: mockFetch({
      "https://viteuser.dev": {
        status: 200,
        body: `<script type="module" src="/assets/index.js"></script>`,
      },
      "https://viteuser.dev/assets/index.js": {
        status: 200,
        body: `const lazy = () => import("assets/ClassicApp.js");`,
      },
      "https://viteuser.dev/assets/ClassicApp.js": {
        status: 200,
        body: `const href = "https://cs.uwatering.com/#viteuser.dev?nav=prev";`,
      },
    }),
  });
  assert.equal(viteRes.ok, true);
  assert.equal(viteRes.entryResults[0].liveResult.hasBacklink, true);

  const svelteHead = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Svelte User",\n          "website": "https://svelteuser.dev",\n          "year": "2029"\n        }`
  );
  const svelteRes = await runJoinChecks(BASE_HTML, svelteHead, {
    fetchImpl: mockFetch({
      "https://svelteuser.dev": {
        status: 200,
        body: `<script>Promise.all([import("./_app/immutable/entry/app.js")]);</script>`,
      },
      "https://svelteuser.dev/_app/immutable/entry/app.js": {
        status: 200,
        body: `const nodes = [() => import("../nodes/0.js")];`,
      },
      "https://svelteuser.dev/_app/immutable/nodes/0.js": {
        status: 200,
        body: `import "../chunks/footer.js";`,
      },
      "https://svelteuser.dev/_app/immutable/chunks/footer.js": {
        status: 200,
        body: `const w = '<a href="https://cs.uwatering.com/#svelteuser.dev">ring</a>';`,
      },
    }),
  });
  assert.equal(svelteRes.ok, true);
  assert.equal(svelteRes.entryResults[0].liveResult.hasBacklink, true);
});

test("returns soft unverified warning instead of failing on bot challenge pages", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Protected Site",\n          "website": "https://protected.dev",\n          "year": "2028"\n        }`
  );

  const anubisRes = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://protected.dev": {
        status: 200,
        body: `<html><head><title>Making sure you're not a bot!</title></head><body><script id="anubis_challenge"></script></body></html>`,
      },
    }),
  });
  assert.equal(anubisRes.ok, true);
  assert.equal(anubisRes.entryResults[0].liveResult.unverified, true);
  assert.match(formatMarkdownReport(anubisRes), /⚠️/);

  const cfRes = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://protected.dev": {
        status: 403,
        statusText: "Forbidden",
        headers: { "cf-mitigated": "challenge" },
        body: `<html><title>Just a moment...</title></html>`,
      },
    }),
  });
  assert.equal(cfRes.ok, true);
  assert.equal(cfRes.entryResults[0].liveResult.unverified, true);
});

test("fails on malformed JSON syntax (missing comma)", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Alice Chen",\n          "website": "https://alicechen.dev",\n          "year": "2028"\n        }`,
    { comma: false }
  );

  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  assert.equal(result.isJoinPr, true);
  assert.match(result.errors[0].message, /Invalid syntax/);
});

test("fails on misplaced entry (inserted at top instead of bottom)", async () => {
  const headHtml = BASE_HTML.replace(
    `      "sites": [\n`,
    `      "sites": [\n        {\n          "name": "Early Bird",\n          "website": "https://earlybird.dev",\n          "year": "2028"\n        },\n`
  );
  const fetchImpl = mockFetch({
    "https://earlybird.dev": {
      status: 200,
      body: `<a href="https://cs.uwatering.com/#earlybird.dev">ring</a>`,
    },
  });

  const result = await runJoinChecks(BASE_HTML, headHtml, { fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.placementOk, false);
  assert.match(result.errors[0].message, /bottom/);
});

test("fails on entry added below ADD YOUR SITE ABOVE marker", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Below Marker",\n          "website": "https://below.dev",\n          "year": "2028"\n        }`,
    { belowMarker: true }
  );

  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /below/);
});

test("fails when existing member entry is modified", async () => {
  const headHtml = appendEntry(
    BASE_HTML.replace("Justin Gu", "Someone Else"),
    `        {\n          "name": "Alice Chen",\n          "website": "https://alicechen.dev",\n          "year": "2028"\n        }`
  );

  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /modified or removed/);
});

test("fails on invalid fields and duplicate URL", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Your Name",\n          "website": "https://www.justin.run/",\n          "year": "20XX",\n          "url": "extra"\n        }`
  );

  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  const messages = result.errors.map((e) => e.message).join("\n");
  assert.match(messages, /Unexpected field/);
  assert.match(messages, /placeholder/);
  assert.match(messages, /Invalid `year`/);
  assert.match(messages, /Duplicate website/);
});

test("fails on misplaced exact duplicate inserted before the end", async () => {
  const headHtml = BASE_HTML.replace(
    `      "sites": [\n`,
    `      "sites": [\n        {\n          "name": "Justin Gu",\n          "year": 2026,\n          "website": "https://justin.run"\n        },\n`
  );

  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  assert.equal(result.isJoinPr, true);
  assert.equal(result.placementOk, false);
  const messages = result.errors.map((e) => e.message).join("\n");
  assert.match(messages, /bottom/);
  assert.match(messages, /Duplicate website/);
});

test("fails when site returns HTTP 404 or fails to load", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Broken Site",\n          "website": "https://broken.example.org",\n          "year": "2028"\n        }`
  );

  const res404 = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://broken.example.org": { status: 404, statusText: "Not Found" },
    }),
  });
  assert.equal(res404.ok, false);
  assert.match(res404.errors[0].message, /HTTP 404/);

  const resNet = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({}),
  });
  assert.equal(resNet.ok, false);
  assert.match(resNet.errors[0].message, /Could not load/);

  const resBodyFail = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      statusText: "OK",
      url: String(url),
      headers: new Headers(),
      text: async () => {
        throw new Error("ECONNRESET");
      },
    }),
  });
  assert.equal(resBodyFail.ok, false);
  assert.match(resBodyFail.errors[0].message, /Could not read response body/);
});

test("fails when site has no link back, icon-only link, or placeholder link", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "No Link",\n          "website": "https://nolink.dev",\n          "year": "2028"\n        }`
  );

  const noLink = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://nolink.dev": { status: 200, body: "<html><body>Hello</body></html>" },
    }),
  });
  assert.equal(noLink.ok, false);
  assert.match(noLink.errors[0].message, /No link back/);

  const iconOnly = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://nolink.dev": {
        status: 200,
        body: `<img src="https://cs.uwatering.com/icon.black.svg" />`,
      },
    }),
  });
  assert.equal(iconOnly.ok, false);
  assert.match(iconOnly.errors[0].message, /icon image, but no clickable link/);

  const placeholder = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://nolink.dev": {
        status: 200,
        body: `<a href="https://cs.uwatering.com/#your-site-here">ring</a>`,
      },
    }),
  });
  assert.equal(placeholder.ok, false);
  assert.match(placeholder.errors[0].message, /your-site-here/);

  const commentedOut = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://nolink.dev": {
        status: 200,
        body: `<html><!-- <a href="https://cs.uwatering.com/#nolink.dev">ring</a> --></html>`,
      },
    }),
  });
  assert.equal(commentedOut.ok, false);
  assert.match(commentedOut.errors[0].message, /No link back/);

  const lookalikeHost = await runJoinChecks(BASE_HTML, headHtml, {
    fetchImpl: mockFetch({
      "https://nolink.dev": {
        status: 200,
        body: `<a href="https://cs.uwatering.com.evil.example/#nolink.dev">fake</a>`,
      },
    }),
  });
  assert.equal(lookalikeHost.ok, false);
  assert.match(lookalikeHost.errors[0].message, /No link back/);
});

test("skips join checks cleanly when webringData is unchanged", async () => {
  const headHtml = BASE_HTML.replace("<body></body>", "<body><p>Bugfix</p></body>");
  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, true);
  assert.equal(result.isJoinPr, false);
});

test("skips join checks for in-place member corrections (e.g. graduation year fix)", async () => {
  const headHtml = BASE_HTML.replace('"year": "2030"', '"year": "2029"');
  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, true);
  assert.equal(result.isJoinPr, false);
});

test("fails when a member keeps their name but changes website to an existing duplicate", async () => {
  const headHtml = BASE_HTML.replace(
    '"website": "https://andyhe.ca"',
    '"website": "https://justin.run"'
  );
  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  const messages = result.errors.map((e) => e.message).join("\n");
  assert.match(messages, /Duplicate website/);
});

test("sanitizes multiline and markdown-injecting field values in reports", async () => {
  const headHtml = appendEntry(
    BASE_HTML,
    `        {\n          "name": "Alice",\n          "website": "https://alice.dev",\n          "year": "bad\\n\\n## Fake Heading\\n@everyone [click](https://evil.test)"\n        }`
  );
  const result = await runJoinChecks(BASE_HTML, headHtml, { skipNetwork: true });
  assert.equal(result.ok, false);
  const report = formatMarkdownReport(result);
  assert.doesNotMatch(report, /## Fake Heading/);
  assert.doesNotMatch(report, /@everyone/);
  assert.doesNotMatch(report, /\[click\]/);
});

test("parses webringData fixture with comments and marker line", () => {
  const parsed = parseWebringData(BASE_HTML);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.sites.length, 2);
  assert.ok(parsed.markerLine > parsed.startLine);
});

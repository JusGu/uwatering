import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { checkMembers, formatMarkdown, parseMembers } from './check-members.mjs';

test('reads the member list without executing the inline script', () => {
  const html = '<script>const webringData = { "sites": [\n'
    + '{"name":"Example","website":"https://example.com/?url=https://sample.com","year":2026}\n'
    + '// Add your site above\n'
    + '] };</script>';
  assert.deepEqual(parseMembers(html), [{ name: 'Example', website: 'https://example.com/?url=https://sample.com' }]);
  assert.throws(() => parseMembers(''), /Could not find webringData/);
  assert.throws(() => parseMembers('<script>const webringData = {"sites":[]};</script>'), /non-empty array/);
  assert.throws(() => parseMembers(html.replace('https://example.com/', 'file:///')), /Invalid member/);
});

test('allows trailing commas without changing commas inside member strings', () => {
  const html = '<script>const webringData = { "sites": [\n'
    + '{"name":"Example \\"quoted\\", }", "website":"https://example.com/#,]",},\n'
    + '// Add your site above\n'
    + '], };</script>';
  assert.deepEqual(parseMembers(html), [{ name: 'Example "quoted", }', website: 'https://example.com/#,]' }]);
});

test('checks rendered links, retries problems, and preserves member order', async (t) => {
  const visits = new Map();
  const ringVisits = new Map();
  const server = createServer((request, response) => {
    const visitsToPage = (visits.get(request.url) ?? 0) + 1;
    visits.set(request.url, visitsToPage);
    response.setHeader('Content-Type', 'text/html');
    const ringLink = '<a href="//cs.uwatering.com/#site">Webring</a>';
    switch (request.url) {
      case '/rendered':
        response.end('<script>setTimeout(() => { document.body.innerHTML = '
          + JSON.stringify(ringLink) + '; }, 150);</script>');
        break;
      case '/frame':
        response.end('<iframe src="/shadow"></iframe>');
        break;
      case '/shadow':
        response.end('<div></div><script>document.querySelector("div").attachShadow({mode:"open"}).innerHTML = '
          + JSON.stringify(ringLink) + ';</script>');
        break;
      case '/retry':
        response.statusCode = visitsToPage === 1 ? 503 : 200;
        response.end(ringLink);
        break;
      case '/down':
        response.statusCode = 404;
        response.end(ringLink);
        break;
      case '/network-error':
        request.socket.destroy();
        break;
      case '/menu':
        response.end('<button aria-label="Socratica Webring" aria-haspopup="true">Other ring</button>'
          + '<button aria-label="CS Webring" aria-expanded="false" aria-haspopup="true">Ring</button>'
          + '<script>document.querySelector("[aria-expanded]").onclick = (event) => {'
          + 'event.target.setAttribute("aria-expanded", "true");'
          + 'event.target.insertAdjacentHTML("afterend", ' + JSON.stringify(ringLink) + ');'
          + '};</script>');
        break;
      case '/blocked':
        response.end('<title>Access denied</title>'
          + '<script id="anubis_version" type="application/json">"v1.26.2"</script>');
        break;
      case '/popup':
        response.end('<a href="https://cs.uwatering.com/popup#member" target="_blank">Ring</a>');
        break;
      case '/collapsed-menu':
        response.end('<button aria-label="CS Webring" aria-expanded="false" aria-haspopup="true">Ring</button>'
          + '<div hidden><a href="https://cs.uwatering.com/collapsed-menu">Ring</a></div>'
          + '<script>document.querySelector("button").onclick = (event) => {'
          + 'event.target.setAttribute("aria-expanded", "true");'
          + 'document.querySelector("div").hidden = false;'
          + '};</script>');
        break;
      case '/covered':
        response.end('<a style="position:absolute;top:30px;left:20px" href="https://cs.uwatering.com/covered">Ring</a>'
          + '<div style="position:absolute;inset:0;background:white"></div>');
        break;
      case '/wrong-destination':
        response.end('<a href="https://cs.uwatering.com/wrong">Ring</a>');
        break;
      default:
        response.end('<a href="https://cs.uwatering.com.example.org">Imposter</a>'
          + '<img src="https://uwatering.com/icon.svg" alt="Webring">');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const fixtureBrowser = {
    async newPage(options) {
      const page = await browser.newPage(options);
      await page.context().route('**://cs.uwatering.com/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        ringVisits.set(path, (ringVisits.get(path) ?? 0) + 1);
        if (path === '/wrong') {
          await route.fulfill({ status: 302, headers: { location: 'http://127.0.0.1:' + server.address().port + '/other' } });
        } else {
          await route.fulfill({ contentType: 'text/html', body: '<title>Test Ring</title>' });
        }
      });
      return page;
    },
  };
  const members = ['rendered', 'frame', 'retry', 'down', 'network-error', 'missing', 'menu', 'blocked',
    'popup', 'covered', 'wrong-destination', 'collapsed-menu'].map((name) => ({
    name,
    website: 'http://127.0.0.1:' + server.address().port + '/' + name,
  }));

  const results = await checkMembers(fixtureBrowser, members, { hydrationTimeout: 2_000 });
  assert.deepEqual(results.map(({ name, status }) => [name, status]), [
    ['rendered', 'healthy'],
    ['frame', 'healthy'],
    ['retry', 'healthy'],
    ['down', 'down'],
    ['network-error', 'down'],
    ['missing', 'missing-link'],
    ['menu', 'healthy'],
    ['blocked', 'unverified'],
    ['popup', 'healthy'],
    ['covered', 'healthy'],
    ['wrong-destination', 'unverified'],
    ['collapsed-menu', 'healthy'],
  ]);
  assert.equal(results[3].reason, 'HTTP 404');
  assert.match(results[4].reason, /net::ERR_/);
  for (const route of ['/retry', '/down', '/missing']) assert.equal(visits.get(route), 2);
  assert.equal(visits.get('/rendered'), 1);
  assert.equal(visits.get('/menu'), 1);
  assert.equal(visits.get('/blocked'), 2);
  assert.equal(ringVisits.get('/popup'), 1);
  assert.equal(ringVisits.get('/covered'), 1);
  assert.equal(ringVisits.get('/wrong'), 2);
  assert.equal(visits.get('/collapsed-menu'), 1);
  assert.equal(ringVisits.get('/collapsed-menu'), 1);
});

test('times out unresponsive frame evaluations and safely closes both attempts', { timeout: 2_000 }, async () => {
  let evaluations = 0;
  let closedPages = 0;
  const browser = {
    async newPage() {
      const pending = Promise.withResolvers();
      const frame = {
        isDetached: () => false,
        locator: () => ({
          count: async () => 0,
          evaluateAll() {
            evaluations++;
            return pending.promise;
          },
        }),
      };
      return {
        goto: async () => ({ status: () => 200 }),
        frames: () => [frame],
        mainFrame: () => frame,
        async close() {
          closedPages++;
          pending.reject(new Error('Page closed while evaluating links'));
        },
      };
    },
  };
  const member = { name: 'Example', website: 'https://example.com/' };
  const results = await checkMembers(browser, [member], { hydrationTimeout: 30 });
  assert.deepEqual(results, [{ ...member, status: 'missing-link', reason: 'No webring link found after rendering' }]);
  assert.equal(evaluations, 2);
  assert.equal(closedPages, 2);
});

test('reports empty sections and escapes member content in issue tables', () => {
  const checkedAt = '2026-12-25T00:00:00.000Z';
  const empty = formatMarkdown({
    checkedAt, counts: { total: 1, healthy: 1, down: 0, 'missing-link': 0 }, results: [],
  });
  assert.match(empty, /## Down sites\n\nNone.\n\n## Missing Webring Link\n\nNone./);
  assert.match(empty, /## Could Not Verify\n\nNone./);
  const report = formatMarkdown({
    checkedAt,
    counts: { total: 1, healthy: 0, down: 1, 'missing-link': 0 },
    results: [{ name: '@example | <tag>', website: 'https://example.com/', status: 'down', reason: 'HTTP 404' }],
  });
  assert.match(report, /1 total · 0 healthy · 1 down · 0 missing webring link/);
  assert.match(report, /&#64;example &#124; &#60;tag&#62; \| https:\/\/example.com\/ \| HTTP 404/);
});

test('reports blocked members separately from missing links', () => {
  const report = formatMarkdown({
    checkedAt: '2026-12-25T00:00:00.000Z',
    counts: { total: 1, healthy: 0, down: 0, 'missing-link': 0, unverified: 1 },
    results: [{ name: 'Blocked', website: 'https://example.com/', status: 'unverified', reason: 'Bot protection' }],
  });
  assert.match(report, /0 missing webring link · 1 unverified/);
  assert.match(report, /## Missing Webring Link\n\nNone./);
  assert.match(report, /## Could Not Verify[\s\S]*\| Blocked \| https:\/\/example.com\/ \| Bot protection \|/);
});

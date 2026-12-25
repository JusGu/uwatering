import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { chromium, errors } from 'playwright';

const ringHosts = ['cs.uwatering.com', 'uwatering.com'];

export function parseMembers(html) {
  const data = html.match(/<script>\s*const webringData\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/);
  if (!data) throw new Error('Could not find webringData in index.html');

  const json = data[1].replace(/^\s*\/\/.*$/gm, '')
    .replace(/("(?:\\[\s\S]|[^"\\])*")|,(?=\s*[}\]])/g, '$1');
  const { sites } = JSON.parse(json);
  if (!Array.isArray(sites) || sites.length === 0) {
    throw new Error('webringData.sites must be a non-empty array');
  }

  return sites.map(({ name, website }, index) => {
    if (typeof name !== 'string' || !name.trim() || typeof website !== 'string'
      || !['http:', 'https:'].includes(URL.parse(website)?.protocol)) {
      throw new Error('Invalid member at webringData.sites[' + index + ']');
    }
    return { name, website };
  });
}

async function hasRingLink(page) {
  const matches = await Promise.all(page.frames().map(async (frame) => {
    try {
      return await frame.locator('a[href]').evaluateAll((anchors, hosts) => (
        anchors.some((anchor) => {
          try {
            const url = new URL(anchor.getAttribute('href'), anchor.baseURI);
            return (url.protocol === 'https:' || url.protocol === 'http:') && hosts.includes(url.hostname);
          } catch {
            return false;
          }
        })
      ), ringHosts);
    } catch (error) {
      if (frame.isDetached() || /Execution context was destroyed|Cannot find context/.test(error.message)) {
        return false;
      }
      throw error;
    }
  }));
  return matches.some(Boolean);
}

async function hasRingLinkBeforeDeadline(page, remaining) {
  let timer;
  try {
    return await Promise.race([
      hasRingLink(page),
      new Promise((resolve) => { timer = setTimeout(resolve, Math.ceil(remaining), null); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkOnce(browser, website, { navigationTimeout, hydrationTimeout }) {
  const page = await browser.newPage({ acceptDownloads: false });
  try {
    let response;
    try {
      response = await page.goto(website, { waitUntil: 'domcontentloaded', timeout: navigationTimeout });
    } catch (error) {
      if (error instanceof errors.TimeoutError || error.message.includes('net::ERR_')) {
        return { status: 'down', reason: error.message.split('\n')[0] };
      }
      throw error;
    }

    if (!response) return { status: 'down', reason: 'No HTTP response' };
    if (response.status() >= 400) {
      return { status: 'down', reason: 'HTTP ' + response.status() };
    }

    const deadline = performance.now() + hydrationTimeout;
    let remaining;
    while ((remaining = deadline - performance.now()) > 0) {
      const found = await hasRingLinkBeforeDeadline(page, remaining);
      if (found === null) break;
      if (found) return { status: 'healthy' };
      remaining = deadline - performance.now();
      if (remaining > 0) await delay(Math.min(250, remaining));
    }

    return { status: 'missing-link', reason: 'No webring link found after rendering' };
  } finally {
    await page.close();
  }
}

export async function checkMembers(browser, members, {
  concurrency = 8,
  navigationTimeout = 20_000,
  hydrationTimeout = 3_000,
} = {}) {
  const results = new Array(members.length);
  let next = 0;

  async function worker() {
    while (next < members.length) {
      const index = next++;
      const member = members[index];
      const options = { navigationTimeout, hydrationTimeout };
      let result = await checkOnce(browser, member.website, options);
      if (result.status !== 'healthy') result = await checkOnce(browser, member.website, options);
      results[index] = { ...member, ...result };
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, members.length) }, worker));
  return results;
}

function markdownCell(value) {
  return value.replace(/[\r\n]/g, ' ').replace(/[&<>"@|\\\x60*_[\]~!]/g, (char) => (
    '&#' + char.charCodeAt(0) + ';'
  ));
}

function summary(counts) {
  return counts.total + ' total · ' + counts.healthy + ' healthy · '
    + counts.down + ' down · ' + counts['missing-link'] + ' missing webring link';
}

export function formatMarkdown({ checkedAt, counts, results }) {
  const lines = [
    '# Webring Member Site Health Check',
    '',
    'Last checked: ' + checkedAt,
    '',
    '**' + summary(counts) + '**',
    '',
    'Sites are checked in Chromium and retried once before being listed here. '
      + 'These results reflect what the runner observed; verify flagged sites before taking action.',
  ];

  for (const [status, title] of [['down', 'Down sites'], ['missing-link', 'Missing Webring Link']]) {
    const rows = results.filter((site) => site.status === status);
    lines.push('', '## ' + title, '');
    if (rows.length === 0) {
      lines.push('None.');
      continue;
    }
    lines.push('| Member | Website | Reason |', '| --- | --- | --- |');
    for (const { name, website, reason } of rows) {
      lines.push('| ' + [name, website, reason].map(markdownCell).join(' | ') + ' |');
    }
  }
  return lines.join('\n') + '\n';
}

async function main() {
  const { values } = parseArgs({ options: {
    markdown: { type: 'string' },
    json: { type: 'string' },
  } });
  const members = parseMembers(await readFile(new URL('../index.html', import.meta.url), 'utf8'));
  const browser = await chromium.launch({ chromiumSandbox: true });
  let results;
  try {
    results = await checkMembers(browser, members);
  } finally {
    await browser.close();
  }

  const counts = { total: results.length, healthy: 0, down: 0, 'missing-link': 0 };
  for (const { status } of results) counts[status]++;
  const report = { checkedAt: new Date().toISOString(), counts, results };
  if (values.markdown) await writeFile(values.markdown, formatMarkdown(report));
  if (values.json) await writeFile(values.json, JSON.stringify(report, null, 2) + '\n');
  console.log(summary(counts));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

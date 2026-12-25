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

const challengeMarker = 'script#anubis_version[type="application/json"]';

async function inspectFrames(page) {
  const frames = page.frames();
  const mainFrame = page.mainFrame();
  const matches = await Promise.all(frames.map(async (frame) => {
    try {
      const anchors = frame.locator('a[href]');
      const [blocked, links] = await Promise.all([
        frame === mainFrame ? frame.locator(challengeMarker).count() : 0,
        anchors.evaluateAll((elements, hosts) => elements.flatMap((anchor, index) => {
          try {
            const url = new URL(anchor.getAttribute('href'), anchor.baseURI);
            if (!['https:', 'http:'].includes(url.protocol) || !hosts.includes(url.hostname)) return [];
            return [{ index, directional: /[?&]nav=(?:prev|next)(?:&|$)/i.test(url.href) }];
          } catch {
            return [];
          }
        }), ringHosts),
      ]);
      return { blocked, links: links.map(({ index, directional }) => ({ anchor: anchors.nth(index), directional })) };
    } catch (error) {
      if (frame.isDetached() || /Execution context was destroyed|Cannot find context/.test(error.message)) {
        return null;
      }
      throw error;
    }
  }));
  const links = matches.flatMap((result) => result?.links ?? []);
  return {
    blocked: matches.some((result) => result?.blocked),
    links: links.sort((a, b) => Number(a.directional) - Number(b.directional)),
  };
}

async function beforeDeadline(operation, remaining) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((resolve) => { timer = setTimeout(resolve, Math.ceil(remaining), 'timeout'); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function openRingMenu(page, remaining) {
  const menu = page.getByRole('button', { name: /^(?:(?:UWaterloo|Waterloo|CS)\s+)*Webring$|^UWatering$/i })
    .and(page.locator('[aria-haspopup]:not([aria-haspopup="false"]):not([aria-expanded="true"])'))
    .first();
  try {
    if (!await menu.isVisible()) return false;
    await menu.click({ timeout: Math.min(500, Math.ceil(remaining)) });
    return true;
  } catch (error) {
    if (error instanceof errors.TimeoutError) return false;
    throw error;
  }
}

async function confirmRingLink(page, links) {
  const context = page.context();
  const deadline = performance.now() + 15_000;
  const responses = new Set();
  const onResponse = (response) => {
    if (!response.request().isNavigationRequest() || !response.ok()) return;
    const url = new URL(response.url());
    if (['https:', 'http:'].includes(url.protocol) && ringHosts.includes(url.hostname)) responses.add(url.href);
  };
  const landed = () => context.pages().some((tab) => tab.frames().some((frame) => {
    const url = URL.parse(frame.url());
    if (!url) return false;
    url.hash = '';
    return responses.has(url.href);
  }));
  const sourceUrl = page.url();
  context.on('response', onResponse);
  try {
    for (const { anchor } of links.slice(0, 3)) {
      if (deadline - performance.now() <= 0) break;
      try {
        await anchor.click({ timeout: 2_000, noWaitAfter: true });
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error;
        try {
          await anchor.press('Enter', { timeout: 750, noWaitAfter: true });
        } catch (keyboardError) {
          if (!(keyboardError instanceof errors.TimeoutError)) throw keyboardError;
          continue;
        }
      }
      const waitUntil = Math.min(deadline, performance.now() + 5_000);
      while (performance.now() < waitUntil) {
        if (landed()) return true;
        await delay(100);
      }
      if (landed()) return true;
      if (page.isClosed() || page.url() !== sourceUrl) break;
    }
    return false;
  } finally {
    context.off('response', onResponse);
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
    let openedMenu = false;
    let remaining;
    while ((remaining = deadline - performance.now()) > 0) {
      const inspection = await beforeDeadline(inspectFrames(page), remaining);
      if (inspection === 'timeout') break;
      if (inspection.blocked) {
        return { status: 'unverified', reason: 'Bot protection prevented Chromium from verifying the page' };
      }
      if (inspection.links.length > 0) {
        if (await confirmRingLink(page, inspection.links)) return { status: 'healthy' };
        if (!openedMenu && !page.isClosed()) {
          const menu = await beforeDeadline(openRingMenu(page, hydrationTimeout), hydrationTimeout);
          if (menu === true) {
            const refreshed = await beforeDeadline(inspectFrames(page), hydrationTimeout);
            if (refreshed !== 'timeout' && !refreshed.blocked && refreshed.links.length > 0
              && await confirmRingLink(page, refreshed.links)) return { status: 'healthy' };
          }
        }
        return { status: 'unverified', reason: 'Found a webring link but could not confirm navigation to the ring' };
      }
      remaining = deadline - performance.now();
      if (!openedMenu && remaining > 0) {
        const menu = await beforeDeadline(openRingMenu(page, remaining), remaining);
        if (menu === 'timeout') break;
        openedMenu = menu;
        if (openedMenu) continue;
      }
      remaining = deadline - performance.now();
      if (remaining > 0) await delay(Math.min(250, remaining));
    }

    return { status: 'missing-link', reason: 'No webring link found after rendering' };
  } finally {
    await page.close();
  }
}

export async function checkMembers(browser, members, {
  concurrency = 4,
  navigationTimeout = 20_000,
  hydrationTimeout = 15_000,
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
    + counts.down + ' down · ' + counts['missing-link'] + ' missing webring link · '
    + (counts.unverified ?? 0) + ' unverified';
}

export function formatMarkdown({ checkedAt, counts, results }) {
  const lines = [
    '# Webring Member Site Health Check',
    '',
    'Last checked: ' + checkedAt,
    '',
    '**' + summary(counts) + '**',
    '',
    'Sites are checked in Chromium, including activating a webring link to verify navigation, and retried once before being listed here. '
      + 'These results reflect what the runner observed; verify flagged sites before taking action.',
  ];

  for (const [status, title] of [
    ['down', 'Down sites'], ['missing-link', 'Missing Webring Link'], ['unverified', 'Could Not Verify'],
  ]) {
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
  const browser = await chromium.launch();
  let results;
  try {
    results = await checkMembers(browser, members);
  } finally {
    await browser.close();
  }

  const counts = { total: results.length, healthy: 0, down: 0, 'missing-link': 0, unverified: 0 };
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

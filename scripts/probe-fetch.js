// =============================================================================
// probe-fetch.js — diagnostyka: czy strona przechodzi zwykłym fetch i przez Impit (Chrome/Firefox)
// z miejsca, w którym działa skrypt (np. runner GitHub Actions). Niczego nie zapisuje do arkusza.
//
// Użycie: node scripts/probe-fetch.js <plik-raportu> <url> [<url> ...]
// =============================================================================

import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createImpitFetch } from '../src/impit-fetch.js';
import { detectBotBlock, scrapePrice } from '../src/scraper.js';
import { findDomainRule } from '../src/domains.js';

const [, , reportPath, ...urls] = process.argv;
if (!reportPath || urls.length === 0) {
  console.error('Użycie: node scripts/probe-fetch.js <plik-raportu> <url> [<url> ...]');
  process.exit(1);
}

// Opcjonalnie: PROBE_SAVE_DIR=<katalog> zapisuje surowy HTML pierwszej udanej odpowiedzi (page-01.html, ...).
const saveDir = process.env.PROBE_SAVE_DIR ? path.resolve(process.env.PROBE_SAVE_DIR) : null;
if (saveDir) await mkdir(saveDir, { recursive: true });
let pageNo = 0;

// Opcjonalnie: PROBE_COOKIE="a=b; c=d" dodaje nagłówek Cookie do wszystkich zapytań (np. wymuszenie kraju/waluty).
const extraHeaders = process.env.PROBE_COOKIE ? { Cookie: process.env.PROBE_COOKIE } : {};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const lines = [`Probe fetch ${new Date().toISOString()} (Node ${process.version})`, ''];

const strategies = [
  ['zwykly fetch', async (url) => globalThis.fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pl-PL,pl;q=0.9', ...extraHeaders }, signal: AbortSignal.timeout(30_000), redirect: 'follow' })],
  ['impit chrome', createImpitFetch({ browsers: ['chrome'] })],
  ['impit firefox', createImpitFetch({ browsers: ['firefox'] })],
];

for (const url of urls) {
  lines.push(`URL: ${url}`);
  pageNo += 1;
  let saved = false;
  for (const [name, fetchFn] of strategies) {
    try {
      const started = Date.now();
      const res = await fetchFn(url, { headers: { 'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7', Referer: new URL(url).origin + '/', ...extraHeaders } });
      const body = res.ok ? await res.text() : '';
      const blocked = detectBotBlock(res.status, body);
      const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (saveDir && (!saved || process.env.PROBE_SAVE_ALL === '1') && body && !blocked) {
        const file = process.env.PROBE_SAVE_ALL === '1'
          ? `page-${String(pageNo).padStart(2, '0')}-${name.replace(/\s+/g, '-')}.html`
          : `page-${String(pageNo).padStart(2, '0')}.html`;
        await writeFile(path.join(saveDir, file), body, 'utf8');
        saved = true;
        lines.push(`  (zapisano HTML jako ${file}, metoda: ${name})`);
      }
      lines.push(`  ${name.padEnd(14)} HTTP ${res.status}  ${Date.now() - started} ms  html=${body.length}  zablokowane=${blocked}  tytul="${title}"`);
    } catch (err) {
      lines.push(`  ${name.padEnd(14)} BŁĄD ${String(err.message).slice(0, 120)}`);
    }
  }
  // Test końcowy: dokładnie ta ścieżka co w bocie (reguła sklepu z src/domains.js, selektor lub JSON-LD, kontrola waluty)
  if (process.env.PROBE_SCRAPE === '1') {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      const rule = findDomainRule(host);
      const res = await scrapePrice(url, rule?.price ?? '', rule?.discount ?? '', host, { mode: 'cloud', retryDelayMs: 0, cookie: rule?.cookie });
      lines.push(`  scrapePrice    cena=${res.price} blocked=${res.blocked ?? false} error=${res.error ?? "-"} rabat=${JSON.stringify(res.discount ?? null)}`);
    } catch (err) {
      lines.push(`  scrapePrice    BŁĄD ${String(err.message).slice(0, 160)}`);
    }
  }
  lines.push('');
}

await mkdir(path.dirname(path.resolve(reportPath)), { recursive: true });
await writeFile(reportPath, lines.join('\n'), 'utf8');
console.log(lines.join('\n'));

import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { detectBotBlock, scrapePrice, extractJdDiscount, isJdSportsDomain, parseDiscountDomain, extractAnswearExtra, answearClubDiscount, pickBestAnswearDiscount, extractAnswearRegularPrice, extractStructuredPrice, warnIfPriceDiverges, expectedCurrency, checkCurrency } from '../src/scraper.js';

console.log('Uruchamianie testów detekcji blokad i Next.pl w price-tracker...');

// 1. Kody HTTP
assert.equal(detectBotBlock(403), true);
assert.equal(detectBotBlock(429), true);
assert.equal(detectBotBlock(404), false);

// 2. Next.pl strona błędu z dużym nagłówkiem CSS/SVG (> 3000 znaków przed komunikatem)
{
  const padding = '<style>' + 'a{}'.repeat(1800) + '</style>';
  const nextErrorHtml = `<!DOCTYPE html><html><head>${padding}</head><body><h1>Oops, something went wrong.</h1><p>It appears that you have encountered a technical problem while browsing Next.co.uk.</p></body></html>`;
  assert.ok(nextErrorHtml.length > 4000);
  assert.equal(detectBotBlock(200, nextErrorHtml), true, 'Powinno wykryć błąd Akamai/Next powyżej 3000 bajtu');
}

// 3. Akamai Behavioral Challenge (HTTP 200, brak <title>)
{
  const challengeHtml = `<!DOCTYPE html><html><body><div id="sec-if-cpt-container"><p class="scf-akamai-protected-by">Powered and protected by</p></div></body></html>`;
  assert.equal(detectBotBlock(200, challengeHtml), true, 'Powinno wykryć challenge Akamai sec-if-cpt-container');
}

// 4. Normalna strona produktu Next.pl nie jest oznaczana jako blokada
{
  const okHtml = `<html><head><title>Portfel | Next</title></head><body><div data-testid="product-now-price"><span data-testid="product-now-price-now-text">Teraz</span><span>214 zł</span></div></body></html>`;
  assert.equal(detectBotBlock(200, okHtml), false);
}

// 5. scrapePrice dla next.pl: obie próby (z country_code=pl i bez) zablokowane -> blocked: true (bez nabijania błędów)
{
  const seenUrls = [];
  const padding = '<style>' + 'a{}'.repeat(1800) + '</style>';
  const blockedNextHtml = `<html><head>${padding}</head><body><p>It appears that you have encountered a technical problem while browsing Next.co.uk.</p></body></html>`;

  const res = await scrapePrice(
    'https://www.next.pl/pl/style/sv090352/v45077',
    '[data-testid="product-now-price"] > span:not([data-testid="product-now-price-now-text"])',
    '',
    'next.pl',
    {
      scraperApiKey: 'test-key',
      mode: 'cloud',
      retryDelayMs: 0,
      fetchImpl: async (url) => {
        seenUrls.push(url);
        return { ok: true, status: 200, statusText: 'OK', text: async () => blockedNextHtml };
      },
    }
  );
  assert.equal(seenUrls.length, 2);
  assert.ok(seenUrls[0].includes('country_code=pl'), 'Pierwsza próba z country_code=pl');
  assert.ok(!seenUrls[1].includes('country_code=pl'), 'Druga próba po blokadzie bez country_code=pl');
  assert.equal(res.blocked, true, 'Blokada Next powinna zwrócić blocked: true');
  assert.equal(res.price, null);
}

// 6. scrapePrice dla next.pl: 1. próba PL zablokowana -> 2. próba bez country_code=pl zwraca cenę 214
{
  let attempt = 0;
  const res = await scrapePrice(
    'https://www.next.pl/pl/style/sv090352/v45077',
    '[data-testid="product-now-price"] > span:not([data-testid="product-now-price-now-text"])',
    '',
    'next.pl',
    {
      scraperApiKey: 'test-key',
      mode: 'cloud',
      retryDelayMs: 0,
      fetchImpl: async () => {
        attempt++;
        if (attempt === 1) {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            text: async () => '<html><body><div id="sec-if-cpt-container"></div></body></html>',
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: async () => '<html><head><title>Portfel Wallace i Gromit</title></head><body><div data-testid="product-now-price"><span data-testid="product-now-price-now-text">Teraz</span><span>214 zł</span></div></body></html>',
        };
      },
    }
  );
  assert.equal(attempt, 2);
  assert.equal(res.blocked, false);
  assert.equal(res.error, null);
  assert.equal(res.price, 214);
}

// 7. next.pl bez SCRAPER_API_KEY: bezpośrednie pobranie (emulacja przeglądarki) zwraca cenę
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const calls = [];
    const res = await scrapePrice(
      'https://www.next.pl/pl/style/sv090352/v45077',
      '[data-testid="product-now-price"] > span:not([data-testid="product-now-price-now-text"])',
      '',
      'next.pl',
      {
        retryDelayMs: 0,
        fetchImpl: async (url, init) => {
          calls.push({ url, init });
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            text: async () => '<html><head><title>Portfel Wallace i Gromit</title></head><body><div data-testid="product-now-price"><span data-testid="product-now-price-now-text">Teraz</span><span>214 zł</span></div></body></html>',
          };
        },
      }
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://www.next.pl/pl/style/sv090352/v45077', 'Bez proxy: pobieramy bezpośrednio URL produktu');
    assert.ok(!('User-Agent' in (calls[0].init.headers ?? {})), 'Nagłówki nie nadpisują User-Agent emulowanej przeglądarki');
    assert.equal(res.price, 214);
    assert.equal(res.blocked, false);
    assert.equal(res.error, null);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 8. next.pl bez klucza, strona blokady na każdej próbie -> blocked: true (bez nabijania błędów w arkuszu)
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    let calls = 0;
    const res = await scrapePrice(
      'https://www.next.pl/pl/style/sv090352/v45077',
      '[data-testid="product-now-price"] > span',
      '',
      'next.pl',
      {
        retryDelayMs: 0,
        fetchImpl: async () => {
          calls++;
          return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Access Denied' };
        },
      }
    );
    assert.equal(calls, 3, 'Trzy próby (rotacja profili przeglądarki)');
    assert.equal(res.blocked, true);
    assert.equal(res.price, null);
    assert.match(res.error, /zablokowana/);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 9. next.pl bez klucza, strona pobrana, ale bez ceny (np. render po stronie klienta) -> zwykły błąd, nie blokada
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const res = await scrapePrice(
      'https://www.next.pl/pl/style/sv090352/v45077',
      '[data-testid="product-now-price"] > span',
      '',
      'next.pl',
      {
        retryDelayMs: 0,
        fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => '<html><head><title>Next</title></head><body><div id="root"></div></body></html>' }),
      }
    );
    assert.equal(res.blocked, false);
    assert.equal(res.price, null);
    assert.ok(res.error);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 10. impit-fetch: fabryka zwraca funkcję zgodną z fetch
{
  const { createImpitFetch } = await import('../src/impit-fetch.js');
  assert.equal(typeof createImpitFetch(), 'function');
}

// 11. next.pl bez klucza: Impit zablokowany -> fallback na prawdziwą przeglądarkę zwraca cenę
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    let impitCalls = 0;
    let browserCalls = 0;
    const res = await scrapePrice(
      'https://www.next.pl/pl/style/sv090352/v45077',
      '[data-testid="product-now-price"] > span:not([data-testid="product-now-price-now-text"])',
      '',
      'next.pl',
      {
        retryDelayMs: 0,
        fetchImpl: async () => {
          impitCalls++;
          return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Access Denied' };
        },
        browserFetchImpl: async () => {
          browserCalls++;
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            text: async () => '<html><head><title>Portfel</title></head><body><div data-testid="product-now-price"><span data-testid="product-now-price-now-text">Teraz</span><span>214 zł</span></div></body></html>',
          };
        },
      }
    );
    assert.equal(impitCalls, 3);
    assert.equal(browserCalls, 1);
    assert.equal(res.price, 214);
    assert.equal(res.blocked, false);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 12. Przeglądarka też zablokowana -> blocked: true
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const denied = async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Access Denied' });
    const res = await scrapePrice('https://www.next.pl/pl/style/sv090352/v45077', '.price', '', 'next.pl', {
      retryDelayMs: 0,
      fetchImpl: denied,
      browserFetchImpl: denied,
    });
    assert.equal(res.blocked, true);
    assert.equal(res.price, null);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 13. browser-fetch: uruchamia przeglądarkę raz, czeka na stronę, zamyka strony i przeglądarkę
{
  const { createBrowserFetch, browserFallbackEnabled } = await import('../src/browser-fetch.js');
  const log = { launches: [], pagesOpened: 0, pagesClosed: 0, browserClosed: 0, contexts: [], visited: [], mouseMoves: 0 };
  const makePage = (html, status) => ({
    evaluate: async () => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0.0.0 Safari/537.36',
    goto: async (target) => { log.visited.push(target); return { status: () => status, statusText: () => (status === 200 ? 'OK' : 'Forbidden') }; },
    waitForTimeout: async () => {},
    mouse: { move: async () => { log.mouseMoves++; }, wheel: async () => {} },
    waitForLoadState: async () => {},
    waitForFunction: async () => {},
    content: async () => html,
    close: async () => { log.pagesClosed++; },
  });
  const pageHtml = '<html><body>' + 'x'.repeat(6000) + '<span>214 zł</span></body></html>';
  const launcher = {
    launch: async (opts) => {
      log.launches.push(opts.channel);
      if (opts.channel === 'chrome') throw new Error('Chrome nie jest zainstalowany');
      return {
        newPage: async () => { log.pagesOpened++; return makePage('', 200); },
        newContext: async (ctx) => {
          log.contexts.push(ctx);
          return { newPage: async () => { log.pagesOpened++; return makePage(pageHtml, 403); } };
        },
        close: async () => { log.browserClosed++; },
      };
    },
  };

  const fetchViaBrowser = createBrowserFetch({ launcher, channels: ['chrome', 'msedge'], looksBlocked: () => false });
  const r1 = await fetchViaBrowser('https://www.next.pl/a');
  const r2 = await fetchViaBrowser('https://www.next.pl/b');
  assert.deepEqual(log.launches, ['chrome', 'msedge'], 'Chrome niedostępny -> Edge; przeglądarka uruchomiona tylko raz');
  assert.ok(!log.contexts[0].userAgent.includes('HeadlessChrome'), 'User-Agent bez słowa HeadlessChrome');
  assert.equal(log.contexts[0].locale, 'pl-PL');
  assert.equal(r1.ok, true, 'Po JS-owym przejściu challenge (403, ale prawdziwa treść) traktujemy jako 200');
  assert.match(await r2.text(), /214 zł/);
  await fetchViaBrowser.close();
  assert.equal(log.browserClosed, 1);
  assert.deepEqual(
    log.visited,
    ['https://www.next.pl/', 'https://www.next.pl/a', 'https://www.next.pl/b'],
    'Rozgrzewka (strona główna) tylko raz na domenę, potem strony produktów',
  );
  assert.ok(log.mouseMoves > 0, 'Podczas rozgrzewki symulowany jest ruch myszy');
  assert.equal(log.pagesClosed, log.pagesOpened, 'Wszystkie otwarte strony zostały zamknięte');

  // prawdziwa blokada (krótka treść / wykryta przez looksBlocked) zostaje błędem
  const blockedFetch = createBrowserFetch({ launcher, channels: ['msedge'], looksBlocked: () => true });
  const rb = await blockedFetch('https://www.next.pl/c');
  assert.equal(rb.ok, false);
  await blockedFetch.close();

  assert.equal(browserFallbackEnabled({}), true);
  assert.equal(browserFallbackEnabled({ CI: 'true' }), false, 'W CI (GitHub Actions) bez przeglądarkowego fallbacku');
  assert.equal(browserFallbackEnabled({ CI: 'true', BROWSER_FALLBACK: '1' }), true);
  assert.equal(browserFallbackEnabled({ BROWSER_FALLBACK: '0' }), false);
}

// 14. Domena zablokowana raz w przebiegu: kolejne produkty są pomijane bez ponownych prób
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const blockedDomains = new Set();
    let calls = 0;
    const denied = async () => { calls++; return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Access Denied' }; };
    const opts = { retryDelayMs: 0, fetchImpl: denied, browserFetchImpl: denied, blockedDomains };
    const first = await scrapePrice('https://www.next.pl/pl/style/aaa/1', '.price', '', 'next.pl', opts);
    const callsAfterFirst = calls;
    const second = await scrapePrice('https://www.next.pl/pl/style/bbb/2', '.price', '', 'next.pl', opts);
    assert.equal(first.blocked, true);
    assert.ok(blockedDomains.has('next.pl'));
    assert.equal(second.blocked, true);
    assert.equal(calls, callsAfterFirst, 'Drugi produkt tej samej domeny nie wykonuje żadnych zapytań');
    // inna domena nie jest dotknięta
    const other = await scrapePrice('https://www.zara.com/pl/x', '.price', '', 'zara.com', opts);
    assert.ok(calls > callsAfterFirst && other.blocked === true);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 15. Standardowa domena: zwykły fetch dostaje 403, emulacja przeglądarki (Impit) przechodzi -> cena bez ScraperAPI
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const seen = [];
    const res = await scrapePrice('https://gildia.pl/tomb-raider-archiwa-tom-1-wyd-2025.html', '.price', '', 'gildia.pl', {
      retryDelayMs: 0,
      fetchImpl: async (url, init) => {
        const plain = 'User-Agent' in (init.headers ?? {});
        seen.push(plain ? 'plain' : 'impit');
        if (plain) return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Forbidden' };
        return { ok: true, status: 200, statusText: 'OK', text: async () => '<html><head><title>Tomb Raider</title></head><body><span class="price">187,49 zł</span></body></html>' };
      },
    });
    assert.deepEqual(seen, ['plain', 'plain', 'impit'], 'Dwie próby zwykłe, potem pierwsza próba Impit zwraca cenę');
    assert.equal(res.price, 187.49);
    assert.equal(res.blocked, false);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 16. Standardowa domena: Impit przechodzi blokadę, ale selektor nie pasuje -> zwykły błąd, nie "blocked"
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const res = await scrapePrice('https://gildia.pl/x.html', '.nie-ma-takiego', '', 'gildia.pl', {
      retryDelayMs: 0,
      fetchImpl: async (url, init) => ('User-Agent' in (init.headers ?? {})
        ? { ok: false, status: 403, statusText: 'Forbidden', text: async () => '' }
        : { ok: true, status: 200, statusText: 'OK', text: async () => '<html><body>brak ceny</body></html>' }),
    });
    assert.equal(res.blocked, false);
    assert.equal(res.price, null);
    assert.ok(res.error);
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 17. Standardowa domena: wszystko zablokowane -> blocked: true; strona dostępna zwykłym fetch nie woła Impita
{
  const saved = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  try {
    const denied = await scrapePrice('https://gildia.pl/y.html', '.price', '', 'gildia.pl', {
      retryDelayMs: 0,
      fetchImpl: async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => '' }),
    });
    assert.equal(denied.blocked, true);

    let calls = 0;
    const fine = await scrapePrice('https://sklep.pl/z.html', '.price', '', 'sklep.pl', {
      retryDelayMs: 0,
      fetchImpl: async (url, init) => {
        calls++;
        return { ok: true, status: 200, statusText: 'OK', text: async () => '<html><body><span class="price">10,00 zł</span></body></html>' };
      },
    });
    assert.equal(fine.price, 10);
    assert.equal(calls, 1, 'Bez blokady wystarcza jedno zwykłe zapytanie');
  } finally {
    if (saved !== undefined) process.env.SCRAPER_API_KEY = saved;
  }
}

// 18. Tryb lokalny z kluczem ScraperAPI: najpierw metody lokalne (darmowe), ScraperAPI nie jest wołane
{
  const seen = [];
  const res = await scrapePrice('https://www.zara.com/pl/pl/produkt-p1.html', '.price', '', 'zara.com', {
    scraperApiKey: 'test-key',
    mode: 'local',
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      seen.push(url);
      return { ok: true, status: 200, statusText: 'OK', text: async () => '<html><body><span class="price">199,00 zł</span></body></html>' };
    },
  });
  assert.equal(res.price, 199);
  assert.equal(seen.length, 1);
  assert.ok(!seen[0].includes('scraperapi.com'), 'ScraperAPI nie jest używane, gdy metody lokalne działają');
}

// 19. Tryb lokalny z kluczem: lokalne zablokowane (Impit i przeglądarka) -> dopiero wtedy ScraperAPI
{
  const seen = [];
  const res = await scrapePrice('https://www.next.pl/pl/style/q/9', '.price', '', 'next.pl', {
    scraperApiKey: 'test-key',
    mode: 'local',
    retryDelayMs: 0,
    blockedDomains: new Set(),
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.includes('scraperapi.com')) {
        return { ok: true, status: 200, statusText: 'OK', text: async () => '<html><body><span class="price">214 zł</span></body></html>' };
      }
      return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Access Denied' };
    },
    browserFetchImpl: async () => { seen.push('browser'); return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Access Denied' }; },
  });
  assert.equal(res.price, 214);
  assert.equal(seen.filter((u) => u === 'browser').length, 1, 'Przeglądarka próbowana raz przed ScraperAPI');
  assert.ok(seen.at(-1).includes('scraperapi.com'));
  assert.ok(seen.findIndex((u) => u === 'browser') < seen.findIndex((u) => u.includes('scraperapi.com')), 'Lokalne przed ScraperAPI');
}

// 20. Tryb cloud z kluczem: od razu ScraperAPI (bez metod lokalnych)
{
  const seen = [];
  const res = await scrapePrice('https://www.zara.com/pl/pl/produkt-p2.html', '.price', '', 'zara.com', {
    scraperApiKey: 'test-key',
    mode: 'cloud',
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      seen.push(url);
      return { ok: true, status: 200, statusText: 'OK', text: async () => '<html><body><span class="price">99,00 zł</span></body></html>' };
    },
  });
  assert.equal(res.price, 99);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].includes('scraperapi.com'));
}

// 21. scrapeMode: domyślnie lokalny poza CI, cloud w CI, wymuszenie przez SCRAPE_MODE
{
  const { scrapeMode } = await import('../src/browser-fetch.js');
  assert.equal(scrapeMode({}), 'local');
  assert.equal(scrapeMode({ CI: 'true' }), 'cloud');
  assert.equal(scrapeMode({ CI: 'true', SCRAPE_MODE: 'local' }), 'local');
  assert.equal(scrapeMode({ SCRAPE_MODE: 'cloud' }), 'cloud');
  assert.equal(scrapeMode({ SCRAPE_MODE: 'bzdura' }), 'local');
}

// 22. Limit dzienny: scraperApiAllowed=false pomija ScraperAPI (cloud, domena SPA) i nie woła sieci
{
  const seen = [];
  const res = await scrapePrice('https://www.zara.com/pl/pl/produkt-p3.html', '.price', '', 'zara.com', {
    scraperApiKey: 'test-key',
    mode: 'cloud',
    scraperApiAllowed: false,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      seen.push(url);
      return { ok: true, status: 200, statusText: 'OK', text: async () => '<html><body><span class="price">99,00 zł</span></body></html>' };
    },
  });
  assert.equal(seen.length, 0, 'ScraperAPI nie powinno być wołane');
  assert.equal(res.skipped, true);
  assert.equal(res.blocked, false);
  assert.equal(res.error, null);
  assert.equal(res.price, null);
}

// 23. Limit dzienny: zwykła domena zablokowana + klucz, ale produkt sprawdzony dziś -> pominięte, bez zapytania do ScraperAPI
{
  const seen = [];
  const res = await scrapePrice('https://example-shop.pl/p/1', '.price', '', 'example-shop.pl', {
    scraperApiKey: 'test-key',
    mode: 'cloud',
    scraperApiAllowed: false,
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      seen.push(url);
      return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'Forbidden' };
    },
  });
  assert.ok(seen.every((u) => !u.includes('scraperapi.com')), 'Żadne zapytanie nie idzie przez ScraperAPI');
  assert.equal(res.skipped, true);
  assert.equal(res.error, null);
}

// 24. Limit dzienny: darmowa ścieżka działa mimo zakazu ScraperAPI (cena pobrana bezpośrednio)
{
  const res = await scrapePrice('https://example-shop.pl/p/2', '.price', '', 'example-shop.pl', {
    scraperApiKey: 'test-key',
    mode: 'cloud',
    scraperApiAllowed: false,
    retryDelayMs: 0,
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => '<html><body><span class="price">49,00 zł</span></body></html>' }),
  });
  assert.equal(res.price, 49);
  assert.ok(!res.skipped);
}

// 25. JD Sports: kod z banera w osadzonym JSON-ie (HTML zakodowany URL-em) -> -15% od 300 zł, kod SANTA15
{
  const encoded = encodeURIComponent('<div>-15% od 300 zł|kod: SANTA15</div>');
  const page = `<html><body><span class="price">139,99 zł</span>
    <script>window.__WIDGETS__={"content":"<div class=\\"widget html_editor\\">${encoded}</div>","tooltip":null}</script></body></html>`;
  assert.ok(isJdSportsDomain('jdsports.pl'));
  const res = await scrapePrice('https://jdsports.pl/damskie/ubrania/t-shirty/p', 'span.price', '', 'jdsports.pl', {
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => page }),
    retryDelayMs: 0,
  });
  assert.equal(res.price, 139.99);
  assert.ok(res.discount, 'powinien zostać wykryty rabat');
  assert.equal(res.discount.value, 15);
  assert.equal(res.discount.isPercent, true);
  assert.equal(res.discount.couponCode, 'SANTA15');
  assert.equal(res.discount.minOrderAmount, 300);
}

// 26. JD Sports: ten sam baner jako zwykły element DOM (po renderowaniu JS) oraz brak banera
{
  const dom = cheerio.load('<div class="promo"><span>-20% z kodem: WINTER20</span></div>');
  const d = extractJdDiscount(dom, '<html></html>');
  assert.equal(d.value, 20);
  assert.equal(d.couponCode, 'WINTER20');
  assert.equal(d.minOrderAmount, null);
  assert.equal(extractJdDiscount(cheerio.load('<p>Bez promocji 139,99 zł</p>'), '<p>Bez promocji</p>'), null);
}

// 27. Answear: parser rabatu — goła plakietka -21% to przecena (null), rabatem jest "extra -5%"
{
  assert.equal(parseDiscountDomain('-21%', 'answear.com'), null);
  const extra = parseDiscountDomain('extra -5% w koszyku*', 'answear.com');
  assert.equal(extra.value, 5);
  assert.equal(extra.isPercent, true);
  assert.equal(parseDiscountDomain('-21%extra -5% w koszyku*', 'answear.com').value, 5, 'procent po słowie extra, nie pierwszy w tekście');
  const withCode = parseDiscountDomain('extra -10% z kodem: AT*', 'answear.com');
  assert.equal(withCode.value, 10);
  assert.equal(withCode.couponCode, 'AT*');
  assert.equal(parseDiscountDomain('-20% z kodem: SALE20!', 'answear.com').value, 20);
  assert.equal(parseDiscountDomain('-20%', 'wearmedicine.com').value, 20, 'inne domeny zachowują dotychczasowe zachowanie');
}

// 28. Answear: scrapePrice — selektor rabatu dopasowuje kilka plakietek; "-21%" pomijamy, bierzemy "extra -5%" i próg z przypisu
{
  const page = `<html><body><div data-test="activeProductCard">
    <span data-test="productLabel">-21%</span><span data-test="productLabel">extra -5% w koszyku*</span>
    <div class="Price__wrapper__ab12"><div class="Price__priceSale__x"><span>175,99 zł</span></div></div>
    <div>Cena regularna: 439,99 zł -60%</div>
    <div class="club">Korzystaj z rabatu 10% od cen regularnych. Za ten produkt odłożysz do 18,00 zł</div>
    <p>*extra -5% w koszyku przy zakupach za min. 399 zł.</p></div></body></html>`;
  const priceSel = '[class*="Price__wrapper__"] [class*="priceSale"] span, [class*="Price__wrapper__"] [class*="priceRegular"]';
  const discSel = '[data-test="activeProductCard"] [data-test="productLabel"]';
  const res = await scrapePrice('https://answear.com/p/guess-1566928', priceSel, discSel, 'answear.com', {
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => page }),
    retryDelayMs: 0,
  });
  assert.equal(res.price, 175.99);
  assert.equal(res.discount.value, 5, 'nie -21% (przecena); klub nie dolicza się, bo przecena (-60%) jest większa niż 10% od ceny regularnej');
  assert.equal(res.discount.minOrderAmount, 399);

  // selektor rabatu z arkusza jest ignorowany (rabat czytany w kodzie) — nawet błędny nie psuje wyniku
  const res2 = await scrapePrice('https://answear.com/p/guess-1566928', priceSel, '[data-test="productLabel"]:first-child', 'answear.com', {
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => page }),
    retryDelayMs: 0,
  });
  assert.equal(res2.discount.value, 5);
  assert.equal(res2.discount.minOrderAmount, 399);

  // strona bez rabatu extra -> brak rabatu (sama przecena)
  const plain = `<html><body><div data-test="activeProductCard"><span data-test="productLabel">-21%</span><div class="Price__wrapper__a"><div class="Price__priceSale__b"><span>175,99 zł</span></div></div><div>Cena regularna: 439,99 zł -60%</div></div></body></html>`;
  const res3 = await scrapePrice('https://answear.com/p/x', priceSel, discSel, 'answear.com', {
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => plain }),
    retryDelayMs: 0,
  });
  assert.equal(res3.price, 175.99);
  assert.equal(res3.discount ?? null, null);
  assert.equal(extractAnswearExtra((await import('cheerio')).load('<p>Bez promocji</p>')), null);

  // plakietki podobnych produktów ("extra -10%") nie mogą trafić do tego produktu
  const similar = `<html><body><div data-test="activeProductCard"><span data-test="productLabel">-21%</span>
    <div class="Price__wrapper__a"><div class="Price__priceSale__b"><span>175,99 zł</span></div></div><div>Cena regularna: 439,99 zł</div></div>
    <section class="similar"><span data-test="productLabel">extra -10% w koszyku*</span></section>
    <p>*extra -10% w koszyku przy zakupach za min. 399 zł.</p></body></html>`;
  const res4 = await scrapePrice('https://answear.com/p/y', priceSel, discSel, 'answear.com', {
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => similar }),
    retryDelayMs: 0,
  });
  assert.equal(res4.price, 175.99);
  assert.equal(res4.discount ?? null, null, 'extra z kafelka podobnego produktu nie jest rabatem tego produktu');
}

// 29. Answear Club: stałe 10% od ceny regularnej; nie dolicza się, gdy przecena >= 10% od ceny regularnej
{
  assert.equal(answearClubDiscount(100, null).value, 90, 'brak ceny regularnej = produkt bez przeceny');
  assert.equal(answearClubDiscount(100, 100).value, 90);
  assert.equal(answearClubDiscount(100, 105).value, 94.5, 'przecena <10% -> klub obniża do 90% ceny regularnej');
  assert.equal(answearClubDiscount(100, 120), null, '90% z 120 = 108 > 100');
  assert.equal(answearClubDiscount(90, 100), null, 'przecena równa 10% -> klub niczego nie dodaje');
  assert.equal(answearClubDiscount(175.99, 439.99), null, 'sweter -60%');
  assert.equal(answearClubDiscount(100, 100, { ANSWEAR_CLUB: '0' }), null, 'wyłączony zmienną');
  assert.equal(answearClubDiscount(100, 100).isFinalPrice, true);

  const club = answearClubDiscount(100, 100);
  const extra5 = { value: 5, isPercent: true, minOrderAmount: 399 };
  const extra20 = { value: 20, isPercent: true, minOrderAmount: 399 };
  assert.equal(pickBestAnswearDiscount(100, extra5, club), club, 'klub (90) lepszy niż extra -5% (95)');
  assert.equal(pickBestAnswearDiscount(100, extra20, club), extra20, 'extra -20% (80) lepszy niż klub (90)');
  assert.equal(pickBestAnswearDiscount(100, null, club), club);
  assert.equal(pickBestAnswearDiscount(100, extra5, null), extra5);
  assert.equal(pickBestAnswearDiscount(100, null, null), null);
  assert.equal(pickBestAnswearDiscount(100, { value: 10, isPercent: true }, club), club, 'remis (90 = 90) wygrywa klub, bo bez progu zamówienia');

  const cheerioMod = await import('cheerio');
  assert.equal(extractAnswearRegularPrice(cheerioMod.load('<div data-test="activeProductCard">Cena regularna: 1 299,99 zł -50%</div>')), 1299.99);
  assert.equal(extractAnswearRegularPrice(cheerioMod.load('<div data-test="activeProductCard">Cena aktualna: 100 zł</div>')), null);
}

// 30. Answear: produkt bez przeceny (nie ma "Cena regularna") dostaje rabat klubowy 10%
{
  const page = `<html><body><div data-test="activeProductCard"><div class="Price__wrapper__a"><div class="Price__priceRegular__b"><span>200,00 zł</span></div></div></div></body></html>`;
  const priceSel = '[class*="Price__wrapper__"] [class*="priceSale"] span, [class*="Price__wrapper__"] [class*="priceRegular"]';
  const res = await scrapePrice('https://answear.com/p/z', priceSel, '', 'answear.com', {
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => page }),
    retryDelayMs: 0,
  });
  assert.equal(res.price, 200);
  assert.equal(res.discount.isFinalPrice, true);
  assert.equal(res.discount.value, 180);
  assert.match(res.discount.discountStr, /Answear Club/);
}

// 31-34. Cena bez selektora albo po chybieniu selektora: dane strukturalne tej samej strony (dla każdej domeny)
{
  const ld = (price, cur = 'PLN') => `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Body","offers":{"@type":"Offer","priceCurrency":"${cur}","price":"${price}","availability":"https://schema.org/InStock"}}</script>`;
  const makeFetch = (html, counter) => async () => { counter.n++; return { ok: true, status: 200, statusText: 'OK', text: async () => html }; };
  const savedKey = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  const opts = (counter, html) => ({ mode: 'cloud', retryDelayMs: 0, fetchImpl: makeFetch(html, counter) });

  // 31. brak selektora + JSON-LD (np. annsummers.com): cena bez żadnej konfiguracji, jedno pobranie
  {
    const c = { n: 0 };
    const html = `<html><head><title>Body</title>${ld('47.00')}</head><body></body></html>`;
    const res = await scrapePrice('https://www.annsummers.com/p/body/2028304.html', '', '', 'annsummers.com', opts(c, html));
    assert.equal(res.price, 47);
    assert.equal(res.error, null);
    assert.equal(c.n, 1, 'bez ponownych pobrań');
  }

  // 32. selektor chybił na zwykłej (nie-SPA) domenie: cena z JSON-LD zamiast błędu i kolejnych prób
  {
    const c = { n: 0 };
    const html = `<html><head><title>Sklep</title>${ld('129.99')}</head><body><div class="nowa-klasa">x</div></body></html>`;
    const res = await scrapePrice('https://sklep.example/p/1', '.stara-klasa-ceny', '', 'sklep.example', opts(c, html));
    assert.equal(res.price, 129.99);
    assert.equal(res.error, null);
    assert.equal(c.n, 1, 'chybiony selektor nie uruchamia ponownego pobierania');
  }

  // 33. meta i itemprop też są źródłem; kolejność: JSON-LD, meta, itemprop
  {
    assert.deepEqual(extractStructuredPrice(cheerio.load('<meta property="product:price:amount" content="89,90">')), { raw: '89,90', source: 'meta', currency: null });
    assert.deepEqual(extractStructuredPrice(cheerio.load('<meta property="product:price:amount" content="89,90"><meta property="product:price:currency" content="pln">')), { raw: '89,90', source: 'meta', currency: 'PLN' });
    assert.deepEqual(extractStructuredPrice(cheerio.load('<span itemprop="price" content="12.50">12,50 zł</span><meta itemprop="priceCurrency" content="EUR">')), { raw: '12.50', source: 'itemprop', currency: 'EUR' });
    assert.deepEqual(extractStructuredPrice(cheerio.load('<span itemprop="price">25,00 zł</span>')), { raw: '25,00 zł', source: 'itemprop', currency: null });
    assert.equal(extractStructuredPrice(cheerio.load('<div>brak</div>')), null);
    const both = cheerio.load(`${ld('10.00')}<meta property="product:price:amount" content="99">`);
    assert.equal(extractStructuredPrice(both).source, 'JSON-LD');
  }

  // 34. brak selektora i brak danych strukturalnych: czytelny błąd (nie „Selektor \"\" nie znalazł”)
  {
    const c = { n: 0 };
    const res = await scrapePrice('https://sklep.example/p/2', '', '', 'sklep.example', opts(c, '<html><body><div>nic</div></body></html>'));
    assert.equal(res.price, null);
    assert.match(String(res.error), /Brak selektora/);
  }

  if (savedKey !== undefined) process.env.SCRAPER_API_KEY = savedKey;
}

// 35. Ostrzeżenie o rozjeździe selektora z danymi strukturalnymi (>5%), bez zmiany wyniku
{
  const html = (price) => cheerio.load(`<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"${price}"}}</script>`);
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    assert.equal(warnIfPriceDiverges(html('100.00'), 102), null, '2% to jeszcze nie rozjazd');
    assert.equal(warnIfPriceDiverges(html('100.00'), 105), null, 'dokładnie 5% w górę: poniżej progu po normalizacji do większej ceny');
    const msg = warnIfPriceDiverges(html('100.00'), 130);
    assert.match(msg, /Rozjazd cen: selektor 130 vs JSON-LD 100/);
    assert.equal(warnIfPriceDiverges(cheerio.load('<div></div>'), 130), null, 'brak danych strukturalnych: bez ostrzeżenia');
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warnings.length, 1);
}

// 36. Kontrola waluty: cena z danych strukturalnych w obcej walucie nie trafia do arkusza jako złotówki
{
  const ld = (price, cur) => `<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","priceCurrency":"${cur}","price":"${price}"}}</script>`;
  const page = (cur) => `<html><head><title>Body</title>${ld('24.00', cur)}</head><body></body></html>`;
  const savedKey = process.env.SCRAPER_API_KEY;
  const savedCur = process.env.PRICE_CURRENCY;
  delete process.env.SCRAPER_API_KEY;
  delete process.env.PRICE_CURRENCY;
  const run = (html) => scrapePrice('https://www.annsummers.com/p/x/1.html', '', '', 'annsummers.com', {
    mode: 'cloud', retryDelayMs: 0, fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => html }),
  });

  assert.equal(expectedCurrency({}), 'PLN');
  assert.equal(expectedCurrency({ PRICE_CURRENCY: 'eur' }), 'EUR');
  assert.equal(expectedCurrency({ PRICE_CURRENCY: 'any' }), null);
  assert.equal(expectedCurrency({ PRICE_CURRENCY: '' }), null);

  const usd = await run(page('USD'));
  assert.equal(usd.price, null, 'USD nie może wylądować w arkuszu jako PLN');
  assert.match(String(usd.error), /w USD, oczekiwano PLN/);

  const pln = await run(page('PLN'));
  assert.equal(pln.price, 24);

  process.env.PRICE_CURRENCY = 'any';
  assert.equal((await run(page('USD'))).price, 24, 'PRICE_CURRENCY=any wyłącza kontrolę');
  delete process.env.PRICE_CURRENCY;

  // cena z selektora w obcej walucie danych strukturalnych: tylko ostrzeżenie
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    checkCurrency({ raw: '24', source: 'JSON-LD', currency: 'USD' }, false, {});
    assert.equal(warnings.length, 1);
    assert.doesNotThrow(() => checkCurrency({ raw: '24', source: 'JSON-LD', currency: null }, true, {}));
    assert.doesNotThrow(() => checkCurrency(null, true, {}));
    assert.throws(() => checkCurrency({ raw: '24', source: 'JSON-LD', currency: 'GBP' }, true, {}), /w GBP/);
  } finally {
    console.warn = origWarn;
  }

  if (savedKey !== undefined) process.env.SCRAPER_API_KEY = savedKey;
  if (savedCur !== undefined) process.env.PRICE_CURRENCY = savedCur;
}

// 37. Cookie reguły sklepu: wysyłane do sklepu, ale nigdy do ScraperAPI
{
  const seen = [];
  const savedKey = process.env.SCRAPER_API_KEY;
  delete process.env.SCRAPER_API_KEY;
  const html = `<html><head><title>X</title><script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","priceCurrency":"PLN","price":"105.00"}}</script></head><body></body></html>`;
  const res = await scrapePrice('https://www.annsummers.com/p/x/1.html', '', '', 'annsummers.com', {
    mode: 'cloud', retryDelayMs: 0, cookie: 'GlobalE_Data=abc',
    fetchImpl: async (url, init) => { seen.push({ url, cookie: init.headers?.Cookie ?? null }); return { ok: true, status: 200, statusText: 'OK', text: async () => html }; },
  });
  assert.equal(res.price, 105);
  assert.deepEqual(seen, [{ url: 'https://www.annsummers.com/p/x/1.html', cookie: 'GlobalE_Data=abc' }]);
  if (savedKey !== undefined) process.env.SCRAPER_API_KEY = savedKey;
}

console.log('✅ Wszystkie testy price-tracker zakończone sukcesem!');

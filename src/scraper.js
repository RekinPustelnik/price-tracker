// =============================================================================
// scraper.js — Pobieranie HTML i wyciąganie ceny za pomocą CSS selektora
// =============================================================================

import * as cheerio from 'cheerio';
import { getImpitFetch } from './impit-fetch.js';
import { createBrowserFetch, browserFallbackEnabled, scrapeMode } from './browser-fetch.js';

// Rotacja User-Agentów żeby zmniejszyć ryzyko blokady
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
];

const TIMEOUT_MS = 45_000;
const TIMEOUT_RENDER_MS = 90_000;

// Domeny SPA / z zaawansowaną ochroną antybotową (Akamai/Cloudflare/PerimeterX),
// wymagające renderowania JavaScript w przeglądarce (ScraperAPI z render=true). Bez klucza ScraperAPI
// próbujemy pobrać stronę bezpośrednio z emulacją przeglądarki (impit-fetch.js).
// Bezpośredni fetch zwraca challenge bota (Akamai/PerimeterX) lub kod 403 zamiast HTML z ceną.
const JS_RENDER_DOMAINS = [
  'zara.com',
  'next.pl',
  'nextdirect.com',
  'next.co.uk',
];

// Domeny Zalando — w HTML-u zawierają dane GraphQL z cenami i kuponami (incentives).
const ZALANDO_DOMAINS = [
  'zalando.pl', 'zalando.de', 'zalando.fr', 'zalando.it', 'zalando.es',
  'zalando.nl', 'zalando.be', 'zalando.at', 'zalando.ch', 'zalando.co.uk',
  'zalando.se', 'zalando.dk', 'zalando.fi', 'zalando.no', 'zalando.ie',
];

let realBrowserFetch = null;
/** Prawdziwa przeglądarka headless (Chrome/Edge) — jedna na cały przebieg. */
export function getRealBrowserFetch() {
  realBrowserFetch ??= createBrowserFetch({ looksBlocked: (html) => detectBotBlock(200, html) });
  return realBrowserFetch;
}

/** Zamyka przeglądarkę, jeśli była uruchomiona. Wywołaj na końcu przebiegu. */
export async function closeBrowsers() {
  await realBrowserFetch?.close();
}

/**
 * Sprawdza, czy dana domena wymaga renderowania JavaScript.
 */
function requiresJsRender(domain) {
  return JS_RENDER_DOMAINS.some(d => domain === d || domain.endsWith('.' + d));
}

/**
 * Sprawdza, czy dana domena to Zalando.
 */
export function isZalandoDomain(domain) {
  return ZALANDO_DOMAINS.some(d => domain === d || domain.endsWith('.' + d));
}

/**
 * Zwraca losowy User-Agent z listy.
 */
function randomUserAgent() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

/**
 * Buduje nagłówki udające prawdziwą przeglądarkę.
 */
function buildHeaders(url) {
  const origin = new URL(url).origin;
  return {
    'User-Agent': randomUserAgent(),
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
    'Accept-Encoding': 'gzip, deflate, br',
    'Referer': origin + '/',
    'Cookie': 'localization=PL; cart_currency=PLN;',
    'DNT': '1',
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-User': '?1',
    'Sec-CH-UA': '"Chromium";v="126", "Google Chrome";v="126", "Not-A.Brand";v="8"',
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': '"Windows"',
    'Cache-Control': 'max-age=0',
  };
}

const LOCAL_HEADERS = (url) => ({
  'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
  'Referer': new URL(url).origin + '/',
});

/**
 * Metody "lokalne" (bez płatnego ScraperAPI): 1) emulacja przeglądarki (Impit), a gdy to zablokowane
 * (np. Akamai wymaga wykonania JS) 2) prawdziwa przeglądarka headless z udawaną aktywnością.
 * Domena, na której obie zawiodą, trafia do options.blockedDomains i kolejne produkty w tym przebiegu ją pomijają.
 * Zwraca wynik w formacie fetchAndParse (+ skipped: true, gdy domena była już zablokowana wcześniej).
 */
async function tryLocalMethods(url, selector, discountSelector, domain, options, fetchOptions) {
  if (options.blockedDomains?.has(domain)) {
    console.log(`  ⚠ Domena ${domain} była już zablokowana w tym przebiegu — pomijam metody lokalne`);
    return { price: null, allBlocked: true, lastError: `Domena ${domain} zablokowana (wcześniejszy produkt w tym przebiegu)`, skipped: true };
  }

  console.log(`  → Metody lokalne: emulacja przeglądarki (Impit)...`);
  let result = await fetchAndParse(
    url, selector, discountSelector, LOCAL_HEADERS(url),
    3, domain, url, TIMEOUT_MS,
    { ...fetchOptions, fetchImpl: options.fetchImpl ?? getImpitFetch() },
  );

  const browserFetchImpl = options.browserFetchImpl ?? (!options.fetchImpl && browserFallbackEnabled() ? getRealBrowserFetch() : null);
  if (result.price === null && result.allBlocked && browserFetchImpl) {
    console.log(`  → Impit zablokowany — próba przez prawdziwą przeglądarkę (headless)...`);
    result = await fetchAndParse(
      url, selector, discountSelector, {}, 1, domain, url, TIMEOUT_RENDER_MS,
      { ...fetchOptions, fetchImpl: browserFetchImpl },
    );
  }

  if (result.price === null && result.allBlocked) options.blockedDomains?.add(domain);
  return result;
}

/**
 * Wykrywa strony blokad antybotowych (Akamai, Cloudflare, PerimeterX)
 * na podstawie kodu statusu HTTP lub znaczników w treści HTML (również przy HTTP 200).
 *
 * @param {number} status
 * @param {string} [html='']
 * @returns {boolean}
 */
export function detectBotBlock(status, html = '') {
  const blockedCodes = [400, 401, 403, 406, 429, 503];
  if (blockedCodes.includes(status)) {
    return true;
  }

  if (!html) return false;

  // Sprawdzamy szerszy prefiks (min. 15 KB), bo strony błędów Akamai/Next mają rozbudowany <style>/<svg> przed treścią (ok. 4.2 KB)
  const rawHtmlLower = html.slice(0, 15000).toLowerCase();
  const titleMatch = rawHtmlLower.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].trim() : '';

  return (
    pageTitle === 'access denied' ||
    pageTitle.includes('attention required') ||
    pageTitle.includes('just a moment') ||
    pageTitle.includes('robot or human') ||
    pageTitle.includes('verify you are human') ||
    rawHtmlLower.includes("you don't have permission to access") ||
    rawHtmlLower.includes('errors.edgesuite.net') ||
    rawHtmlLower.includes('sec-if-cpt-container') ||
    rawHtmlLower.includes('scf-akamai-protected-by') ||
    rawHtmlLower.includes('cf-browser-verification') ||
    rawHtmlLower.includes('challenge-platform') ||
    rawHtmlLower.includes('_sec/cp_challenge') ||
    rawHtmlLower.includes('bm-verify') ||
    rawHtmlLower.includes('it appears that you have encountered a technical problem while browsing next')
  );
}

/**
 * Wynik „pominięto”: produkt był dziś już sprawdzony, więc nie wydajemy kredytów ScraperAPI.
 * Nie jest to błąd ani blokada (nie zwiększa licznika błędów).
 */
function scraperApiSkippedResult() {
  console.log(`  ⏭ ScraperAPI pominięte — produkt był już dziś sprawdzony (limit: 1 użycie dziennie)`);
  return { price: null, discount: null, ogImage: null, blocked: false, skipped: true, error: null };
}

export async function scrapePrice(url, selector, discountSelector = '', domain = '', options = {}) {
  let lastError = '';
  const needsRender = requiresJsRender(domain);
  const fetchOptions = {
    fetchImpl: options.fetchImpl,
    retryDelayMs: options.retryDelayMs,
    cookie: options.cookie, // opcjonalne ciasteczko wymuszające kraj/walutę (reguła sklepu w src/domains.js)
  };

  // ── Domeny SPA / z ochroną antybotową (np. Zara, Next) ──
  // Tryb lokalny (domyślnie poza CI): najpierw darmowe metody lokalne, ScraperAPI dopiero na końcu.
  // Tryb cloud (GitHub Actions): od razu ScraperAPI z render=true.
  if (needsRender) {
    const scraperApiKey = options.scraperApiKey ?? process.env.SCRAPER_API_KEY;
    const mode = options.mode ?? scrapeMode();

    if (!scraperApiKey || mode === 'local') {
      const local = await tryLocalMethods(url, selector, discountSelector, domain, options, fetchOptions);
      if (local.price !== null) {
        return {
          price: local.price,
          discount: local.discount,
          sellerName: local.sellerName,
          ogImage: local.ogImage,
          blocked: false,
          error: null,
        };
      }
      if (!scraperApiKey) {
        if (local.allBlocked) {
          console.log(`  ⚠ Domena ${domain} zablokowana mimo emulacji przeglądarki i przeglądarki headless (ustaw SCRAPER_API_KEY)`);
          return {
            price: null,
            discount: null,
            ogImage: null,
            blocked: true,
            error: `Domena ${domain} zablokowana przez zabezpieczenia antybotowe mimo emulacji przeglądarki (brak klucza SCRAPER_API_KEY)`,
          };
        }
        return { price: null, discount: null, ogImage: null, blocked: false, error: local.lastError };
      }
      console.log(`  → Metody lokalne nie dały ceny — ScraperAPI z render=true...`);
      lastError = local.lastError;
    }

    if (options.scraperApiAllowed === false) return scraperApiSkippedResult();

    if (mode !== 'local') console.log(`  → Domena SPA — ScraperAPI z render=true...`);
    const proxyUrlPl = `https://api.scraperapi.com?api_key=${scraperApiKey}&url=${encodeURIComponent(url)}&render=true&country_code=pl`;
    const renderResult = await fetchAndParse(proxyUrlPl, selector, discountSelector, {}, 1, domain, url, TIMEOUT_RENDER_MS, fetchOptions);
    if (renderResult.price !== null) {
      return {
        price: renderResult.price,
        discount: renderResult.discount,
        sellerName: renderResult.sellerName,
        ogImage: renderResult.ogImage,
        blocked: false,
        error: null,
      };
    }
    lastError = renderResult.lastError;

    // Druga próba dla domen SPA: jeśli zawiodło (zwłaszcza blokada na małej puli PL), próbuj bez country_code=pl
    const retryUrl = renderResult.allBlocked
      ? `https://api.scraperapi.com?api_key=${scraperApiKey}&url=${encodeURIComponent(url)}&render=true`
      : proxyUrlPl;
    if (renderResult.allBlocked) {
      console.log(`  → Ponowna próba ScraperAPI (render=true bez country_code=pl)...`);
    }
    const retryResult = await fetchAndParse(retryUrl, selector, discountSelector, {}, 1, domain, url, TIMEOUT_RENDER_MS, fetchOptions);
    if (retryResult.price !== null) {
      return {
        price: retryResult.price,
        discount: retryResult.discount,
        sellerName: retryResult.sellerName,
        ogImage: retryResult.ogImage,
        blocked: false,
        error: null,
      };
    }
    lastError = retryResult.lastError || lastError;

    if (renderResult.allBlocked && retryResult.allBlocked) {
      return {
        price: null,
        discount: null,
        ogImage: null,
        blocked: true,
        error: lastError || `Strona ${domain} zablokowana nawet przez ScraperAPI z renderowaniem`,
      };
    }
    return { price: null, discount: null, ogImage: null, blocked: false, error: lastError };
  }

  // ── Standardowe domeny: Faza 1 (bezpośredni fetch) + Faza 2 (ScraperAPI fallback) ──
  console.log(`  → Próba bezpośrednia...`);
  const directResult = await fetchAndParse(url, selector, discountSelector, buildHeaders(url), 2, domain, url, TIMEOUT_MS, fetchOptions);
  if (directResult.price !== null) {
    return {
      price: directResult.price,
      discount: directResult.discount,
      sellerName: directResult.sellerName,
      ogImage: directResult.ogImage,
      blocked: false,
      error: null,
    };
  }
  lastError = directResult.lastError;
  let stillBlocked = directResult.allBlocked;

  // Faza 1b: zwykły fetch zablokowany (np. 403 po odcisku TLS) → metody lokalne (Impit, lokalnie także przeglądarka
  // headless). Nic nie kosztują, więc idą przed płatnym ScraperAPI.
  if (directResult.allBlocked) {
    const local = await tryLocalMethods(url, selector, discountSelector, domain, options, fetchOptions);
    if (local.price !== null) {
      return {
        price: local.price,
        discount: local.discount,
        sellerName: local.sellerName,
        ogImage: local.ogImage,
        blocked: false,
        error: null,
      };
    }
    lastError = local.lastError || lastError;
    stillBlocked = local.allBlocked;
  }

  const scraperApiKey = options.scraperApiKey ?? process.env.SCRAPER_API_KEY;
  if (scraperApiKey && options.scraperApiAllowed === false) return scraperApiSkippedResult();
  if (scraperApiKey) {
    console.log(`  → Próba przez ScraperAPI...`);
    const proxyUrl = `https://api.scraperapi.com?api_key=${scraperApiKey}&url=${encodeURIComponent(url)}`;
    const proxyResult = await fetchAndParse(proxyUrl, selector, discountSelector, {}, 1, domain, url, TIMEOUT_MS, fetchOptions);
    if (proxyResult.price !== null) {
      return {
        price: proxyResult.price,
        discount: proxyResult.discount,
        sellerName: proxyResult.sellerName,
        ogImage: proxyResult.ogImage || directResult.ogImage,
        blocked: false,
        error: null,
      };
    }
    if (!proxyResult.allBlocked) lastError = proxyResult.lastError;
    console.log(`  ⚠ ScraperAPI nie pomogło (możliwe wyczerpanie limitu)`);
  }

  if (stillBlocked) {
    return {
      price: null,
      discount: null,
      ogImage: null,
      blocked: true,
      error: lastError || 'Strona zablokowana przez zabezpieczenia antybotowe (np. Cloudflare/403)',
    };
  }
  return { price: null, discount: null, ogImage: null, blocked: false, error: lastError };
}

async function fetchAndParse(targetUrl, selector, discountSelector, headers, maxRetries, domain, originalUrl = targetUrl, timeoutMs = TIMEOUT_MS, options = {}) {
  let allBlocked = true;
  let lastError = '';
  const fetchFn = options.fetchImpl || globalThis.fetch;
  const sameHost = (() => { try { return new URL(targetUrl).host === new URL(originalUrl).host; } catch { return false; } })();
  const requestHeaders = options.cookie && sameHost ? { ...headers, Cookie: options.cookie } : headers;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchFn(targetUrl, {
        headers: requestHeaders,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
      });

      if (!response.ok) {
        if (!detectBotBlock(response.status)) {
          allBlocked = false;
        }
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const html = await response.text();
      if (detectBotBlock(response.status, html)) {
        throw new Error(`Strona ${domain} zablokowana przez zabezpieczenia antybotowe (Access Denied / Akamai / Challenge)`);
      }

      allBlocked = false;
      const $ = cheerio.load(html);

      // Ekstrakcja og:image / twitter:image (Feature 1)
      let ogImage = $('meta[property="og:image"]').attr('content') ||
                    $('meta[property="og:image:url"]').attr('content') ||
                    $('meta[name="twitter:image"]').attr('content') ||
                    $('meta[name="twitter:image:src"]').attr('content') ||
                    null;

      if (ogImage) {
        ogImage = ogImage.trim();
        try {
          ogImage = new URL(ogImage, originalUrl).href;
        } catch {
          ogImage = null;
        }
      }

      let effectiveSelector = selector;
      if (domain === 'perfectblue.pl' || domain === 'perfectblue.com') {
        if ($('meta[property="product:price:amount"]').length > 0) {
          effectiveSelector = 'meta[property="product:price:amount"]';
        }
      }

      let rawText = '';
      if (effectiveSelector) {
        const $el = $(effectiveSelector).first();
        if ($el.is('meta')) {
          rawText = $el.attr('content') || '';
        } else if ($el.is('input')) {
          rawText = $el.val() || '';
        } else {
          const clone = $el.clone();
          clone.find('script, style, noscript').remove();
          rawText = clone.text().trim();
        }
      }
      const fromSelector = Boolean(rawText);
      let structuredUsed = null;

      // Selektor pusty albo go nie ma: cena z danych strukturalnych tej samej, już pobranej strony.
      // Dzięki temu zmiana szablonu sklepu nie uruchamia kolejnych prób i cięższych metod pobierania.
      if (!rawText) {
        const reason = effectiveSelector ? `Selektor "${effectiveSelector}" pusty` : 'Brak selektora';
        if (requiresJsRender(domain)) {
          // Domeny SPA: dodatkowo pomocnicze selektory i heurystyka DOM
          console.log(`    ↳ ${reason} — próbuję fallback (JSON-LD / meta / heurystyka)...`);
          rawText = extractPriceFallback($, domain);
        } else {
          const structured = extractStructuredPrice($);
          if (structured) {
            console.log(`    ↳ ${reason} — cena z ${structured.source}: "${structured.raw}"`);
            rawText = structured.raw;
            structuredUsed = structured;
          }
        }
      }

      if (!rawText) {
        throw new Error(effectiveSelector
          ? `Selektor "${effectiveSelector}" nie znalazł elementu lub element jest pusty (brak też ceny w JSON-LD/meta)`
          : 'Brak selektora, a strona nie ma ceny w JSON-LD/meta (dodaj selektor w src/domains.js albo w kolumnie C arkusza)');
      }

      const price = parsePrice(rawText);

      if (price === null) {
        throw new Error(`Nie udało się sparsować ceny z tekstu: "${rawText}"`);
      }

      // Kontrola waluty: cena z danych strukturalnych w obcej walucie (np. USD z lokalizacji IP serwera) to nie złotówki
      checkCurrency(structuredUsed ?? (fromSelector ? extractStructuredPrice($) : null), structuredUsed !== null);

      // Kontrola przestarzałego selektora: cena z selektora vs dane strukturalne tej samej strony (tylko log)
      if (fromSelector) warnIfPriceDiverges($, price);

      let discount = null;
      if (isAnswearDomain(domain)) {
        // Answear: rabat czytany w całości w kodzie (selektor rabatu z arkusza jest ignorowany) — patrz extractAnswearExtra
        const extra = extractAnswearExtra($);
        const club = answearClubDiscount(price, extractAnswearRegularPrice($));
        if (extra) console.log(`  ✓ Answear: extra -${extra.value}% w koszyku${extra.minOrderAmount ? ` (min. ${extra.minOrderAmount} zł)` : ''}`);
        if (club) console.log(`  ✓ Answear Club: ${club.value.toFixed(2)} zł (-${ANSWEAR_CLUB.percent}% od ceny regularnej)`);
        discount = pickBestAnswearDiscount(price, extra, club);
      } else if (isWojasDomain(domain)) {
        // Wojas: baner z kodem + data końca z licznika (poza elementem z tekstem), czytane w kodzie — patrz extractWojasPromo
        discount = extractWojasPromo($);
        if (discount) {
          const val = discount.isFinalPrice ? `cena ${discount.value} zł` : `${discount.value}${discount.isPercent ? '%' : ' zł'}`;
          console.log(`  ✓ Wojas: ${discount.rawCode ?? 'rabat'} (${val}${discount.minOrderAmount ? `, min. ${discount.minOrderAmount} zł` : ''}${discount.expiresAt ? ', z datą końca' : ''})`);
        }
      } else if (discountSelector) {
        const cloneDesc = $(discountSelector).first().clone();
        cloneDesc.find('script, style, noscript').remove();
        const rawDiscount = cloneDesc.text().trim();
        if (rawDiscount) {
          discount = parseDiscountDomain(rawDiscount, domain);
        }
      }

      // Zalando: wyciągnij kupon (incentive) z zagnieżdżonego JSON-a GraphQL
      if (isZalandoDomain(domain) && !discount) {
        const zalandoIncentive = extractZalandoIncentive($);
        if (zalandoIncentive) {
          discount = zalandoIncentive;
          console.log(`  ✓ Zalando incentive: kod ${discount.couponCode}, wartość: ${discount.value}${discount.isPercent ? '%' : ' zł'}${discount.minOrderAmount ? ` (min. ${discount.minOrderAmount} zł)` : ''}`);
        }
      }

      // JD Sports: baner z kodem ("-15% od 300 zł | kod: SANTA15") siedzi w osadzonym JSON-ie (zakodowany URL-em)
      if (isJdSportsDomain(domain) && !discount) {
        const jdDiscount = extractJdDiscount($, html);
        if (jdDiscount) {
          discount = jdDiscount;
          console.log(`  ✓ JD Sports: kod ${discount.couponCode}, wartość: ${discount.value}${discount.isPercent ? '%' : ' zł'}${discount.minOrderAmount ? ` (min. ${discount.minOrderAmount} zł)` : ''}`);
        }
      }

      // Próba ekstrakcji sprzedawcy (np. dla Zalando)
      let sellerName = null;
      const ldScripts = $('script[type="application/ld+json"]');
      for (let i = 0; i < ldScripts.length; i++) {
        try {
          const json = JSON.parse($(ldScripts[i]).html());
          sellerName = findSellerInJsonLd(json) || sellerName;
        } catch { }
      }

      console.log(`  ✓ Cena: ${price} (tekst: "${rawText}")`);
      if (sellerName) console.log(`  ✓ Sprzedawca: ${sellerName}`);
      if (discount) {
        const info = discount.couponCode ? `kod: ${discount.couponCode}, wartość: ${discount.value}` : discount.value;
        console.log(`  ✓ Rabat: ${info}`);
      }
      return { price, discount, sellerName, ogImage, allBlocked: false, lastError: '' };
    } catch (err) {
      lastError = err.message;
      console.error(`  ✗ [Próba ${attempt}/${maxRetries}] ${err.message}`);

      if (attempt < maxRetries) {
        const delay = options.retryDelayMs ?? (1000 + Math.random() * 2000);
        if (delay > 0) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
  }

  return { price: null, discount: null, ogImage: null, allBlocked, lastError };
}

/**
 * Cena z danych strukturalnych strony (bez heurystyk, bez logowania): JSON-LD (schema.org Product/Offer),
 * meta product:price:amount / og:price:amount, itemprop="price".
 * @returns {{raw: string, source: string}|null}
 */
export function extractStructuredPrice($) {
  const ldScripts = $('script[type="application/ld+json"]');
  for (let i = 0; i < ldScripts.length; i++) {
    try {
      const json = JSON.parse($(ldScripts[i]).html());
      const offer = findOfferInJsonLd(json);
      if (offer && parsePrice(String(offer.price)) !== null) {
        return { raw: String(offer.price), source: 'JSON-LD', currency: normalizeCurrency(offer.currency) };
      }
    } catch { /* ignoruj błędy parsowania JSON */ }
  }

  const metaPrice = $('meta[property="product:price:amount"]').attr('content') ||
                    $('meta[property="og:price:amount"]').attr('content') ||
                    $('meta[name="product:price:amount"]').attr('content');
  if (metaPrice && parsePrice(metaPrice) !== null) {
    const metaCurrency = $('meta[property="product:price:currency"]').attr('content') ||
                         $('meta[property="og:price:currency"]').attr('content') ||
                         $('meta[name="product:price:currency"]').attr('content');
    return { raw: metaPrice, source: 'meta', currency: normalizeCurrency(metaCurrency) };
  }

  const $item = $('[itemprop="price"]').first();
  if ($item.length) {
    const raw = ($item.attr('content') || $item.text() || '').trim();
    if (raw && parsePrice(raw) !== null) {
      const itemCurrency = $('[itemprop="priceCurrency"]').first().attr('content') || $('[itemprop="priceCurrency"]').first().text();
      return { raw, source: 'itemprop', currency: normalizeCurrency(itemCurrency) };
    }
  }
  return null;
}

function normalizeCurrency(value) {
  const code = String(value ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/**
 * Oczekiwana waluta cen (domyślnie PLN). Zmienna PRICE_CURRENCY=EUR zmienia ją, a "any" (lub puste) wyłącza kontrolę.
 * Chroni przed zapisaniem ceny w obcej walucie (np. USD z lokalizacji IP serwera CI) jako złotówek.
 */
export function expectedCurrency(env = process.env) {
  const raw = String(env.PRICE_CURRENCY ?? 'PLN').trim().toUpperCase();
  return raw === '' || raw === 'ANY' ? null : raw;
}

/**
 * Waluta strony inna niż oczekiwana (domyślnie PLN): dla ceny z danych strukturalnych to błąd (nie zapisujemy
 * dolarów jako złotówek), dla ceny z selektora tylko ostrzeżenie.
 */
export function checkCurrency(structured, priceIsFromStructured, env = process.env) {
  const expected = expectedCurrency(env);
  if (!structured || !structured.currency || !expected || structured.currency === expected) return;
  const msg = `Strona podaje cenę w ${structured.currency}, oczekiwano ${expected} (sklep wybiera walutę wg lokalizacji IP; uruchom bota lokalnie albo dodaj ciasteczko kraju w src/domains.js)`;
  if (priceIsFromStructured) throw new Error(msg);
  console.warn(`  ⚠ ${msg}`);
}

/** Próg rozjazdu ceny z selektora i z danych strukturalnych, powyżej którego logujemy ostrzeżenie. */
const PRICE_DIVERGENCE_THRESHOLD = 0.05;

/**
 * Loguje ostrzeżenie, gdy cena z selektora różni się od ceny w danych strukturalnych o więcej niż 5%.
 * Nie zmienia wyniku (strukturalna cena bywa ceną innego wariantu albo ceną po rabacie sklepu); służy
 * tylko do wychwycenia przestarzałego selektora. Zwraca opis rozjazdu albo null.
 */
export function warnIfPriceDiverges($, price) {
  const structured = extractStructuredPrice($);
  if (!structured) return null;
  const other = parsePrice(structured.raw);
  if (other === null || !(price > 0)) return null;
  const diff = Math.abs(price - other) / Math.max(price, other);
  if (diff <= PRICE_DIVERGENCE_THRESHOLD) return null;
  const msg = `Rozjazd cen: selektor ${price} vs ${structured.source} ${other} (różnica ${(diff * 100).toFixed(0)}%) — sprawdź selektor`;
  console.warn(`  ⚠ ${msg}`);
  return msg;
}

/**
 * Heurystyczna ekstrakcja ceny z wyrenderowanego HTML domen SPA.
 * Próbuje kolejno: JSON-LD, meta tagi, przeszukiwanie DOM.
 * Zwraca surowy tekst ceny lub '' jeśli nie znaleziono.
 */
function extractPriceFallback($, domain) {
  // 1-2. Dane strukturalne: JSON-LD, meta tagi, itemprop
  const structured = extractStructuredPrice($);
  if (structured) {
    console.log(`    ✓ Fallback: cena z ${structured.source} = "${structured.raw}"`);
    return structured.raw;
  }

  // 3. Dedykowane selektory pomocnicze dla trudnych domen
  if (domain.includes('next.') || domain === 'next.pl' || domain === 'nextdirect.com') {
    const nextPrice = $('[data-testid="product-now-price"] > span:not([data-testid="product-now-price-now-text"])').first().text().trim() ||
                      $('[data-testid="product-now-price"]').first().text().trim() ||
                      $('[data-testid="item-price"]').first().text().trim() ||
                      $('.product-now-price').first().text().trim();
    if (nextPrice) {
      console.log(`    ✓ Fallback: cena Next z selektora pomocniczego = "${nextPrice}"`);
      return nextPrice;
    }
  }

  // 4. Heurystyka DOM: szukamy krótkich tekstów z ceną (zł, PLN, €, lub sam format liczbowy)
  const pricePattern = /\d+[.,]\d{2}\s*(zł|PLN|€|EUR)?/;
  const candidates = [];
  $('*').each((_, el) => {
    const $node = $(el);
    // Pomijamy skrypty, style i elementy z wieloma dziećmi (kontenery)
    const tag = (el.tagName || el.name || '').toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript') return;
    
    const text = $node.clone().children().remove().end().text().trim();
    if (text && text.length < 30 && pricePattern.test(text)) {
      candidates.push(text);
    }
  });

  if (candidates.length > 0) {
    // Preferuj kandydatów z "zł" lub "PLN"
    const withCurrency = candidates.find(c => c.includes('zł') || c.includes('PLN'));
    const picked = withCurrency || candidates[0];
    console.log(`    ✓ Fallback: cena z heurystyki DOM = "${picked}" (z ${candidates.length} kandydatów)`);
    return picked;
  }

  console.log(`    ✗ Fallback: nie znaleziono ceny żadną metodą`);
  return '';
}

/**
 * Rekurencyjnie przeszukuje obiekt JSON-LD w poszukiwaniu ceny produktu.
 */
function findOfferInJsonLd(obj) {
  if (!obj || typeof obj !== 'object') return null;

  // Obsługa tablicy (np. @graph)
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const offer = findOfferInJsonLd(item);
      if (offer) return offer;
    }
    return null;
  }

  // Sprawdź czy to obiekt Product/Offer z ceną
  if (obj['@type'] === 'Product' || obj['@type'] === 'Offer' ||
      obj['@type'] === 'AggregateOffer' ||
      (Array.isArray(obj['@type']) && (obj['@type'].includes('Product') || obj['@type'].includes('Offer')))) {
    // Bezpośrednia cena
    if (obj.price) return { price: obj.price, currency: obj.priceCurrency ?? null };
    // offers.price
    if (obj.offers) {
      const offer = findOfferInJsonLd(obj.offers);
      if (offer) return { price: offer.price, currency: offer.currency ?? obj.priceCurrency ?? null };
    }
    // lowPrice / highPrice
    if (obj.lowPrice) return { price: obj.lowPrice, currency: obj.priceCurrency ?? null };
  }

  // Przeszukaj zagnieżdżone obiekty
  for (const key of Object.keys(obj)) {
    if (key.startsWith('@')) continue;
    const val = obj[key];
    if (typeof val === 'object') {
      const offer = findOfferInJsonLd(val);
      if (offer) return offer;
    }
  }
  return null;
}

/** Sama cena z JSON-LD (zachowane dla starszych wywołań). */
function findPriceInJsonLd(obj) {
  return findOfferInJsonLd(obj)?.price ?? null;
}

/**
 * Rekurencyjnie przeszukuje obiekt JSON-LD w poszukiwaniu sprzedawcy (seller).
 */
function findSellerInJsonLd(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const seller = findSellerInJsonLd(item);
      if (seller) return seller;
    }
    return null;
  }
  if (obj.seller && obj.seller.name) return obj.seller.name;
  if (obj.offers && obj.offers.seller && obj.offers.seller.name) return obj.offers.seller.name;
  for (const key of Object.keys(obj)) {
    if (key.startsWith('@')) continue;
    const val = obj[key];
    if (typeof val === 'object') {
      const seller = findSellerInJsonLd(val);
      if (seller) return seller;
    }
  }
  return null;
}

export function parsePrice(text) {
  let cleaned = text.replace(/[^\d.,]/g, '');
  cleaned = cleaned.replace(/^[.,]+|[.,]+$/g, '');
  if (!cleaned) return null;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma > lastDot) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > lastComma) {
    cleaned = cleaned.replace(/,/g, '');
  } else if (lastComma !== -1 && lastDot === -1) {
    const afterComma = cleaned.split(',')[1];
    if (afterComma && afterComma.length <= 2) {
      cleaned = cleaned.replace(',', '.');
    } else {
      cleaned = cleaned.replace(',', '');
    }
  }

  const price = parseFloat(cleaned);
  return isNaN(price) || price <= 0 ? null : price;
}

/**
 * Parsuje datę lub godzinę wygaśnięcia promocji i zwraca UNIX timestamp w sekundach (dla Discord dynamic timestamp <t:UNIX:R>).
 * Obsługuje formaty: "do 15.09", "do 20.09.2026", "do 15 września", "do 23:59" itp.
 */
export function parsePromoExpiry(text) {
  if (!text) return null;

  const POLISH_MONTHS = {
    stycznia: 0, styczeń: 0,
    lutego: 1, luty: 1,
    marca: 2, marzec: 2,
    kwietnia: 3, kwiecień: 3,
    maja: 4, maj: 4,
    czerwca: 5, czerwiec: 5,
    lipca: 6, lipiec: 6,
    sierpnia: 7, sierpień: 7,
    września: 8, wrzesień: 8,
    października: 9, październik: 9,
    listopada: 10, listopad: 10,
    grudnia: 11, grudzień: 11,
  };

  const now = new Date();
  const currentYear = now.getFullYear();

  // 1. Format numeryczny: "do 15.09", "do 15.09.2026", "do 15.09 godz. 23:59"
  const numericMatch = text.match(/(?:do|ważn[ya]|ważne\s+do|obowiązuje\s+do)\s+(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?(?:\s+(?:godz\.?|o\s+godz\.?|o)?\s*(\d{1,2}):(\d{2}))?/i);
  if (numericMatch) {
    const day = parseInt(numericMatch[1], 10);
    const month = parseInt(numericMatch[2], 10) - 1;
    let year = numericMatch[3] ? parseInt(numericMatch[3], 10) : currentYear;
    if (year < 100) year += 2000;

    const hour = numericMatch[4] ? parseInt(numericMatch[4], 10) : 23;
    const minute = numericMatch[5] ? parseInt(numericMatch[5], 10) : 59;

    const date = new Date(year, month, day, hour, minute, 59);
    if (!isNaN(date.getTime())) {
      if (!numericMatch[3] && date.getTime() < now.getTime() - 30 * 24 * 3600 * 1000) {
        date.setFullYear(currentYear + 1);
      }
      return Math.floor(date.getTime() / 1000);
    }
  }

  // 2. Format słowny: "do 15 września", "do 15 września 2026", "do 15 września godz. 23:59"
  const monthsRegexStr = Object.keys(POLISH_MONTHS).join('|');
  const wordMatch = text.match(new RegExp(`(?:do|ważn[ya]|ważne\\s+do|obowiązuje\\s+do)\\s+(\\d{1,2})\\s+(${monthsRegexStr})(?:\\s+(\\d{4}))?(?:\\s+(?:godz\\.?|o\\s+godz\\.?|o)?\\s*(\\d{1,2}):(\\d{2}))?`, 'i'));
  if (wordMatch) {
    const day = parseInt(wordMatch[1], 10);
    const monthKey = wordMatch[2].toLowerCase();
    const month = POLISH_MONTHS[monthKey];
    const year = wordMatch[3] ? parseInt(wordMatch[3], 10) : currentYear;
    const hour = wordMatch[4] ? parseInt(wordMatch[4], 10) : 23;
    const minute = wordMatch[5] ? parseInt(wordMatch[5], 10) : 59;

    const date = new Date(year, month, day, hour, minute, 59);
    if (!isNaN(date.getTime())) {
      if (!wordMatch[3] && date.getTime() < now.getTime() - 30 * 24 * 3600 * 1000) {
        date.setFullYear(currentYear + 1);
      }
      return Math.floor(date.getTime() / 1000);
    }
  }

  // 3. Samo "do godz. 23:59" lub "do 23:59"
  const timeOnlyMatch = text.match(/(?:do\s+(?:godz\.?|godziny)?\s*)(\d{1,2}):(\d{2})/i);
  if (timeOnlyMatch) {
    const hour = parseInt(timeOnlyMatch[1], 10);
    const minute = parseInt(timeOnlyMatch[2], 10);
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 59);
    if (!isNaN(date.getTime())) {
      return Math.floor(date.getTime() / 1000);
    }
  }

  return null;
}

export function isWojasDomain(domain) {
  return domain === 'wojas.pl' || domain === 'wojas.com';
}

/**
 * Tekst baneru Wojas, np. "Przy zakupach za min. 399zł ten produkt kupisz z rabatem 20% KOD: WISH20"
 * albo (starszy format) "ten produkt kupisz za 207,20 zł z kodem WISH20".
 * Kolejność: cena finalna ("kupisz za X zł") > procent ("rabatem 20%") > kwota ("rabatem 50 zł").
 * "min. 399zł" to próg zamówienia, a nie rabat ani cena produktu.
 */
export function parseWojasPromoText(text, expiresAt = null) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return null;

  const codeMatch = t.match(/kod(?:em)?:?\s+([A-Za-z0-9_-]{3,})/i);
  const couponCode = codeMatch ? codeMatch[1].toUpperCase() : null;
  const minMatch = t.match(/min\.?\s*([\d\s.,]*\d)\s*zł/i);
  const minOrderAmount = minMatch ? parsePrice(minMatch[1]) : null;
  const base = { couponCode, minOrderAmount, expiresAt, rawCode: couponCode ? `Kod: ${couponCode}` : null };

  const finalMatch = t.match(/kupisz\s+za\s*([\d\s.,]*\d)\s*zł/i);
  if (finalMatch) return { ...base, isFinalPrice: true, value: parsePrice(finalMatch[1]) };

  const pctMatch = t.match(/rabat(?:em|u)?\s*(?:w\s+wysoko[sś]ci\s*)?-?\s*(\d+(?:[.,]\d+)?)\s*%/i) || t.match(/-?\s*(\d+(?:[.,]\d+)?)\s*%/);
  if (pctMatch) return { ...base, isPercent: true, value: parsePrice(pctMatch[1]) };

  const amountMatch = t.match(/rabat(?:em|u)?\s*(?:w\s+wysoko[sś]ci\s*)?-?\s*(\d[\d\s.,]*)\s*zł/i);
  if (amountMatch) return { ...base, isPercent: false, value: parsePrice(amountMatch[1]) };

  // Starszy format bez słowa "kupisz": "za 207,20 zł z kodem X" (nie myl z progiem "za min. 399zł")
  if (!/min\.?\s*\d/i.test(t)) {
    const legacy = t.match(/\bza\s*([\d\s.,]*\d)\s*zł/i);
    if (legacy) return { ...base, isFinalPrice: true, value: parsePrice(legacy[1]) };
  }
  return null;
}

/** "2026-12-30 23:59:00" (czas polski) → sekundy epoch; null dla niepoprawnej daty. */
export function warsawDateTimeToEpoch(text) {
  const m = String(text ?? '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, sec);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Warsaw', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(asUtc));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const shown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const epoch = Math.floor((asUtc - (shown - asUtc)) / 1000);
  return Number.isFinite(epoch) ? epoch : null;
}

/**
 * Promocja Wojas z karty produktu: tekst z `.box-list-product-code` (bez przycisku "Skopiuj kod")
 * i data końca z licznika `.promo-countdown[data-end]` (np. "2026-12-30 23:59:00").
 */
export function extractWojasPromo($) {
  const box = $('.box-list-product-code').first();
  if (!box.length) return null;
  const clone = box.clone();
  clone.find('button, script, style, input, svg').remove();
  const text = clone.text().replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const end = $('.promo-countdown[data-end]').first().attr('data-end');
  const expiresAt = warsawDateTimeToEpoch(end) ?? parsePromoExpiry(text);
  return parseWojasPromoText(text, expiresAt);
}

/**
 * Parsuje tekst rabatu w zależności od domeny.
 * Zwraca { value, isPercent, isFinalPrice, couponCode, expiresAt, rawCode }
 */
export function parseDiscountDomain(text, domain) {
  if (!text) return null;

  const expiresAt = parsePromoExpiry(text);
  
  if (isWojasDomain(domain)) {
    const promo = parseWojasPromoText(text, expiresAt);
    if (promo) return promo;
  }

  if (domain === 'modivo.pl') {
    let discountVal = null;
    let couponCode = null;
    const pctMatch = text.match(/([\d\s.,]+)\s*%/);
    if (pctMatch) discountVal = parsePrice(pctMatch[1]);
    const codeMatch = text.match(/(?:kod(?:em)?|code):\s*([a-zA-Z0-9_-]+)/i) ||
                      text.match(/(?:z\s+)?kodem\s+([a-zA-Z0-9_-]+)/i);
    if (codeMatch) couponCode = codeMatch[1].toUpperCase();
    if (discountVal !== null) {
      return {
        isPercent: true,
        value: discountVal,
        couponCode,
        expiresAt,
        rawCode: couponCode ? `Kod: ${couponCode}` : null,
      };
    }
  }

  // Answear / Medicine: "extra -10% z kodem: AT*", "-20% z kodem: SALE20!"
  if (domain === 'answear.com' || domain === 'wearmedicine.com') {
    let discountVal = null;
    let couponCode = null;
    // Answear: goła plakietka "-21%" to przecena, która jest już w cenie — rabatem dodatkowym jest tylko "extra -5% ..." lub "-20% z kodem ..."
    if (domain === 'answear.com' && !/extra|kod/i.test(text)) return null;
    // Przy kilku procentach w jednym tekście ("-21%extra -5% w koszyku*") bierzemy ten po słowie "extra"
    const pctMatch = text.match(/extra\s*-?\s*([\d\s.,]+)\s*%/i) || text.match(/-?\s*([\d\s.,]+)\s*%/);
    if (pctMatch) discountVal = parsePrice(pctMatch[1]);
    // Kod answear może zawierać znaki specjalne (*, !, itp.)
    const codeMatch = text.match(/(?:kod(?:em)?|code):\s*(\S+)/i) ||
                      text.match(/(?:z\s+)?kodem\s+(\S+)/i);
    if (codeMatch) couponCode = codeMatch[1].replace(/[.,;:]+$/, '');
    if (discountVal !== null) {
      return {
        isPercent: true,
        value: discountVal,
        couponCode,
        expiresAt,
        rawCode: couponCode ? `Kod: ${couponCode}` : null,
      };
    }
  }
  
  // DEFAULT 
  const isPercent = text.includes('%');
  const match = text.match(/\d+(?:[.,\s]\d+)*/);
  if (!match) return null;

  const value = parsePrice(match[0]);
  if (value === null) return null;

  let couponCode = null;
  const genericCodeMatch = text.match(/(?:kod(?:em)?|code|rabat):\s*([a-zA-Z0-9_-]+)/i) ||
                           text.match(/(?:z\s+)?kodem\s+([a-zA-Z0-9_-]+)/i);
  if (genericCodeMatch) {
    couponCode = genericCodeMatch[1].toUpperCase();
  }

  return {
    value,
    isPercent,
    couponCode,
    expiresAt,
    rawCode: couponCode ? `Kod: ${couponCode}` : null,
  };
}

/**
 * Wyciąga kupon rabatowy Zalando z zagnieżdżonego JSON-a w <script> tagach.
 *
 * Zalando osadza dane w JS (runtime['hydratePartial']({cache: {...}})).
 * Wewnątrz cache znajdują się obiekty incentive z couponCode i messageTemplate.
 * Strategia: szukamy "couponCode" w surowym tekście i wyodrębniamy otaczający
 * obiekt JSON przez brace-matching (cofanie do { i liczenie zagnieżdżeń).
 *
 * @param {cheerio.CheerioAPI} $ - Załadowany dokument HTML (cheerio)
 * @returns {object|null} Obiekt rabatu kompatybilny z parseDiscountDomain lub null
 */
function extractZalandoIncentive($) {
  const scripts = $('script');
  for (let i = 0; i < scripts.length; i++) {
    const raw = $(scripts[i]).html();
    if (!raw || !raw.includes('"couponCode"')) continue;

    const couponIdx = raw.indexOf('"couponCode"');

    // Cofnij się do otwarcia { obiektu incentive
    let start = couponIdx;
    let braces = 0;
    for (let j = couponIdx; j >= 0; j--) {
      if (raw[j] === '}') braces++;
      if (raw[j] === '{') {
        braces--;
        if (braces < 0) { start = j; break; }
      }
    }
    // Idź do przodu do zamknięcia }
    let end = couponIdx;
    braces = 0;
    for (let j = start; j < raw.length; j++) {
      if (raw[j] === '{') braces++;
      if (raw[j] === '}') {
        braces--;
        if (braces === 0) { end = j + 1; break; }
      }
    }

    try {
      const incObj = JSON.parse(raw.substring(start, end));
      if (incObj.couponCode) {
        return parseZalandoIncentive(incObj);
      }
    } catch { /* fragment nie jest poprawnym JSON-em */ }
  }
  return null;
}

export function isAnswearDomain(domain) {
  return domain === 'answear.com' || domain.endsWith('.answear.com');
}

/**
 * Answear: dodatkowy rabat koszykowy produktu, np. plakietka "extra -5% w koszyku*" oraz przypis
 * "*extra -5% w koszyku przy zakupach za min. 399 zł." (próg zamówienia).
 *
 * Plakietki szukamy wyłącznie w karcie aktywnego produktu (`[data-test="activeProductCard"]`), bo niżej na
 * stronie są kafelki podobnych produktów z własnymi plakietkami ("extra -10% w koszyku*"). Plakietka "-21%"
 * to przecena już zawarta w cenie i jest pomijana. Rabaty widoczne tylko po zalogowaniu (Answear Club,
 * "W appce masz -10%") nie są częścią HTML-u pobieranego przez bota.
 *
 * @param {cheerio.CheerioAPI} $
 * @returns {object|null} { value, isPercent: true, couponCode: null, minOrderAmount, ... } albo null
 */
export function extractAnswearExtra($) {
  const root = $('[data-test="activeProductCard"]').first();
  if (!root.length) return null;

  let value = null;
  root.find('[data-test="productLabel"]').each((_, el) => {
    if (value !== null) return;
    const m = $(el).text().replace(/\s+/g, ' ').match(/extra\s*-?\s*(\d+(?:[.,]\d+)?)\s*%/i);
    if (m) value = parseFloat(m[1].replace(',', '.'));
  });
  if (!(value > 0)) return null;

  // Próg zamówienia z przypisu (poza kartą produktu): "extra -5% w koszyku przy zakupach za min. 399 zł"
  const clone = $('body').clone();
  clone.find('script, style, noscript').remove();
  const text = clone.text().replace(/\s+/g, ' ');
  const re = /extra\s*-?\s*(\d+(?:[.,]\d+)?)\s*%/gi;
  let minOrderAmount = null;
  let m;
  while ((m = re.exec(text)) !== null && minOrderAmount === null) {
    if (parseFloat(m[1].replace(',', '.')) !== value) continue;
    const minMatch = text.slice(m.index, m.index + 160).match(/min\.?\s*(\d[\d\s]*(?:[.,]\d+)?)\s*zł/i);
    if (minMatch) minOrderAmount = parsePrice(minMatch[1]);
  }

  return { value, isPercent: true, couponCode: null, minOrderAmount, expiresAt: null, rawCode: null };
}

/** Answear Club: stały rabat procentowy liczony od ceny regularnej (wyłączany zmienną ANSWEAR_CLUB=0). */
export const ANSWEAR_CLUB = { percent: 10, label: 'Answear Club' };

/** Cena regularna z karty produktu: "Cena regularna: 439,99 zł -60%". Brak = produkt bez przeceny. */
export function extractAnswearRegularPrice($) {
  const pick = (text) => {
    const m = text.replace(/\s+/g, ' ').match(/Cena\s+regularna:?\s*(\d[\d\s]*(?:[.,]\d+)?)\s*zł/i);
    return m ? parsePrice(m[1]) : null;
  };
  const root = $('[data-test="activeProductCard"]').first();
  const fromCard = root.length ? pick(root.text()) : null;
  if (fromCard !== null) return fromCard;
  const body = $('body').clone();
  body.find('script, style, noscript').remove();
  return pick(body.text()); // pierwsze wystąpienie na stronie należy do głównego produktu
}

/**
 * Rabat Answear Club: stałe 10% od ceny regularnej. Jeśli cena aktualna jest już niższa lub równa
 * cenie po tym rabacie (przecena >= 10% od ceny regularnej), klub niczego nie dodaje.
 * Brak ceny regularnej oznacza produkt bez przeceny (cena regularna = cena aktualna).
 *
 * @returns {object|null} rabat typu "cena finalna" (isFinalPrice) albo null
 */
export function answearClubDiscount(price, regularPrice = null, env = process.env) {
  if (String(env.ANSWEAR_CLUB ?? '1').trim() === '0') return null;
  if (!(price > 0)) return null;
  const regular = regularPrice && regularPrice > 0 ? regularPrice : price;
  const clubPrice = Math.round(regular * (1 - ANSWEAR_CLUB.percent / 100) * 100) / 100;
  if (!(clubPrice < price)) return null;
  return {
    isFinalPrice: true,
    value: clubPrice,
    couponCode: null,
    minOrderAmount: null,
    expiresAt: null,
    rawCode: null,
    discountStr: `${ANSWEAR_CLUB.label} (-${ANSWEAR_CLUB.percent}% od ceny regularnej ${regular.toFixed(2)} zł)`,
    messageTemplate: `${ANSWEAR_CLUB.label}: stałe ${ANSWEAR_CLUB.percent}% od ceny regularnej (${regular.toFixed(2)} zł); nie łączy się z przeceną większą niż ${ANSWEAR_CLUB.percent}%`,
  };
}

/** Wybiera korzystniejszy z rabatów Answear (extra % w koszyku albo klub). Remis wygrywa klub (bez progu zamówienia). */
export function pickBestAnswearDiscount(price, extra, club) {
  if (!extra) return club ?? null;
  if (!club) return extra;
  const extraPrice = price * (1 - extra.value / 100);
  return club.value <= extraPrice ? club : extra;
}

export function isJdSportsDomain(domain) {
  return domain === 'jdsports.pl' || domain.endsWith('.jdsports.pl');
}

/**
 * JD Sports: kod rabatowy z banera nad ceną (np. "-15% od 300 zł|kod: SANTA15").
 * Treść banera nie jest renderowana po stronie serwera — leży w osadzonym JSON-ie jako HTML zakodowany
 * URL-em (%3Cdiv%3E-15%25%20od%20300%20z%C5%82%7Ckod%3A%20SANTA15%3C%2Fdiv%3E). Po wykonaniu JS
 * (przeglądarka headless) ten sam tekst jest zwykłym elementem DOM, więc sprawdzamy oba miejsca.
 *
 * @param {cheerio.CheerioAPI} $
 * @param {string} html
 * @returns {object|null} obiekt rabatu zgodny z parseZalandoIncentive (value, isPercent, couponCode, minOrderAmount...)
 */
export function extractJdDiscount($, html) {
  const candidates = [];

  // 1) Zakodowany URL-em HTML w JSON-ie: bierzemy tekst między najbliższymi tagami wokół "kod%3A"
  const encoded = /kod%3A/gi;
  let m;
  while ((m = encoded.exec(html)) !== null) {
    const start = html.lastIndexOf('%3E', m.index);
    const endTag = html.indexOf('%3C', m.index);
    if (start < 0 || endTag < 0 || endTag - start > 600) continue;
    try {
      candidates.push(decodeURIComponent(html.slice(start + 3, endTag)));
    } catch {
      /* uszkodzone kodowanie — pomijamy */
    }
  }

  // 2) Zwykły tekst w DOM (po renderowaniu JS)
  $('body *').each((_, el) => {
    if (['script', 'style', 'noscript'].includes(el.tagName)) return;
    const node = $(el);
    if (node.children().length > 0) return;
    const text = node.text().replace(/\s+/g, ' ').trim();
    if (text.length < 120 && /kod(?:em)?:\s*[A-Z0-9_-]{3,}/i.test(text)) candidates.push(text);
  });

  for (const raw of candidates) {
    const text = raw.replace(/\s+/g, ' ').trim();
    const codeMatch = text.match(/kod(?:em)?:?\s*([A-Za-z0-9_-]{3,})/i);
    if (!codeMatch) continue;
    const message = text.split('|')[0].trim();
    if (!/\d/.test(message)) continue;
    const parsed = parseZalandoIncentive({ messageTemplate: message, couponCode: codeMatch[1].toUpperCase() });
    if (parsed.value > 0) return parsed;
  }
  return null;
}

/**
 * Parsuje pojedynczy obiekt incentive Zalando i zwraca obiekt rabatu
 * kompatybilny z istniejącym formatem systemu.
 *
 * Obsługuje messageTemplate w formatach:
 *   - "zniżka 50 zł" → kwota
 *   - "zniżka 20%" → procent
 *   - "Dotyczy zamówień powyżej 300,00 zł" → minOrderAmount
 *
 * @param {object} incentive - Obiekt incentive z API Zalando
 * @returns {object} Obiekt rabatu: { value, isPercent, couponCode, minOrderAmount, expiresAt, rawCode }
 */
function parseZalandoIncentive(incentive) {
  const msg = incentive.messageTemplate || '';
  let value = null;
  let isPercent = false;
  let minOrderAmount = null;

  // 1. Wyciągnij minimalną kwotę zamówienia (np. "powyżej 300,00 zł", "od 200 zł", "min. 300 zł")
  const minMatch = msg.match(/(?:powyżej|od|min(?:imalna)?(?:\s+wartość|\s+zamówienie|\s+kwota)?\.?)\s*(\d+(?:[.,]\d+)?)\s*zł/i);
  if (minMatch) {
    minOrderAmount = parseFloat(minMatch[1].replace(',', '.'));
  }

  // Usuwamy fragment z warunkiem minimalnym, aby nie mylić kwoty progu zamówienia z kwotą rabatu
  const msgWithoutMin = minMatch ? msg.replace(minMatch[0], '') : msg;

  // 2. Sprawdzamy czy to rabat procentowy (np. "zniżka 20%", "-15%", "15%")
  const percentMatch = msgWithoutMin.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (percentMatch) {
    value = parseFloat(percentMatch[1].replace(',', '.'));
    isPercent = true;
  } else {
    // 3. Twarda kwota rabatu (np. "zniżka 50 zł", "rabat 30 zł", "50 zł zniżki", "50 zł")
    const amountMatch = msgWithoutMin.match(/(?:zniżk[ai]|rabat[u]?|taniej o)\s*(\d+(?:[.,]\d+)?)\s*zł/i) ||
                        msgWithoutMin.match(/(\d+(?:[.,]\d+)?)\s*zł/i);
    if (amountMatch) {
      value = parseFloat(amountMatch[1].replace(',', '.'));
      isPercent = false;
    }
  }

  // Parsuj datę wygaśnięcia z messageTemplate (jeśli zawiera "do ...")
  const expiresAt = parsePromoExpiry(msg);

  return {
    value: value || 0,
    isPercent,
    couponCode: incentive.couponCode,
    minOrderAmount,
    expiresAt,
    rawCode: `Kod: ${incentive.couponCode}`,
    messageTemplate: msg, // zachowaj oryginalny opis do wyświetlenia
  };
}

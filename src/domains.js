// =============================================================================
// domains.js — domyślne selektory CSS per sklep (dawniej zakładka „Domeny” w arkuszu).
//
// Klucz to domena bez „www.” (subdomeny są dopasowywane automatycznie, np. m.modivo.pl → modivo.pl).
//   price    — selektor ceny; opcjonalny, gdy strona ma cenę w JSON-LD / meta (wtedy bot znajdzie ją sam).
//   discount — selektor rabatu (opcjonalny); Zalando, JD Sports, Answear i Wojas czytają rabaty w kodzie.
//   cookie   — ciasteczko wysyłane do sklepu (opcjonalne), np. wymuszenie kraju i waluty (patrz annsummers.com).
//
// Kolejność szukania ceny:
//   1. selektor z kolumny C arkusza „Produkty” (nadpisanie dla jednego produktu),
//   2. selektor z tej mapy,
//   3. gdy selektora brak albo nic nie znalazł: JSON-LD / meta / itemprop z tej samej pobranej strony.
// Sklep spoza mapy nie wymaga więc żadnej konfiguracji, jeśli ma poprawne dane strukturalne.
// =============================================================================

export const DOMAIN_RULES = {
  'footshop.pl': { price: '[itemprop="price"]' },
  'desigual.com': { price: 'span.sales' },
  'gildia.pl': { price: '.price' },
  'zalando.pl': { price: '[data-testid="pdp-price-container"] span' },
  'perfectblue.pl': { price: 'p.price-on-sale > *:not(del)' },
  'modivo.pl': { price: '.price > .price-container > .price-wrapper', discount: '.promotion-badge' },
  'wojas.pl': { price: '#priceSelected' }, // rabat i data końca czytane w kodzie (extractWojasPromo)
  'answear.com': {
    price: '[class*="Price__wrapper__"] [class*="priceSale"] span, [class*="Price__wrapper__"] [class*="priceRegular"]',
  },
  'zibru.com': { price: '.price-item' },
  'zara.com': { price: '.price-current__amount' },
  'next.pl': { price: '[data-testid="product-now-price"] > span:not([data-testid="product-now-price-now-text"])' },
  'housebrand.com': { price: 'meta[property="product:price:amount"]' },
  'guess.eu': { price: '.price .sales .value' },
  'guess.com': { price: '.price .sales .value' },
  'jdsports.pl': { price: 'span.price' },
  // Ann Summers wybiera kraj i walutę przez Global-e wg lokalizacji IP (z serwera w USA pokazuje USD). Ciasteczko
  // GlobalE_Data wymusza Polskę i PLN, więc cena jest ta sama niezależnie od tego, skąd działa bot. Cena idzie z JSON-LD,
  // a rozmiary i rabat nie są tu obsługiwane. apiVersion pochodzi ze strony (clientsdk 2.1.4).
  'annsummers.com': {
    cookie: 'GlobalE_Data=%7B%22countryISO%22%3A%22PL%22%2C%22cultureCode%22%3A%22pl%22%2C%22currencyCode%22%3A%22PLN%22%2C%22apiVersion%22%3A%222.1.4%22%7D',
  },
};

/** Zamienia adres lub nazwę hosta na samą domenę: małe litery, bez protokołu, „www.”, ścieżki i parametrów. */
export function normalizeDomain(input) {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0];
}

/**
 * Zwraca regułę dla hosta (dokładne dopasowanie, potem domeny nadrzędne: m.modivo.pl → modivo.pl)
 * albo null, gdy sklepu nie ma w mapie.
 */
export function findDomainRule(hostname, rules = DOMAIN_RULES) {
  let host = normalizeDomain(hostname);
  while (host) {
    if (Object.hasOwn(rules, host)) return rules[host];
    const dot = host.indexOf('.');
    if (dot === -1) break;
    host = host.slice(dot + 1);
  }
  return null;
}

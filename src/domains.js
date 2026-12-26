// =============================================================================
// domains.js — domyślne selektory CSS per sklep (dawniej zakładka „Domeny” w arkuszu).
//
// Klucz to domena bez „www.” (subdomeny są dopasowywane automatycznie, np. m.modivo.pl → modivo.pl).
//   price    — selektor ceny; opcjonalny, gdy strona ma cenę w JSON-LD / meta (wtedy bot znajdzie ją sam).
//   discount — selektor rabatu (opcjonalny); Zalando, JD Sports i Answear czytają rabaty w kodzie.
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
  'wojas.pl': { price: '#priceSelected', discount: '.box-list-product-code' },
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

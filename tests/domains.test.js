import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { DOMAIN_RULES, findDomainRule, normalizeDomain } from '../src/domains.js';

console.log('Uruchamianie testów mapy domen (src/domains.js)...');

// 1. normalizacja: adresy, www, ścieżki, parametry, wielkość liter
assert.equal(normalizeDomain('https://www.Footshop.pl/'), 'footshop.pl');
assert.equal(normalizeDomain('modivo.pl/pl'), 'modivo.pl');
assert.equal(normalizeDomain('  http://housebrand.com/path?x=1#a '), 'housebrand.com');
assert.equal(normalizeDomain(undefined), '');

// 2. dopasowanie: dokładne, z www, subdomeny, brak
assert.equal(findDomainRule('www.zalando.pl'), DOMAIN_RULES['zalando.pl']);
assert.equal(findDomainRule('zalando.pl'), DOMAIN_RULES['zalando.pl']);
assert.equal(findDomainRule('m.modivo.pl'), DOMAIN_RULES['modivo.pl'], 'subdomena dziedziczy regułę domeny');
assert.equal(findDomainRule('annsummers.com'), null, 'sklep spoza mapy: brak reguły (zadziała JSON-LD)');
assert.equal(findDomainRule('pl'), null);
assert.equal(findDomainRule(''), null);
assert.equal(findDomainRule('constructor.pl'), null, 'klucze prototypu nie są domenami');

// 3. wszystkie 15 sklepów z dawnej zakładki „Domeny” jest w mapie
const expected = ['footshop.pl', 'desigual.com', 'gildia.pl', 'zalando.pl', 'perfectblue.pl', 'modivo.pl', 'wojas.pl',
  'answear.com', 'zibru.com', 'zara.com', 'next.pl', 'housebrand.com', 'guess.eu', 'guess.com', 'jdsports.pl'];
for (const d of expected) assert.ok(DOMAIN_RULES[d], `brak wpisu dla ${d}`);
assert.equal(Object.keys(DOMAIN_RULES).length, expected.length);

// 4. dane zgodne z arkuszem (rabaty Modivo i Wojas pochodzą z selektora)
assert.equal(DOMAIN_RULES['modivo.pl'].discount, '.promotion-badge');
assert.equal(DOMAIN_RULES['wojas.pl'].discount, '.box-list-product-code');
assert.equal(DOMAIN_RULES['jdsports.pl'].price, 'span.price');

// 5. klucze znormalizowane, a każdy selektor jest poprawnym CSS (cheerio rzuca wyjątek przy błędnym)
const $ = cheerio.load('<div></div>');
for (const [domain, rule] of Object.entries(DOMAIN_RULES)) {
  assert.equal(domain, normalizeDomain(domain), `klucz ${domain} nie jest znormalizowany`);
  assert.ok(rule.price || rule.discount, `${domain}: pusta reguła`);
  for (const sel of [rule.price, rule.discount].filter(Boolean)) {
    assert.doesNotThrow(() => $(sel), `${domain}: niepoprawny selektor ${sel}`);
  }
}

console.log('✅ Testy mapy domen zakończone sukcesem!');

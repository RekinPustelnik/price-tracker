import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { DOMAIN_RULES, findDomainRule, normalizeDomain } from '../src/domains.js';
import { parseCookieHeader, mergeCookieHeaders } from '../src/cookies.js';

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
assert.equal(findDomainRule('nieznany-sklep.pl'), null, 'sklep spoza mapy: brak reguły (zadziała JSON-LD)');
assert.equal(findDomainRule('www.annsummers.com'), DOMAIN_RULES['annsummers.com']);
assert.equal(findDomainRule('pl'), null);
assert.equal(findDomainRule(''), null);
assert.equal(findDomainRule('constructor.pl'), null, 'klucze prototypu nie są domenami');

// 3. wszystkie 15 sklepów z dawnej zakładki (plus Ann Summers z ciasteczkiem kraju) „Domeny” jest w mapie
const expected = ['annsummers.com', 'footshop.pl', 'desigual.com', 'gildia.pl', 'zalando.pl', 'perfectblue.pl', 'modivo.pl', 'wojas.pl',
  'answear.com', 'zibru.com', 'zara.com', 'next.pl', 'housebrand.com', 'guess.eu', 'guess.com', 'jdsports.pl'];
for (const d of expected) assert.ok(DOMAIN_RULES[d], `brak wpisu dla ${d}`);
assert.equal(Object.keys(DOMAIN_RULES).length, expected.length);

// 4. dane zgodne z arkuszem (rabat Modivo z selektora; Wojas czyta rabat w kodzie)
assert.equal(DOMAIN_RULES['modivo.pl'].discount, '.promotion-badge');
assert.equal(DOMAIN_RULES['wojas.pl'].price, '#priceSelected');
assert.equal(DOMAIN_RULES['wojas.pl'].discount, undefined);
assert.equal(DOMAIN_RULES['jdsports.pl'].price, 'span.price');

// 5. klucze znormalizowane, a każdy selektor jest poprawnym CSS (cheerio rzuca wyjątek przy błędnym)
const $ = cheerio.load('<div></div>');
for (const [domain, rule] of Object.entries(DOMAIN_RULES)) {
  assert.equal(domain, normalizeDomain(domain), `klucz ${domain} nie jest znormalizowany`);
  assert.ok(rule.price || rule.discount || rule.cookie, `${domain}: pusta reguła`);
  for (const sel of [rule.price, rule.discount].filter(Boolean)) {
    assert.doesNotThrow(() => $(sel), `${domain}: niepoprawny selektor ${sel}`);
  }
}

// 6. ciasteczko kraju Ann Summers: poprawna nazwa i wartość JSON z Polską i PLN
{
  const [c] = parseCookieHeader(DOMAIN_RULES['annsummers.com'].cookie);
  assert.equal(c.name, 'GlobalE_Data');
  const data = JSON.parse(decodeURIComponent(c.value));
  assert.equal(data.countryISO, 'PL');
  assert.equal(data.currencyCode, 'PLN');
  assert.ok(data.apiVersion, 'apiVersion jest wymagane przez Global-e');
}

// 7. narzędzia Cookie: parsowanie i scalanie (późniejszy nagłówek nadpisuje tę samą nazwę)
assert.deepEqual(parseCookieHeader('a=b; c=d%20e; ;x'), [{ name: 'a', value: 'b' }, { name: 'c', value: 'd%20e' }]);
assert.deepEqual(parseCookieHeader('wartosc=a=b'), [{ name: 'wartosc', value: 'a=b' }]);
assert.equal(mergeCookieHeaders('sess=1; a=old', 'a=new; b=2'), 'sess=1; a=new; b=2');
assert.equal(mergeCookieHeaders('', 'a=1'), 'a=1');
assert.equal(mergeCookieHeaders(undefined, null), '');

console.log('✅ Testy mapy domen zakończone sukcesem!');

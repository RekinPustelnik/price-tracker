import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { findPriceCandidates, selectorFor } from '../src/price-candidates.js';

console.log('Uruchamianie testów podpowiedzi selektora ceny...');

const html = `<html><head>
<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"369.00","priceCurrency":"PLN"}}</script>
<meta property="product:price:amount" content="369.00">
</head><body>
<div class="itemPrices"><span class="was">499,00 zł</span><span class="now" data-e2e="product-price">369,00 zł</span></div>
<ul class="related"><li><span class="css-9876543">120,00 zł</span></li><li><span class="css-9876543">130,00 zł</span></li></ul>
<p>Darmowa dostawa od 200 zł w całej Polsce</p>
<script>var x = "999,00 zł";</script>
</body></html>`;

const $ = cheerio.load(html);
const c = findPriceCandidates($);

assert.deepEqual(c.jsonLd, ['offers.price = 369.00 PLN']);
assert.equal(c.meta.length, 1);
assert.match(c.meta[0], /product:price:amount.*369\.00/);

const bySel = Object.fromEntries(c.elements.map((e) => [e.selector, e]));
assert.equal(bySel['span[data-e2e="product-price"].now']?.text, '369,00 zł');
assert.equal(bySel['span[data-e2e="product-price"].now']?.matches, 1);
assert.equal(bySel['span.was']?.text, '499,00 zł');
assert.ok(!c.elements.some((e) => e.text.includes('Darmowa')), 'zdanie z ceną w środku nie jest kandydatem');
assert.ok(!c.elements.some((e) => e.text.includes('999')), 'tekst ze <script> jest pomijany');
// klasy generowane (css-<cyfry>) są pomijane, element zostaje opisany samym tagiem
assert.ok(c.elements.some((e) => e.selector === 'span' && e.matches > 2));

assert.equal(selectorFor($, $('#nonexistent')[0] ?? $('span.was')[0]), 'span.was');

console.log('✅ Testy podpowiedzi selektora ceny zakończone sukcesem!');

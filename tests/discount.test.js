import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { evaluateDiscount } from '../src/discount.js';
import { parseWojasPromoText, extractWojasPromo, warsawDateTimeToEpoch, parseDiscountDomain, scrapePrice } from '../src/scraper.js';

console.log('Uruchamianie testów rabatów (discount.js, Wojas)...');

const REAL_TEXT = 'Przy zakupach za min. 399zł ten produkt kupisz z rabatem 20% KOD: WISH20';

// 1. Prawdziwy tekst z wojas.pl: 20% (nie 399!), kod WISH20, próg 399 zł
{
  const d = parseWojasPromoText(REAL_TEXT, 123);
  assert.deepEqual(d, { couponCode: 'WISH20', minOrderAmount: 399, expiresAt: 123, rawCode: 'Kod: WISH20', isPercent: true, value: 20 });
  // wrapper używany przez parseDiscountDomain (selektor z arkusza w starszych konfiguracjach)
  const viaDomain = parseDiscountDomain(REAL_TEXT + ' Skopiuj kod', 'wojas.pl');
  assert.equal(viaDomain.value, 20);
  assert.equal(viaDomain.isPercent, true);
  assert.equal(viaDomain.couponCode, 'WISH20');
}

// 2. Próg zamówienia z odstępem i bez, wielkość liter
assert.equal(parseWojasPromoText('Przy zakupach za min. 399 zł ten produkt kupisz z rabatem 15% kod: abc15').minOrderAmount, 399);
assert.equal(parseWojasPromoText('Przy zakupach za min. 399 zł ten produkt kupisz z rabatem 15% kod: abc15').couponCode, 'ABC15');
assert.equal(parseWojasPromoText('Przy zakupach za min. 1 299,50 zł ten produkt kupisz z rabatem 10% KOD: X10Y').minOrderAmount, 1299.5);

// 3. Starsze formaty: cena finalna ("kupisz za X zł") i kod "z kodem"
{
  const a = parseWojasPromoText('Ten produkt kupisz za 207,20 zł z kodem WISH20');
  assert.equal(a.isFinalPrice, true);
  assert.equal(a.value, 207.2);
  assert.equal(a.couponCode, 'WISH20');
  const b = parseWojasPromoText('Kupisz za 181,30 zł kodem FRIDAY30');
  assert.equal(b.isFinalPrice, true);
  assert.equal(b.value, 181.3);
  assert.equal(b.couponCode, 'FRIDAY30');
}
{
  const legacy = parseWojasPromoText('Cena z kodem: za 181,30 zł z kodem FRIDAY30');
  assert.equal(legacy.isFinalPrice, true);
  assert.equal(legacy.value, 181.3);
  assert.equal(legacy.couponCode, 'FRIDAY30');
  // próg "za min. 399zł" nie może być wzięty za cenę produktu
  assert.equal(parseWojasPromoText('Przy zakupach za min. 399zł ten produkt kupisz z kodem ABC'), null);
}

// 4. Rabat kwotowy
{
  const d = parseWojasPromoText('Przy zakupach za min. 300 zł ten produkt kupisz z rabatem 50 zł KOD: SAVE50');
  assert.equal(d.isPercent, false);
  assert.equal(d.value, 50);
  assert.equal(d.minOrderAmount, 300);
  assert.equal(d.isFinalPrice, undefined);
}

// 5. Pusty tekst, tekst bez rabatu
assert.equal(parseWojasPromoText(''), null);
assert.equal(parseWojasPromoText('Darmowa dostawa od 200 zł'), null);

// 6. Data końca z licznika (czas polski, zima i lato)
assert.equal(warsawDateTimeToEpoch('2026-12-30 23:59:00'), Date.UTC(2026, 11, 30, 22, 59, 0) / 1000);
assert.equal(warsawDateTimeToEpoch('2026-07-01 12:00:00'), Date.UTC(2026, 6, 1, 10, 0, 0) / 1000);
assert.equal(warsawDateTimeToEpoch('2026-12-30 23:59'), Date.UTC(2026, 11, 30, 22, 59, 0) / 1000);
assert.equal(warsawDateTimeToEpoch('brak'), null);
assert.equal(warsawDateTimeToEpoch(undefined), null);

// 7. Fragment prawdziwej strony: baner (z przyciskiem "Skopiuj kod") i licznik poza banerem
const WOJAS_HTML = `<html><head><title>Czarne bikery</title></head><body>
  <div class="product-right__price" itemprop="offers"><div><span id="priceSelected" itemprop="price" content="259.00">259.00</span><span itemprop="priceCurrency" content="PLN"> zł</span></div></div>
  <div class="box-list-product-code" style="background:#2f333c;color:#fff;">
    <span style="color:#fff;max-width: 210px;">Przy zakupach za min. 399zł ten produkt kupisz z rabatem 20% KOD: WISH20</span>
    <input class="code" value="WISH20"><button class="copyCode">Skopiuj kod <svg></svg></button>
  </div>
  <div class="promo-countdown" data-end="2026-12-30 23:59:00" data-days="3"><span class="countdown-days">00</span> dni</div>
</body></html>`;
{
  const d = extractWojasPromo(cheerio.load(WOJAS_HTML));
  assert.equal(d.value, 20);
  assert.equal(d.isPercent, true);
  assert.equal(d.couponCode, 'WISH20');
  assert.equal(d.minOrderAmount, 399);
  assert.equal(d.expiresAt, Date.UTC(2026, 11, 30, 22, 59, 0) / 1000);
  assert.equal(extractWojasPromo(cheerio.load('<html><body>nic</body></html>')), null);
  // baner bez licznika: brak daty końca, ale rabat jest
  const noTimer = extractWojasPromo(cheerio.load(WOJAS_HTML.replace(/<div class="promo-countdown".*?<\/div>/s, '')));
  assert.equal(noTimer.value, 20);
  assert.equal(noTimer.expiresAt, null);
}

// 8. scrapePrice end-to-end: cena z #priceSelected, rabat 20% z kodem, selektor rabatu z arkusza ignorowany
{
  const res = await scrapePrice('https://wojas.pl/p/1', '#priceSelected', '.cokolwiek', 'wojas.pl', {
    mode: 'cloud', retryDelayMs: 0,
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', text: async () => WOJAS_HTML }),
  });
  assert.equal(res.price, 259);
  assert.equal(res.discount.value, 20);
  assert.equal(res.discount.isPercent, true);
  assert.equal(res.discount.couponCode, 'WISH20');
  assert.equal(res.discount.expiresAt, Date.UTC(2026, 11, 30, 22, 59, 0) / 1000);
}

// 9. evaluateDiscount: 259 zł z kodem -20% przy progu 399 zł → 207,20 zł (jak dotąd), opis z progiem
{
  const e = evaluateDiscount(259, { isPercent: true, value: 20, couponCode: 'WISH20', minOrderAmount: 399, expiresAt: 1798671540 });
  assert.equal(e.newDiscountedPrice, 207.2);
  assert.equal(e.discountStr, 'Kod: WISH20 (-20% [min. 399 zł])');
  assert.equal(e.promoExpiresAt, 1798671540);
}

// 10. Zabezpieczenie: procent spoza (0, 100) to błąd odczytu, nie rabat (kiedyś -399% dawało cenę 0,00 zł)
{
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    assert.equal(evaluateDiscount(259, { isPercent: true, value: 399, couponCode: 'WISH20' }), null);
    assert.equal(evaluateDiscount(259, { isPercent: true, value: 100 }), null);
    assert.equal(evaluateDiscount(259, { isPercent: true, value: 0 }), null);
    assert.equal(warnings.length, 3);
  } finally {
    console.warn = origWarn;
  }
  assert.equal(evaluateDiscount(100, { isPercent: true, value: 99 }).newDiscountedPrice, 1);
  assert.equal(evaluateDiscount(100, null), null);
  assert.equal(evaluateDiscount(100, { isFinalPrice: true, value: 80, couponCode: 'A' }).discountStr, 'Kod: A (-20.00 zł)');
  assert.equal(evaluateDiscount(100, { value: 30, couponCode: 'K' }).newDiscountedPrice, 70);
}

console.log('✅ Testy rabatów zakończone sukcesem!');

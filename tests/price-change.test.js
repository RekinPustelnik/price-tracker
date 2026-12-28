import assert from 'node:assert/strict';
import { classifyPriceChange } from '../src/price-change.js';
import { sendPriceAlert } from '../src/discord.js';

console.log('Uruchamianie testów logiki alertów cenowych...');

const base = { oldPrice: 100, oldDiscountedPrice: null, newPrice: 100, newDiscountedPrice: null, lowestBase: 100, lowestDiscounted: null };
const c = (over, env = {}) => classifyPriceChange({ ...base, ...over }, env);

// 1. Pierwsze sprawdzenie i brak zmiany: bez alertu
assert.equal(c({ oldPrice: null, oldDiscountedPrice: null }).alert, false);
assert.equal(c({}).alert, false);
assert.equal(c({ newPrice: 120 }).alert, false, 'wzrost ceny');

// 2. Zwykła obniżka ceny bazowej: rodzaj zależy od najniższej ceny w historii
assert.deepEqual([c({ oldPrice: 250, newPrice: 200, lowestBase: 150 }).alert, c({ oldPrice: 250, newPrice: 200, lowestBase: 150 }).kind], [true, 'drop'], 'powyżej najniższej: zwykły spadek');
assert.equal(c({ oldPrice: 250, newPrice: 150, lowestBase: 150 }).kind, 'back', 'równa najniższej w historii');
assert.equal(c({ oldPrice: 250, newPrice: 140, lowestBase: 150 }).kind, 'record', 'niższa niż kiedykolwiek');
assert.equal(c({ oldPrice: 250, newPrice: 200, lowestBase: null }).kind, 'drop', 'brak historii najniższej');

// 3. JD Sports: baner z kodem znika i wraca (cena bazowa bez zmian)
{
  const first = c({ oldPrice: 139.99, newPrice: 139.99, newDiscountedPrice: 118.99, lowestBase: 139.99, lowestDiscounted: null });
  assert.equal(first.alert, true);
  assert.equal(first.kind, 'record', 'pierwszy raz: nowa najniższa cena');
  const again = c({ oldPrice: 139.99, newPrice: 139.99, newDiscountedPrice: 118.99, lowestBase: 139.99, lowestDiscounted: 118.99 });
  assert.equal(again.alert, true);
  assert.equal(again.kind, 'back', 'kolejny powrót do tej samej ceny: osobny komunikat');
  const eps = c({ oldPrice: 139.99, newPrice: 139.99, newDiscountedPrice: 118.99000000001, lowestBase: 139.99, lowestDiscounted: 118.99 });
  assert.equal(eps.kind, 'back', 'błędy zaokrągleń nie psują porównania');
}

// 4. Rabat wraca, ale cena jest wyższa niż najniższa w historii: bez alertu
{
  const conv = { oldPrice: 415.99, newPrice: 415.99, newDiscountedPrice: 291.19, lowestBase: 415.99, lowestDiscounted: 270.39 };
  const r = c(conv);
  assert.equal(r.alert, false);
  assert.equal(r.reason, 'discount-above-lowest');
  assert.equal(c({ ...conv, belowThreshold: true }).alert, true, 'próg z arkusza zawsze wywołuje alert');
  assert.equal(c(conv, { ALERT_DISCOUNT_ABOVE_LOWEST: '1' }).kind, 'drop', 'zmienna przywraca dawne zachowanie');
}

// 5. Rabat był już zapisany i teraz jest głębszy: zwykły alert (to nie jest powrót rabatu)
{
  const r = c({ oldPrice: 415.99, oldDiscountedPrice: 291.19, newPrice: 415.99, newDiscountedPrice: 280, lowestBase: 415.99, lowestDiscounted: 270.39 });
  assert.equal(r.alert, true);
  assert.equal(r.kind, 'drop');
  assert.equal(c({ oldPrice: 415.99, oldDiscountedPrice: 291.19, newPrice: 415.99, newDiscountedPrice: 270.39, lowestBase: 415.99, lowestDiscounted: 270.39 }).kind, 'back');
}

// 6. Zmiana ceny bazowej przy aktywnym rabacie: liczy się cena do zapłaty (rabat od nowej ceny bazowej)
{
  const r = c({ oldPrice: 300, oldDiscountedPrice: 240, newPrice: 250, newDiscountedPrice: 200, lowestBase: 250, lowestDiscounted: 200 });
  assert.equal(r.effectiveOld, 240);
  assert.equal(r.effectiveNew, 200);
  assert.equal(r.alert, true);
  assert.equal(r.kind, 'back');
  // cena bazowa wzrosła, rabat procentowy też: cena do zapłaty wyższa, bez alertu
  assert.equal(c({ oldPrice: 250, oldDiscountedPrice: 200, newPrice: 300, newDiscountedPrice: 240, lowestBase: 250, lowestDiscounted: 200 }).alert, false);
}

// 7. Cena bazowa spadła, ale rabat zniknął i do zapłaty jest drożej: to nie spadek (dawny błąd "fałszywego spadku")
{
  const r = c({ oldPrice: 215, oldDiscountedPrice: 193.5, newPrice: 210, newDiscountedPrice: null, lowestBase: 210, lowestDiscounted: 193.5 });
  assert.equal(r.alert, false);
  assert.equal(r.reason, 'effective-up');
}

// 8. Zepsuta historia (najniższa z rabatem wyższa niż najniższa bazowa) nie myli porównania
assert.equal(c({ oldPrice: 214.5, newPrice: 150, lowestBase: 136, lowestDiscounted: 156 }).kind, 'drop');

// 9. Komunikaty Discord: tytuł, kolor i pole najniższej ceny zależą od rodzaju alertu
{
  const sent = [];
  const origFetch = globalThis.fetch;
  const origUrl = process.env.DISCORD_WEBHOOK_URL;
  process.env.DISCORD_WEBHOOK_URL = 'https://example.invalid/webhook';
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body).embeds[0]); return { ok: true, status: 204 }; };
  const product = { nazwa: 'Koszulka', url: 'https://jdsports.pl/p', alertPonizej: 100 };
  try {
    const send = (kind, below = false) => sendPriceAlert(product, 139.99, 139.99, null, 118.99, below, 'Kod: SANTA15 (-15%)', { priceKind: kind, lowestEver: 118.99 });
    await send('record');
    await send('back');
    await send('drop');
    await send('back', true);
    const field = (e, name) => e.fields.find((f) => f.name === name);
    assert.equal(sent[0].title, '🏆 Najniższa cena w historii!');
    assert.equal(field(sent[0], '🏆 Poprzedni rekord').value, '118.99 zł');
    assert.equal(sent[1].title, '🔁 Ponownie w najniższej cenie');
    assert.match(field(sent[1], '🔁 Najniższa w historii').value, /tyle co teraz/);
    assert.equal(sent[2].title, '📉 Spadek ceny');
    assert.equal(field(sent[2], 'Najniższa dotychczas').value, '118.99 zł');
    assert.equal(sent[3].title, '🚨 ALERT CENOWY — cena poniżej progu!', 'próg ma pierwszeństwo w tytule');
    assert.ok(field(sent[3], '🔁 Najniższa w historii'), 'ale informacja o najniższej cenie zostaje');
  } finally {
    globalThis.fetch = origFetch;
    if (origUrl === undefined) delete process.env.DISCORD_WEBHOOK_URL; else process.env.DISCORD_WEBHOOK_URL = origUrl;
  }
}

console.log('✅ Testy logiki alertów cenowych zakończone sukcesem!');

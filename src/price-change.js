// =============================================================================
// price-change.js — decyzja, czy zmiana ceny zasługuje na alert, i jakiego rodzaju
//
// Porównujemy ceny „do zapłaty” (efektywne): niższa z ceny bazowej i ceny z rabatem.
//   effectiveOld — z poprzedniego sprawdzenia, effectiveNew — z obecnego (rabat liczony od NOWEJ ceny bazowej).
//   lowestEver   — najniższa cena zapisana w arkuszu przed tym przebiegiem (kolumny H i I: bez rabatu / z rabatem).
//
// Alert powstaje tylko gdy cena do zapłaty spadła (effectiveNew < effectiveOld). Rodzaj alertu:
//   record — cena niższa niż kiedykolwiek wcześniej,
//   back   — cena równa najniższej w historii (powrót do najniższej ceny),
//   drop   — zwykły spadek, ale nadal powyżej najniższej ceny w historii.
// Wyjątek: rabat, który właśnie „wrócił” (w arkuszu nie było rabatu, cena bazowa bez zmian) i daje cenę wyższą
// niż najniższa w historii, jest pomijany (strony potrafią włączać i wyłączać baner z kodem). Próg „Alert poniżej”
// z arkusza zawsze wywołuje alert. ALERT_DISCOUNT_ABOVE_LOWEST=1 przywraca alerty także dla takich rabatów.
// =============================================================================

const EPS = 0.005;

const present = (v) => v !== null && v !== undefined && Number.isFinite(v);
const minOf = (...values) => {
  const nums = values.filter(present);
  return nums.length ? Math.min(...nums) : null;
};

/**
 * @param {object} input
 * @param {number|null} input.oldPrice            cena bazowa z poprzedniego sprawdzenia
 * @param {number|null} input.oldDiscountedPrice  cena z rabatem z poprzedniego sprawdzenia
 * @param {number} input.newPrice                 obecna cena bazowa
 * @param {number|null} input.newDiscountedPrice  obecna cena z rabatem
 * @param {number|null} input.lowestBase          najniższa cena bazowa zapisana dotąd (kolumna H)
 * @param {number|null} input.lowestDiscounted    najniższa cena z rabatem zapisana dotąd (kolumna I)
 * @param {boolean} [input.belowThreshold]        cena poniżej progu „Alert poniżej”
 * @returns {{alert: boolean, kind: 'record'|'back'|'drop'|null, reason: string, effectiveOld: number|null,
 *            effectiveNew: number, lowestEver: number|null}}
 */
export function classifyPriceChange(input, env = process.env) {
  const { oldPrice, oldDiscountedPrice, newPrice, newDiscountedPrice, lowestBase, lowestDiscounted, belowThreshold = false } = input;

  const effectiveNew = minOf(newPrice, newDiscountedPrice);
  const effectiveOld = minOf(oldPrice, oldDiscountedPrice);
  const lowestEver = minOf(lowestBase, lowestDiscounted);
  const result = (alert, kind, reason) => ({ alert, kind, reason, effectiveOld, effectiveNew, lowestEver });

  if (!present(oldPrice)) return result(false, null, 'first-check');
  if (!(effectiveNew < effectiveOld - EPS)) {
    // Cena bazowa mogła spaść, ale razem z zanikiem rabatu cena do zapłaty wzrosła: to nie jest spadek.
    const baseDropped = present(newPrice) && newPrice < oldPrice - EPS;
    return result(false, null, baseDropped && effectiveNew > effectiveOld + EPS ? 'effective-up' : 'no-drop');
  }

  let kind = 'drop';
  if (present(lowestEver)) {
    if (effectiveNew < lowestEver - EPS) kind = 'record';
    else if (Math.abs(effectiveNew - lowestEver) <= EPS) kind = 'back';
  }

  const discountReturned = present(newDiscountedPrice) && !present(oldDiscountedPrice) && newPrice >= oldPrice - EPS;
  const keepAll = String(env.ALERT_DISCOUNT_ABOVE_LOWEST ?? '0').trim() === '1';
  if (kind === 'drop' && discountReturned && !belowThreshold && !keepAll) {
    return result(false, null, 'discount-above-lowest');
  }
  return result(true, kind, kind);
}

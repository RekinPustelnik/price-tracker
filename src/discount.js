// =============================================================================
// discount.js — wyliczanie ceny po rabacie (procent, kwota, cena finalna, próg zamówienia)
// =============================================================================

/**
 * Oblicza cenę po rabacie oraz opis tekstowy dla danej konfiguracji rabatu.
 */
export function evaluateDiscount(newPrice, discount) {
  if (!discount) return null;

  let newDiscountedPrice = null;
  let discountStr = discount.discountStr || null;
  const couponCode = discount.couponCode || null;
  const minOrder = discount.minOrderAmount || null;

  if (discount.isFinalPrice) {
    newDiscountedPrice = discount.value;
    const saved = newPrice - newDiscountedPrice;
    discountStr = discount.discountStr || (couponCode ? `Kod: ${couponCode} (-${saved.toFixed(2)} zł)` : `-${saved.toFixed(2)} zł`);
  } else if (discount.isPercent) {
    // Procent spoza (0, 100) to prawie na pewno błąd odczytu (np. próg zamówienia wzięty za rabat): nie psujemy ceny
    if (!(discount.value > 0 && discount.value < 100)) {
      console.warn(`  ⚠ Pominięto podejrzany rabat procentowy: ${discount.value}%`);
      return null;
    }
    newDiscountedPrice = newPrice * (1 - discount.value / 100);
    if (!discountStr) {
      if (minOrder && newPrice < minOrder) {
        discountStr = couponCode
          ? `Kod: ${couponCode} (-${discount.value}% [min. ${minOrder} zł])`
          : `-${discount.value}% (min. ${minOrder} zł)`;
      } else {
        discountStr = couponCode ? `Kod: ${couponCode} (-${discount.value}%)` : `-${discount.value}%`;
      }
    }
  } else {
    // Rabat kwotowy (np. 50 zł)
    let discountAmount = discount.value;

    // Jeśli produkt nie osiąga minimalnej kwoty zamówienia, rabat koszykowy rozkłada się proporcjonalnie.
    // Zakładamy dobicie koszyka do minimum + ok. 10 zł.
    if (minOrder && newPrice < minOrder) {
      const assumedCart = minOrder + 10;
      const ratio = newPrice / assumedCart;
      discountAmount = Math.round(discount.value * ratio * 100) / 100;
      newDiscountedPrice = newPrice - discountAmount;
      discountStr = couponCode
        ? `Kod: ${couponCode} (-${discountAmount.toFixed(2)} zł [prop. z ${discount.value} zł])`
        : `-${discountAmount.toFixed(2)} zł (prop. z ${discount.value} zł)`;
    } else {
      newDiscountedPrice = newPrice - discountAmount;
      discountStr = couponCode
        ? `Kod: ${couponCode} (-${discountAmount.toFixed(2)} zł)`
        : `-${discountAmount.toFixed(2)} zł`;
    }
  }

  if (newDiscountedPrice < 0) newDiscountedPrice = 0;
  newDiscountedPrice = Math.round(newDiscountedPrice * 100) / 100;

  return {
    ...discount,
    newDiscountedPrice,
    discountStr,
    couponCode,
    promoExpiresAt: discount.expiresAt || null,
    minOrderAmount: minOrder,
    messageTemplate: discount.messageTemplate || null,
  };
}

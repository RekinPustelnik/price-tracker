import { scrapePrice, isZalandoDomain, closeBrowsers } from './scraper.js';
import { getProducts, getDomainConfig, updatePrice, incrementErrorCount } from './sheets.js';
import { sendPriceAlert, sendErrorAlert } from './discord.js';
import { wasCheckedToday, dailyLimitEnabled } from './daily-limit.js';

const ERROR_ALERT_THRESHOLD = 5;

// Stały (prywatny) rabat użytkownika dla Zalando. Wartość procentowa i data ważności
// są zdefiniowane tylko tutaj — wszystkie komunikaty i logi biorą je z tego obiektu.
const ZALANDO_CUSTOM_PROMO = {
  expiryDate: new Date('2026-11-11T23:59:59+01:00'),
  percent: 15,
  code: 'TWÓJ_KOD_Z_MAILA', // Możesz tu wpisać swój kod
};

/** Data ważności rabatu w formacie DD.MM.RRRR (strefa Europe/Warsaw), np. "11.11.2026". */
const ZALANDO_PROMO_EXPIRY_LABEL = new Intl.DateTimeFormat('pl-PL', {
  timeZone: 'Europe/Warsaw',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
}).format(ZALANDO_CUSTOM_PROMO.expiryDate);

/**
 * Sprawdza, czy stały rabat dla Zalando jest nadal aktywny (data ważności w ZALANDO_CUSTOM_PROMO).
 * Zwraca obiekt rabatu lub null, jeśli minęła data ważności (przedawniony).
 */
function getZalandoStandingDiscount() {
  const now = new Date();
  if (now > ZALANDO_CUSTOM_PROMO.expiryDate) {
    return null;
  }
  return {
    value: ZALANDO_CUSTOM_PROMO.percent,
    isPercent: true,
    couponCode: ZALANDO_CUSTOM_PROMO.code,
    discountStr: `Twój kod ze skrzynki (-${ZALANDO_CUSTOM_PROMO.percent}%)`,
    expiresAt: Math.floor(ZALANDO_CUSTOM_PROMO.expiryDate.getTime() / 1000),
    minOrderAmount: null,
    messageTemplate: `Prywatny kod rabatowy ${ZALANDO_CUSTOM_PROMO.percent}% (ważny do ${ZALANDO_PROMO_EXPIRY_LABEL})`,
  };
}

/**
 * Oblicza cenę po rabacie oraz opis tekstowy dla danej konfiguracji rabatu.
 */
function evaluateDiscount(newPrice, discount) {
  if (!discount) return null;

  let newDiscountedPrice = null;
  let discountStr = discount.discountStr || null;
  const couponCode = discount.couponCode || null;
  const minOrder = discount.minOrderAmount || null;

  if (discount.isFinalPrice) {
    newDiscountedPrice = discount.value;
    const saved = newPrice - newDiscountedPrice;
    discountStr = couponCode ? `Kod: ${couponCode} (-${saved.toFixed(2)} zł)` : `-${saved.toFixed(2)} zł`;
  } else if (discount.isPercent) {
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

async function main() {
  if (process.argv.includes('--local')) process.env.SCRAPE_MODE = 'local';
  if (process.argv.includes('--cloud')) process.env.SCRAPE_MODE = 'cloud';
  const isDryRun = process.argv.includes('--dry-run');

  console.log('=== Price Tracker — Start ===');
  console.log(`Data: ${new Date().toLocaleString('pl-PL', { timeZone: 'Europe/Warsaw' })}`);
  if (isDryRun) {
    console.log('🔍 [TRYB DRY-RUN — symulacja bez zapisu do Google Sheets i bez wysyłki powiadomień Discord]');
  }
  console.log('');

  const domainConfig = await getDomainConfig();
  console.log(`Załadowano konfigurację dla ${Object.keys(domainConfig).length} domen z zakładki 'Domeny'.`);

  let products;
  try {
    products = await getProducts();
    console.log(`Znaleziono ${products.length} produktów do sprawdzenia w zakładce 'Produkty'.`);
  } catch (err) {
    console.error(`Błąd odczytu Google Sheets: ${err.message}`);
    process.exit(1);
  }

  if (products.length === 0) {
    console.log('Brak produktów w arkuszu — kończę.');
    return;
  }

  // Domeny, które w tym przebiegu zablokowały wszystkie metody: kolejne produkty z nich pomijamy od razu
  // (zamiast tracić ~40 s na próbę przeglądarką przy każdym).
  const blockedDomains = new Set();
  const stats = {
    total: products.length,
    checked: 0,
    priceDrops: 0,
    alerts: 0,
    blocked: 0,
    otherErrors: 0,
    skippedScraperApi: 0,
  };
  const scraperApiDailyLimit = dailyLimitEnabled();

  for (const product of products) {
    let hostname = '';
    try {
        hostname = new URL(product.url).hostname.replace(/^www\./, '');
    } catch(e) {}

    const selectorCeny = product.selektor || (domainConfig[hostname] ? domainConfig[hostname].priceSelector : '');
    const selectorRabatu = product.selektorRabatu || (domainConfig[hostname] ? domainConfig[hostname].discountSelector : '');

    console.log(`\n[${product.nazwa}] (${hostname})`);
    console.log(`  URL: ${product.url}`);
    
    if (!selectorCeny) {
        console.error(`  ✗ Brak selektora ceny (ani nadpisanego, ani domyślnego dla domeny) — pomijam`);
        stats.otherErrors++;
        if (!isDryRun) {
          try {
            const newCount = await incrementErrorCount(product.row, product.bledyZRzedu);
            if (newCount >= ERROR_ALERT_THRESHOLD && newCount % ERROR_ALERT_THRESHOLD === 0) {
              await sendErrorAlert(product, newCount, 'Brak selektora ceny (brak w arkuszu Produkty i Domeny)', '(brak)');
            }
          } catch (sheetErr) {
            console.error(`  ✗ Błąd zapisu licznika: ${sheetErr.message}`);
          }
        } else {
          console.log(`  [DRY-RUN] Pomijam incrementErrorCount i sendErrorAlert`);
        }
        continue;
    }

    // ScraperAPI maks. raz dziennie na produkt: jeśli kolumna „Ostatnie sprawdzenie” wskazuje na dziś,
    // krok ScraperAPI zostanie pominięty (darmowe metody działają normalnie).
    const scraperApiAllowed = !(scraperApiDailyLimit && wasCheckedToday(product.ostatnieSprawdzenie));
    const result = await scrapePrice(product.url, selectorCeny, selectorRabatu, hostname, { blockedDomains, scraperApiAllowed });

    if (result.skipped) {
      stats.skippedScraperApi++;
      continue;
    }

    if (result.blocked) {
      console.error(`  ✗ Strona zablokowana (Anti-bot) — pomijam`);
      stats.blocked++;
      continue;
    }

    if (result.error) {
      console.error(`  ✗ Nie udało się pobrać ceny: ${result.error} — pomijam`);
      stats.otherErrors++;
      if (!isDryRun) {
        try {
          const newCount = await incrementErrorCount(product.row, product.bledyZRzedu);
          if (newCount >= ERROR_ALERT_THRESHOLD && newCount % ERROR_ALERT_THRESHOLD === 0) {
            await sendErrorAlert(product, newCount, result.error, selectorCeny);
          }
        } catch (sheetErr) {
          console.error(`  ✗ Błąd zapisu licznika: ${sheetErr.message}`);
        }
      } else {
        console.log(`  [DRY-RUN] Pomijam incrementErrorCount i sendErrorAlert`);
      }
      continue;
    }

    stats.checked++;
    const newPrice = result.price;
    let newDiscountedPrice = null;
    let discountStr = null;
    let couponCode = null;
    let promoExpiresAt = null;

    // Ewaluacja rabatu pobranego ze strony
    const scrapedEval = result.discount ? evaluateDiscount(newPrice, result.discount) : null;
    let chosenDiscount = scrapedEval;

    // Reguła dla Zalando: porównanie ze stałym rabatem (data ważności: ZALANDO_CUSTOM_PROMO.expiryDate)
    if (isZalandoDomain(hostname)) {
      const isZalandoSeller = !result.sellerName || result.sellerName.toLowerCase().includes('zalando');
      const standingDiscount = isZalandoSeller ? getZalandoStandingDiscount() : null;
      
      if (!isZalandoSeller) {
        console.log(`  ℹ Zalando: Produkt sprzedawany przez partnera (${result.sellerName}), prywatny kod rabatowy nie działa.`);
      }

      if (standingDiscount) {
        const standingEval = evaluateDiscount(newPrice, standingDiscount);
        if (!scrapedEval) {
          // Brak innego rabatu na stronie — stosujemy rabat prywatny
          chosenDiscount = standingEval;
          console.log(`  ✓ Zalando: aktywny stały rabat ${ZALANDO_CUSTOM_PROMO.percent}% (do ${ZALANDO_PROMO_EXPIRY_LABEL}) -> cena: ${standingEval.newDiscountedPrice} zł`);
        } else {
          // Porównujemy, który rabat daje niższą (lepszą) cenę końcową
          if (standingEval.newDiscountedPrice < scrapedEval.newDiscountedPrice) {
            chosenDiscount = standingEval;
            console.log(`  ✓ Zalando: stały rabat ${ZALANDO_CUSTOM_PROMO.percent}% (${standingEval.newDiscountedPrice} zł) jest KORZYSTNIEJSZY niż kupon ${scrapedEval.couponCode || 'ze strony'} (${scrapedEval.newDiscountedPrice} zł)`);
          } else {
            chosenDiscount = scrapedEval;
            console.log(`  ✓ Zalando: kupon ${scrapedEval.couponCode || 'ze strony'} (${scrapedEval.newDiscountedPrice} zł) jest KORZYSTNIEJSZY niż stały rabat ${ZALANDO_CUSTOM_PROMO.percent}% (${standingEval.newDiscountedPrice} zł)`);
          }
        }
      } else if (isZalandoSeller) {
        console.log(`  ℹ Zalando: stały rabat ${ZALANDO_CUSTOM_PROMO.percent}% przedawnił się (wygasł ${ZALANDO_PROMO_EXPIRY_LABEL})`);
      }
    }

    if (chosenDiscount) {
      newDiscountedPrice = chosenDiscount.newDiscountedPrice;
      discountStr = chosenDiscount.discountStr;
      couponCode = chosenDiscount.couponCode;
      promoExpiresAt = chosenDiscount.promoExpiresAt;
    }

    const oldPrice = product.cena;
    const oldDiscountedPrice = product.cenaZRabatem;

    // Obliczamy efektywne ceny (uwzględniając rabat jeśli istnieje)
    const effectiveOld = oldDiscountedPrice !== null ? oldDiscountedPrice : oldPrice;
    const effectiveNew = newDiscountedPrice !== null ? newDiscountedPrice : newPrice;
    
    const lowest = product.najnizsza === null ? newPrice : Math.min(product.najnizsza, newPrice);
    let lowestDiscounted = product.najnizszaZRabatem;
    if (newDiscountedPrice !== null) {
        lowestDiscounted = lowestDiscounted === null ? newDiscountedPrice : Math.min(lowestDiscounted, newDiscountedPrice);
    }

    let bestDiscountStr = product.najwiekszyRabat;
    if (newDiscountedPrice !== null && newDiscountedPrice <= lowestDiscounted) {
        bestDiscountStr = discountStr;
    }

    console.log(`  Poprzednia cena: ${oldPrice ?? 'brak'} (z rabatem: ${oldDiscountedPrice ?? 'brak'})`);

    // Spadek ceny jeśli efektywna cena spadła (np. pojawił się nowy rabat lub obniżono cenę)
    let isPriceDrop = false;
    if (effectiveOld !== null && effectiveNew < effectiveOld) {
      isPriceDrop = true;
    } else if (oldPrice !== null && newPrice < oldPrice) {
      isPriceDrop = true;
    }

    let isAlertDrop = false;
    if (product.alertPonizej !== null) {
       if (effectiveNew !== null && effectiveNew <= product.alertPonizej) {
          isAlertDrop = true;
       }
    }

    if (isPriceDrop) {
      console.log(`  📉 Spadek ceny! (Efektywna: ${effectiveOld} zł → ${effectiveNew} zł)`);
      stats.priceDrops++;
      if (isAlertDrop) {
        console.log(`  🚨 ALERT: Cena poniżej progu ${product.alertPonizej} zł!`);
        stats.alerts++;
      }
      if (!isDryRun) {
        await sendPriceAlert(
          product,
          oldPrice,
          newPrice,
          oldDiscountedPrice,
          newDiscountedPrice,
          isAlertDrop,
          discountStr,
          {
            couponCode,
            expiresAt: promoExpiresAt,
            ogImage: result.ogImage,
            minOrderAmount: chosenDiscount?.minOrderAmount || null,
            messageTemplate: chosenDiscount?.messageTemplate || null,
          }
        );
      } else {
        console.log(`  [DRY-RUN] Wysłano by alert cenowy Discord (ogImage: ${result.ogImage || 'brak'}, kod: ${couponCode || 'brak'})`);
      }
    } else if (oldPrice === null) {
      console.log(`  📝 Pierwsze sprawdzenie — zapisuję ceny`);
    } else {
      console.log(`  — Brak spadków (Baza: ${newPrice}, Rabat: ${newDiscountedPrice ?? 'brak'})`);
    }

    if (!isDryRun) {
      try {
        await updatePrice(product.row, {
          cena: newPrice,
          rabat: discountStr,
          cenaZRabatem: newDiscountedPrice,
          najnizsza: lowest,
          najnizszaZRabatem: lowestDiscounted,
          najwiekszyRabat: bestDiscountStr
        });
        console.log(`  ✓ Arkusz zaktualizowany`);
        if (product.bledyZRzedu > 0) {
          console.log(`  ✓ Licznik błędów zresetowany`);
        }
      } catch (err) {
        console.error(`  ✗ Błąd zapisu do Sheets: ${err.message}`);
        stats.otherErrors++;
      }
    } else {
      console.log(`  [DRY-RUN] Symulacja zapisu do Sheets: cena=${newPrice}, rabat=${discountStr ?? 'brak'}, zRabatem=${newDiscountedPrice ?? 'brak'}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  console.log('\n=== Podsumowanie ===');
  console.log(`Sprawdzono: ${stats.checked}/${stats.total}`);
  console.log(`Spadki cen: ${stats.priceDrops}`);
  console.log(`Alerty: ${stats.alerts}`);
  console.log(`Zablokowane (Anti-bot): ${stats.blocked}`);
  if (stats.skippedScraperApi > 0) console.log(`Pominięte (ScraperAPI już dziś): ${stats.skippedScraperApi}`);
  console.log(`Inne błędy: ${stats.otherErrors}`);

  console.log('\n=== Price Tracker — Koniec ===');
}

main()
  .catch((err) => {
    console.error('Krytyczny błąd:', err);
    process.exitCode = 1;
  })
  .finally(() => closeBrowsers());

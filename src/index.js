import { scrapePrice, isZalandoDomain, closeBrowsers } from './scraper.js';
import { getProducts, updatePrice, incrementErrorCount } from './sheets.js';
import { findDomainRule } from './domains.js';
import { evaluateDiscount } from './discount.js';
import { classifyPriceChange } from './price-change.js';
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

    // Selektory: nadpisanie z arkusza „Produkty” > reguła sklepu z src/domains.js > brak (wtedy JSON-LD / meta)
    const domainRule = findDomainRule(hostname);
    const selectorCeny = product.selektor || domainRule?.price || '';
    const selectorRabatu = product.selektorRabatu || domainRule?.discount || '';

    console.log(`\n[${product.nazwa}] (${hostname})`);
    console.log(`  URL: ${product.url}`);

    // ScraperAPI maks. raz dziennie na produkt: jeśli kolumna „Ostatnie sprawdzenie” wskazuje na dziś,
    // krok ScraperAPI zostanie pominięty (darmowe metody działają normalnie).
    const scraperApiAllowed = !(scraperApiDailyLimit && wasCheckedToday(product.ostatnieSprawdzenie));
    const result = await scrapePrice(product.url, selectorCeny, selectorRabatu, hostname, { blockedDomains, scraperApiAllowed, cookie: domainRule?.cookie });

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

    // Cena do zapłaty (niższa z bazowej i z rabatem, rabat liczony od NOWEJ ceny bazowej) vs poprzednia i najniższa w historii.
    const effectiveNewPrice = newDiscountedPrice !== null ? Math.min(newPrice, newDiscountedPrice) : newPrice;
    const isAlertDrop = product.alertPonizej !== null && effectiveNewPrice <= product.alertPonizej;
    const change = classifyPriceChange({
      oldPrice,
      oldDiscountedPrice,
      newPrice,
      newDiscountedPrice,
      lowestBase: product.najnizsza,
      lowestDiscounted: product.najnizszaZRabatem,
      belowThreshold: isAlertDrop,
    });
    const isPriceDrop = change.alert;
    const effectiveOld = change.effectiveOld;
    const effectiveNew = change.effectiveNew;

    if (isPriceDrop) {
      const kindLabel = { record: '🏆 Najniższa cena w historii!', back: '🔁 Ponownie w najniższej cenie', drop: '📉 Spadek ceny!' }[change.kind];
      console.log(`  ${kindLabel} (Efektywna: ${effectiveOld} zł → ${effectiveNew} zł; najniższa dotąd: ${change.lowestEver ?? 'brak'} zł)`);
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
            priceKind: change.kind,
            lowestEver: change.lowestEver,
          }
        );
      } else {
        console.log(`  [DRY-RUN] Wysłano by alert cenowy Discord (ogImage: ${result.ogImage || 'brak'}, kod: ${couponCode || 'brak'})`);
      }
    } else if (oldPrice === null) {
      console.log(`  📝 Pierwsze sprawdzenie — zapisuję ceny`);
    } else if (change.reason === 'discount-above-lowest') {
      console.log(`  — Rabat wrócił, ale cena ${effectiveNew} zł jest wyższa niż najniższa zapisana (${change.lowestEver} zł) — bez alertu`);
    } else if (change.reason === 'effective-up') {
      console.log(`  — Cena bazowa spadła, ale rabat zniknął i cena do zapłaty wzrosła (${effectiveOld} zł → ${effectiveNew} zł) — bez alertu`);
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

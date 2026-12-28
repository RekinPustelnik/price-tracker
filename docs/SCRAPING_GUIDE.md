# 🔍 Przewodnik po Scrapingu i Doborze Selektorów CSS

Niniejszy dokument szczegółowo wyjaśnia, jak poprawnie dobierać selektory CSS dla sklepów internetowych, jak działa wewnętrzny parser cen oraz jak radzić sobie z typowymi problemami podczas scrapingu.

---

## 1. Jak Price Tracker pobiera dane?

Aplikacja wykorzystuje model **lekkiego scrapingu serwerowego**:
1. Wykonywane jest zapytanie HTTP `GET` z nagłówkami naśladującymi przeglądarkę. Gdy sklep blokuje (403 lub strona-wyzwanie antybotowe), bot próbuje kolejno: emulacji przeglądarki (Impit), prawdziwej przeglądarki headless (tylko tryb `local`) i na końcu proxy ScraperAPI (maks. raz dziennie na produkt).
2. Zwrócona odpowiedź HTML jest parsowana przez bibliotekę **Cheerio** (odpowiednik jQuery w Node.js).
3. Na drzewie DOM wykonywane jest zapytanie za pomocą przekazanego **selektora CSS** (`$(selector).first().text()`).
4. Odczytany tekst jest przekazywany do funkcji `parsePrice()`, która wyodrębnia kwotę jako typ numeryczny.

> [!NOTE]
> Domyślnie Price Tracker pobiera strony lekko (zwykły `fetch` + Cheerio), więc zużywa ułamek megabajta pamięci RAM i działa błyskawicznie. Przeglądarka headless (zainstalowany Chrome/Edge, `playwright-core`) jest uruchamiana tylko lokalnie i tylko wtedy, gdy zwykłe metody zawiodą. GitHub Actions jej nie używa (tryb `cloud`).

---

## 2. Jak znaleźć i przetestować selektor CSS?

### Krok 1: Inspekcja elementu
1. Otwórz podstronę produktu w przeglądarce (Chrome, Firefox, Edge).
2. Kliknij prawym przyciskiem myszy na cenę i wybierz **Zbadaj** / **Zbadaj element** (Inspect).
3. W drzewie DOM narzędzi deweloperskich (DevTools) podświetli się znacznik HTML zawierający cenę.

### Krok 2: Skopiowanie selektora
- **Szybka metoda**: Kliknij prawym przyciskiem myszy na zaznaczony węzeł w DevTools → **Kopiuj** (Copy) → **Kopiuj selektor** (Copy selector).
- **Lepsza metoda (Manualna)**: Zidentyfikuj unikalną klasę CSS lub atrybut danych (`data-*`), który jest odporny na drobne zmiany układu strony.

### Krok 3a: Podpowiedź selektora z narzędzia (bez DevTools)
Uruchom lokalnie `node scripts/test-selector.js "<URL produktu>"` (bez selektora). Narzędzie pobiera stronę tak jak bot i wypisuje kandydatów: cenę z JSON-LD, meta tagi z ceną oraz elementy z tekstem wyglądającym jak cena, każdy z gotowym selektorem i liczbą trafień na stronie. Sprawdź wybrany selektor: `node scripts/test-selector.js "<URL>" "<selektor>"` (w PowerShellu cudzysłowy wewnątrz selektora zamień na apostrofy). Opcja `--find "tekst"` pokazuje, gdzie na stronie leży np. kod rabatowy (w DOM, w osadzonym JSON-ie albo wcale w HTML-u pobieranym przez bota).

### Krok 3b: Test w konsoli przeglądarki
Otwórz zakładkę **Console** w DevTools i wpisz:

```javascript
document.querySelector('TWÓJ_SELEKTOR').textContent.trim()
```

**Przykład:**
```javascript
document.querySelector('.product-price .price-normal').textContent.trim()
// Powinno zwrócić np.: "2 499,00 zł"
```

Jeśli polecenie zwraca poprawny tekst zawierający cenę, selektor nadaje się do wpisania w `src/domains.js` (pole `price` dla całego sklepu) lub bezpośrednio w zakładce **`Produkty` (kolumna C — Selektor ceny override)**. Najpierw sprawdź jednak, czy sklep nie ma ceny w JSON-LD (`npm run test-selector -- <URL>` bez selektora ją pokaże): wtedy wpis w ogóle nie jest potrzebny.

---

## 3. Dobre vs Złe Selektory

| Jakość | Przykładowy selektor | Dlaczego? |
|---|---|---|
| 🟢 **Doskonały** | `[itemprop="price"]` | Opiera się na semantyce Schema.org; rzadko zmienia się przy redesignie sklepu. |
| 🟢 **Bardzo dobry** | `.main-price__value`, `.product-price` | Wykorzystuje dedykowane, unikalne klasy komponentu cenowego. |
| 🟡 **Przeciętny** | `div.prices > span:first-child` | Może przestać działać, jeśli sklep doda np. etykietę "Promocja" lub "Najniższa cena z 30 dni". |
| 🔴 **Zły (kruchy)** | `#app > div:nth-child(2) > div:nth-child(4) > span:nth-child(3)` | Bardzo kruchy; dowolna zmiana struktury strony natychmiast go unieważni. |

---

## 4. Jak działa algorytm `parsePrice()`?

Funkcja `parsePrice(text)` zdefiniowana w [src/scraper.js](file:///D:/Programowanie/price-tracker/src/scraper.js) została zoptymalizowana pod kątem różnorodnych standardów formatowania cen w polskich i międzynarodowych sklepach:

### Przykłady konwersji:

| Wejściowy ciąg tekstowy | Przetworzenie | Wynik (`number`) |
|---|---|:---:|
| `"1 234,56 zł"` | Usunięcie spacji, zamiana `,` na `.` | `1234.56` |
| `"1.234,56 PLN"` | Usunięcie separatora tysięcy `.`, zamiana `,` na `.` | `1234.56` |
| `"1,234.56"` | Usunięcie `,` jako separatora tysięcy | `1234.56` |
| `"239,99 zł."` | Usunięcie kropki końcowej | `239.99` |
| `"  49,00  "` | Przycięcie białych znaków, zamiana `,` na `.` | `49.00` |
| `"99 zł"` | Liczba całkowita | `99` |

---

## 5. Jak działa ekstrakcja rabatów (`parseDiscountDomain`)?

Skrypt umożliwia podanie selektora rabatu w polu `discount` w `src/domains.js` (lub nadpisanie w kolumnie **D zakładki `Produkty`**). Odczytany tekst jest przetwarzany w zależności od domeny:

1. **Wojas (`wojas.pl`)**:
   - Rabat jest czytany w kodzie (selektor rabatu nie jest potrzebny). Baner ma np. postać *"Przy zakupach za min. 399zł ten produkt kupisz z rabatem 20% KOD: WISH20"*: bot bierze -20%, kod `WISH20` i próg 399 zł (próg to nie rabat ani cena), a datę końca z licznika promocji.
   - Obsługiwane są też starsze formaty: cena finalna (*"kupisz za 181.30 zł z kodem EXTRA30"*, kwota traktowana jako cena po rabacie) i rabat kwotowy (*"z rabatem 50 zł"*).
2. **Modivo (`modivo.pl`)**:
   - Sklep wyświetla badge np. *"extra -20% Kod: SEPT"*.
   - Skrypt wyciąga wartość procentową (`20%`) oraz kod promocyjny, a następnie sam oblicza cenę po rabacie z ceny bazowej.
3. **Zalando (`zalando.pl`, domeny międzynarodowe)**:
   - Nie wymaga wpisywania selektora rabatu — kupony, ich wartości (twarda kwota lub procent) oraz warunki progowe pobierane są automatycznie ze skryptów cache GraphQL (`incentives`).
   - Dla rabatów kwotowych z progiem (np. 50 zł od 300 zł) system przelicza proporcjonalny rabat dla produktów tańszych niż próg (zakładając dobitkę koszyka do minimum + ok. 10 zł).
   - **Reguła stałego rabatu prywatnego** (procent i data ważności w `ZALANDO_CUSTOM_PROMO` w `src/index.js`): System sprawdza ważność daty rabatu i porównuje go z aktualną promocją na stronie, wybierając korzystniejszy wariant.
4. **Logika domyślna (dla pozostałych sklepów)**:
   - Skrypt sprawdza, czy tekst zawiera znak `%`.
   - Jeśli tak, oblicza obniżkę procentową.
   - Jeśli nie, wyszukuje pierwszą liczbę w tekście (np. z ciągu `EXTRA30` wyciągnie `30`) lub traktuje kwotę jako rabat stały.

---

## 6. Przykładowe sprawdzone selektory

| Sklep | Selektor Ceny | Selektor Rabatu | Uwagi |
|---|---|---|---|
| **footshop.pl** | `[itemprop="price"]` | — | Pobiera cenę z mikrodanych Schema. |
| **modivo.pl** | `price > .price-container > .price-wrapper` | `promotion-badge` | Pobiera bazę i badge rabatowy. |
| **wojas.pl** | `#priceSelected` | *(w kodzie)* | Rabat i datę końca bot czyta sam z baneru `.box-list-product-code` i licznika `.promo-countdown`; selektor rabatu nie jest potrzebny. |
| **zalando.pl** | `[data-testid="pdp-price-container"] span` | *(automat GraphQL)* | Rabat i progi wykrywane automatycznie + reguła stałego rabatu prywatnego (`ZALANDO_CUSTOM_PROMO`). Przechodzi zwykłym pobraniem. |
| **jdsports.pl** | `span.price` | *(automat)* | Kod z banera („-15% od 300 zł \| kod: SANTA15”) odczytywany automatycznie z osadzonego JSON-a (`extractJdDiscount`). „-22%” przy cenie to zwykła przecena, już w cenie. |
| **guess.eu** | `.price .sales .value` | — | Omija starą cenę w `.price__strike-through-detail`. Z domowego IP przechodzi przez Impit; z GitHub Actions blokowany (403). |
| **perfectblue.pl** | `p.price ins .amount, p.price .amount` | — | Obsługuje motyw Flatsome/WooCommerce. |
| **answear.com** | `[class*="Price__wrapper__"] [class*="priceSale"] span, [class*="Price__wrapper__"] [class*="priceRegular"]` | — | Dynamiczne klasy styli CSS. Rabaty (extra -N% w koszyku, Answear Club 10% od ceny regularnej) bot liczy w kodzie; selektor rabatu w arkuszu zostaw pusty. |
| **zibru.com** | `.price-item` | — | Standardowy Shopify. |
| **annsummers.com** | *(brak: JSON-LD)* | — | Cena z danych strukturalnych. Sklep wybiera walutę wg IP (Global-e), więc reguła w `src/domains.js` wysyła ciasteczko `GlobalE_Data` wymuszające PL/PLN. Zwykły fetch dostaje 403, przechodzi Impit. Rozmiary i rabaty nie są obsługiwane. |

---

## 7. Typowe problemy i ich rozwiązywanie

### Problem 1: Cena zwraca `null` (brak elementu w HTML)
- **Przyczyna**: Strona to aplikacja Single Page Application (SPA), która ładuje cenę asynchronicznie przez JavaScript/API dopiero po załadowaniu szkieletu HTML.
- **Rozwiązanie**:
  1. Wyłącz JavaScript w przeglądarce (DevTools → Settings → Disable JavaScript) i odśwież stronę.
  2. Sprawdź, czy cena nadal widnieje w kodzie źródłowym (`Ctrl + U`).
  3. Jeśli element z ceną jest renderowany przez JS, a w źródle go nie ma, poszukaj tagów zawierających dane JSON (np. `application/ld+json`).

### Problem 2: Błąd `403 Forbidden` / `BLOCKED`
- **Przyczyna**: System antybotowy sklepu (np. Cloudflare Bot Management) rozpoznał zapytanie.
- **Rozwiązanie**:
  1. Uruchom bota **lokalnie** (z domowego IP): `node --env-file=.env src/index.js`. Tryb `local` próbuje kolejno zwykły fetch, Impit i przeglądarkę headless. Część sklepów (np. guess.com, gildia.pl, zara.com) przepuszcza je z domowego IP, a z GitHub Actions blokuje wszystko.
  2. Jeśli sklep blokuje także lokalnie (np. next.pl), dodaj `SCRAPER_API_KEY` (lokalnie w `.env`, w chmurze jako sekret repozytorium). ScraperAPI jest używane ostatnie i maks. raz dziennie na produkt (wg kolumny „Ostatnie sprawdzenie”); limit wyłączysz przez `SCRAPER_API_ONCE_PER_DAY=0`.
  3. Dla domen, które zawsze zawodzą, możesz wyłączyć tylko przeglądarkę headless zmienną `BROWSER_FALLBACK=0`.

### Problem 3: Selektor zwraca złą cenę (np. cenę wariantu lub raty)
- **Przyczyna**: Zbyt ogólny selektor (np. `span.price`), który dopasował pierwszą cenę na stronie (np. "Rata od 25 zł/mies.").
- **Rozwiązanie**:
  - Zawęź selektor, dodając klasę kontenera głównego produktu, np. `.product-main-info .product-price`.

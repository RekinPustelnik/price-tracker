# 🏛️ Architektura Systemu — Price Tracker

Dokument ten opisuje strukturę techniczną, przepływ danych, podział na moduły oraz mechanizmy odpornościowe aplikacji **Price Tracker**.

---

## 1. Przegląd ogólny

Price Tracker to bezserwerowa aplikacja napisana w środowisku **Node.js (ES Modules)**, zaprojektowana z myślą o uruchamianiu w środowisku CI/CD (**GitHub Actions**) lub w środowisku lokalnym. Aplikacja nie wymaga własnej bazy danych ani stałego serwera — stan przechowywany jest bezpośrednio w **Google Sheets**, a komunikacja z użytkownikiem odbywa się poprzez webhooki **Discord**.

```mermaid
flowchart TD
    subgraph Trigger ["Harmonogram / Wyzwalacze"]
        GA_FULL[👑 Obieg Pełny: workflow_dispatch, z ScraperAPI]
        GA_FAST[🚀 Obieg Szybki: workflow_dispatch, bez ScraperAPI]
        MAN[Zewnętrzny wyzwalacz np. cron-job.org]
        LOC[Lokalnie: Harmonogram zadań Windows / node --env-file=.env src/index.js]
    end

    subgraph Core ["Orkiestracja (src/index.js)"]
        IDX[index.js - Główna pętla]
    end

    subgraph DataStore ["Baza danych (Google Sheets)"]
        GS_PROD[Zakładka Produkty: A2:M1000]
    end

    subgraph ScraperEngine ["Silnik Scrapingu (src/scraper.js)"]
        DIR[Faza 1: Bezpośredni Fetch + Cheerio]
        LOCAL[Faza 1b: metody lokalne - Impit, potem przeglądarka headless]
        SAPI[Faza 2: ScraperAPI - maks. raz dziennie na produkt]
        PARSER[Parser Cen: parsePrice]
        DISC_PARSER[Parser Rabatów: parseDiscountDomain]
    end

    subgraph Notifications ["Powiadomienia (src/discord.js)"]
        DISC_DROP[Alert: Spadek ceny lub nowy rabat]
        DISC_ERR[Alert: 5 błędów z rzędu dla produktu]
    end

    GA_FULL --> IDX
    GA_FAST --> IDX
    MAN --> IDX
    LOC --> IDX

    IDX -->|1. getProducts| GS_PROD
    GS_PROD -->|Lista produktów i override'y| IDX

    IDX -->|2. findDomainRule, scrapePrice| DIR
    DIR -->|Błąd / 403| LOCAL
    LOCAL -->|Nadal zablokowane| SAPI
    LOCAL -->|HTML| PARSER
    LOCAL -->|HTML| DISC_PARSER
    DIR -->|HTML| PARSER
    DIR -->|HTML| DISC_PARSER
    SAPI -->|HTML| PARSER
    SAPI -->|HTML| DISC_PARSER
    PARSER -->|Cena bazowa| IDX
    DISC_PARSER -->|Rabat / Kod / Cena po rabacie| IDX

    IDX -->|3a. Sukces: updatePrice E-J, L, M| GS_PROD
    IDX -->|3b. Błąd: incrementErrorCount L, M| GS_PROD

    IDX -->|4a. Gdy cena bazowa lub po rabacie spadła| DISC_DROP
    IDX -->|4b. Gdy licznik błędów >= 5| DISC_ERR
```

---

## 2. Podział na moduły

Struktura kodu zorganizowana jest w katalogu `src/` w postaci czterech głównych modułów (`index`, `scraper`, `sheets`, `discord`) oraz modułów pomocniczych do pobierania i limitów:

```
price-tracker/
├── .github/
│   └── workflows/
│       ├── price-check-full.yml  # Pełny obieg (workflow_dispatch) ze ScraperAPI
│       ├── price-check-fast.yml  # Szybki obieg (workflow_dispatch) bez ScraperAPI
│       └── probe-fetch.yml       # Diagnostyka: czy strony przechodzą z runnera GitHub Actions
├── docs/                         # Dokumentacja techniczna i poradniki
│   ├── ARCHITECTURE.md           # Ten plik
│   ├── CONFIGURATION.md          # Konfiguracja usług zewnętrznych
│   └── SCRAPING_GUIDE.md         # Dobór selektorów i parsowanie cen
├── src/
│   ├── index.js                  # Główny punkt wejścia i orkiestracja
│   ├── scraper.js                # Pobieranie stron (fetch → Impit → headless → ScraperAPI), Cheerio, parsowanie cen i rabatów
│   ├── impit-fetch.js            # Pobieranie z odciskiem TLS/HTTP2 przeglądarki (biblioteka Impit)
│   ├── browser-fetch.js          # Prawdziwa przeglądarka headless (playwright-core + zainstalowany Chrome/Edge)
│   ├── daily-limit.js            # Limit: ScraperAPI maks. raz dziennie na produkt
│   ├── price-candidates.js       # Podpowiedzi selektora ceny i wyszukiwanie tekstu (dla test-selector)
│   ├── domains.js                # Mapa domena → selektory CSS (dawna zakładka „Domeny”), findDomainRule()
│   ├── sheets.js                 # Integracja z Google Sheets API v4 (zakładka Produkty)
│   └── discord.js                # Generowanie i wysyłka embedów Discord
├── scripts/
│   ├── test-selector.js          # Tester selektorów, podpowiedzi kandydatów, opcja --find
│   └── probe-fetch.js            # Diagnostyka pobierania (używana przez probe-fetch.yml)
├── .env.example                  # Szablon zmiennych środowiskowych
├── package.json                  # Konfiguracja projektu i zależności (ESM)
└── README.md                     # Główny opis projektu
```

---

### Moduł 1: `src/index.js` (Orkiestrator)

Odpowiada za sterowanie całym procesem wykonawczym:
1. **Inicjalizacja**: Loguje czas rozpoczęcia (strefa czasowa `Europe/Warsaw`).
2. **Pobranie konfiguracji**:
   - Wywołuje `getProducts()` z `sheets.js` i pobiera listę produktów z zakładki `Produkty`.
3. **Pętla przetwarzania produktów**:
   - Dopasowuje selektory: jeśli produkt w zakładce `Produkty` posiada selektor override w kolumnie C lub D, ma on pierwszeństwo; w przeciwnym razie używana jest reguła sklepu z `findDomainRule(hostname)` (`src/domains.js`). Brak obu nie jest błędem: `fetchAndParse` weźmie cenę z JSON-LD / meta / `itemprop` tej samej strony.
   - Wywołuje `scrapePrice(product.url, selectorCeny, selectorRabatu, hostname, { blockedDomains, scraperApiAllowed })`. `blockedDomains` to zbiór domen, na których w tym przebiegu zawiodły wszystkie metody (kolejne produkty z tej domeny pomijają metody lokalne). `scraperApiAllowed` jest `false`, gdy kolumna L („Ostatnie sprawdzenie”) wskazuje na dziś (limit ScraperAPI maks. raz dziennie na produkt, `src/daily-limit.js`, wyłączany przez `SCRAPER_API_ONCE_PER_DAY=0`).
   - Wynik `skipped` (ScraperAPI pominięte przez limit dzienny) jest tylko liczony w podsumowaniu: nie zwiększa licznika błędów ani blokad.
   - W przypadku błędu pobierania:
     - Zwiększa licznik błędów w arkuszu (`incrementErrorCount`).
     - Jeśli licznik osiągnie próg 5 błędów z rzędu (wielokrotność 5), wysyła powiadomienie ostrzegawcze na Discord (`sendErrorAlert`).
   - W przypadku sukcesu:
     - Wylicza cenę po rabacie (obsługuje procenty, kwoty oraz dedykowaną logikę sklepów np. Modivo, Wojas).
     - Aktualizuje najniższą historyczną cenę regularną oraz najniższą cenę po rabacie.
     - Decyzję o alercie podejmuje `classifyPriceChange` (`src/price-change.js`): porównuje cenę do zapłaty (niższa z bazowej i z rabatem, rabat liczony od nowej ceny bazowej) z poprzednią i z najniższą zapisaną w historii (kolumny H i I). Rodzaje alertu: 🏆 *record* (niższa niż kiedykolwiek), 🔁 *back* (równa najniższej w historii, czyli „ponownie w najniższej cenie”), 📉 *drop* (zwykły spadek powyżej najniższej). Rabat, który „wrócił” (poprzednio brak rabatu, cena bazowa bez zmian) i daje cenę wyższą niż najniższa w historii, nie wywołuje alertu (strony włączają i wyłączają banery z kodem); `ALERT_DISCOUNT_ABOVE_LOWEST=1` przywraca takie alerty. Spadek ceny bazowej połączony ze zniknięciem rabatu, po którym cena do zapłaty wzrosła, nie jest spadkiem. Próg `alertPonizej` zawsze wywołuje alert 🚨.
     - Wysyła alert na Discord (`sendPriceAlert`).
     - Aktualizuje arkusz (`updatePrice`) zapisując nowe ceny, rabaty, datę sprawdzenia oraz zerując licznik błędów do `0`.
   - Wprowadza opóźnienie 500 ms (`setTimeout`) pomiędzy zapytaniami.
4. **Raportowanie**: Zbiera statystyki przebiegu i wypisuje je w logu konsoli (bez powiadomienia na Discordzie).

---

### Moduł 2: `src/scraper.js` (Silnik Scrapingu)

Implementuje wielofazowy mechanizm pobierania i ekstrakcji cen oraz rabatów. Tryb pracy wybiera `scrapeMode()`: `local` (domyślnie poza CI, czyli komputer użytkownika) albo `cloud` (gdy ustawione `CI`, czyli GitHub Actions); wymusić go można zmienną `SCRAPE_MODE=local|cloud` lub flagami `--local` / `--cloud`.

#### Faza 1: Zapytanie bezpośrednie (Direct Fetch)
- Wykorzystuje natywne `fetch` z Node.js z limitem czasu 45 sekund (`AbortSignal.timeout(45000)`).
- Generuje realistyczne nagłówki przeglądarki (`buildHeaders`): rotacja User-Agentów, nagłówki Sec-Fetch, Accept, Referer itp.
- Wykonuje do **2 prób** z losowym odstępem czasu (1000–3000 ms) w przypadku błędu sieciowego.
- Parsuje HTML za pomocą **Cheerio** (`cheerio.load(html)`).

#### Faza 1b: Metody lokalne (bez płatnego proxy)
Uruchamiane, gdy Faza 1 jest zablokowana (HTTP 403 lub strona-wyzwanie antybotowe):
1. **Impit** (`src/impit-fetch.js`): zapytania z odciskiem TLS/HTTP2 prawdziwej przeglądarki (rotacja profili Chrome/Firefox, ciasteczka, rozgrzewka origin), do 3 prób.
2. **Przeglądarka headless** (`src/browser-fetch.js`, tylko tryb `local`): prawdziwy Chrome/Edge sterowany przez `playwright-core`, z rozgrzewką strony głównej i symulowaną aktywnością (ruch myszy, przewijanie). Wyłączana przez `BROWSER_FALLBACK=0`, kanał wskazuje `BROWSER_CHANNEL=chrome|msedge`.
- Domena, na której wszystkie metody zawiodły, trafia do `blockedDomains` i do końca przebiegu jest pomijana.
- Domeny z listy `JS_RENDER_DOMAINS` (np. zara.com, next.pl) w trybie `cloud` z kluczem idą od razu do ScraperAPI z `render=true`.

#### Faza 2: ScraperAPI (ostatnia deska ratunku)
- Jeśli wcześniejsze fazy zawiodły oraz zdefiniowano zmienną `SCRAPER_API_KEY`, zapytanie kierowane jest przez bramkę proxy `api.scraperapi.com` (dla domen JS z `render=true`, co kosztuje 10 kredytów).
- **Limit dzienny:** gdy `scraperApiAllowed === false` (produkt był dziś już sprawdzony wg kolumny L), krok jest pomijany i zwracany jest wynik `skipped`.

#### Funkcje parsowania:
- **`parsePrice(text)`**: Ekstrahuje kwotę liczbową typu `number`, obsługując przecinki, kropki i formaty walutowe.
- **`parseDiscountDomain(text, domain)`**: Inteligentnie interpretuje informacje o rabatach:
  - **Wojas** (`wojas.pl`): rabat jest czytany w całości w kodzie (`extractWojasPromo`), selektor rabatu z arkusza jest ignorowany. Tekst baneru z `.box-list-product-code` (bez przycisku „Skopiuj kod”) rozbiera `parseWojasPromoText`: *"Przy zakupach za min. 399zł ten produkt kupisz z rabatem 20% KOD: WISH20"* daje -20%, kod WISH20 i próg 399 zł (próg nie jest ani rabatem, ani ceną). Obsługiwane są też cena finalna (*"kupisz za 181.30 zł z kodem EXTRA30"*) i rabat kwotowy (*"rabatem 50 zł"*). Data końca promocji pochodzi z licznika `.promo-countdown[data-end]` (czas polski, `warsawDateTimeToEpoch`). `evaluateDiscount` (`src/discount.js`) odrzuca rabat procentowy spoza przedziału (0, 100), bo to prawie na pewno błąd odczytu.
  - **Modivo**: Wyciąga procent i kod promocyjny z tekstów typu *"extra -20% Kod: SEPT"*.
  - **Waluta i ciasteczka kraju**: `extractStructuredPrice` zwraca też walutę (JSON-LD `priceCurrency`, meta `product:price:currency`, `itemprop="priceCurrency"`), a `checkCurrency` odrzuca cenę strukturalną w walucie innej niż `PRICE_CURRENCY` (domyślnie PLN; dla ceny z selektora to tylko ostrzeżenie). Reguła sklepu z `src/domains.js` może mieć `cookie` (np. `GlobalE_Data` dla `annsummers.com`, które wybiera kraj wg IP przez Global-e): `scrapePrice` wysyła je jako nagłówek Cookie w zwykłym fetch, w Impit (scalane z cookie jar, `src/cookies.js`) i w przeglądarce headless (`context.addCookies`), ale nigdy do ScraperAPI.
  - **Answear** (`answear.com`): rabat jest czytany w całości w kodzie (`extractAnswearExtra`), a selektor rabatu z arkusza jest ignorowany. Bierze plakietkę „extra -N% w koszyku*” z karty aktywnego produktu (`[data-test="activeProductCard"]`; plakietki z kafelków podobnych produktów są pomijane) oraz próg zamówienia z przypisu („przy zakupach za min. 399 zł”). Plakietka „-21%” to przecena już zawarta w cenie i nie jest rabatem. **Answear Club** liczy bot sam (`answearClubDiscount`): stałe 10% od *ceny regularnej* (`extractAnswearRegularPrice` czyta „Cena regularna: … zł” z karty produktu; brak = produkt bez przeceny, więc regularna = aktualna). Klub nie dolicza się, gdy cena aktualna jest już niższa lub równa 90% ceny regularnej (przecena ≥ 10%). Spośród „extra -N% w koszyku” i klubu wybierany jest korzystniejszy (`pickBestAnswearDiscount`, bez sumowania; remis wygrywa klub, bo nie ma progu zamówienia). Wyłączenie klubu: zmienna `ANSWEAR_CLUB=0`. Rabat „W appce masz -10%” widać tylko po zalogowaniu i nie ma go w HTML-u pobieranym przez bota.
  - **Domyślnie**: Szuka symbolu `%` lub pierwszej liczby w tekście (np. `EXTRA30` $\rightarrow$ 30%).
- **`extractZalandoIncentive($)`**: Dedykowany parser dla Zalando (`zalando.pl`, `zalando.de` itp.):
  - Automatycznie przeszukuje tagi `<script>` zawierające pamięć podręczną Apollo/GraphQL (`hydratePartial`).
  - Wyciąga kod rabatowy (`couponCode`), wartość obniżki (twarda kwota lub procent) oraz warunek minimalnego zamówienia (`minOrderAmount`).
  - **Obliczanie rabatu proporcjonalnego (`index.js`)**:
    - Gdy cena produktu $\ge$ próg: rabat kwotowy odliczany jest w całości.
    - Gdy cena produktu $<$ próg (np. 200 zł przy minimum 300 zł): system zakłada dobicie koszyka do minimum + 10 zł ($310\text{ zł}$) i wylicza proporcjonalny rabat przypadający na dany produkt ($\text{rabat} \times \frac{\text{cena}}{310}$).
    - W przypadku rabatu procentowego, rabat stosuje się bezpośrednio, dodając adnotację o progu minimalnym koszyka.
- **`extractJdDiscount($, html)`**: parser kodu rabatowego JD Sports (`jdsports.pl`). Baner (np. „-15% od 300 zł | kod: SANTA15”) leży w osadzonym JSON-ie jako HTML zakodowany URL-em (po wykonaniu JS także w DOM). Parser rozkodowuje ten tekst i przekazuje go do `parseZalandoIncentive` (procent/kwota, próg `minOrderAmount`). Obniżka „-22%” przy cenie to zwykła przecena i jest już uwzględniona w cenie z selektora `span.price`.
  - **Zasada stałego rabatu prywatnego** (procent, kod i data ważności w stałej `ZALANDO_CUSTOM_PROMO` w `src/index.js`):
    - System sprawdza w czasie rzeczywistym datę ważności stałego rabatu użytkownika (`expiryDate`).
    - Jeśli rabat jest aktywny, kalkulator porównuje cenę po tym rabacie z ceną po ewentualnym kuponie znalezionym na stronie Zalando i automatycznie wybiera wariant korzystniejszy (dający niższą cenę).
    - Po upływie `expiryDate` zasada automatycznie się dezaktywuje (przedawnienie), a system korzysta wyłącznie z aktualnych promocji na stronie.

---

### Moduł 3: `src/sheets.js` (Warstwa Danych)

Zarządza dwukierunkową komunikacją z Google Sheets API:
- **Autoryzacja**: `google.auth.GoogleAuth` z użyciem konta serwisowego (Service Account).
- **Pobieranie produktów (`getProducts`)**:
  - Odczytuje zakres `Produkty!A2:M1000`.
  - Mapuje kolumny od A do M: Nazwa, URL, Selektor ceny, Selektor rabatu, Cena bez rabatu, Rabat, Cena z rabatem, Najniższa bez rabatu, Najniższa z rabatem, Największy zarejestrowany rabat, Alert poniżej, Ostatnie sprawdzenie, Licznik błędów.
  - Wymaga wypełnienia jedynie kolumn A (Nazwa) i B (URL) — selektory w wierszu są opcjonalne.
- **Zapis danych (`updatePrice`)**:
  - Aktualizuje kolumny E, F, G, H, I, J, L oraz M (resetuje licznik błędów na `0`).
- **Zliczanie błędów (`incrementErrorCount`)**:
  - Zwiększa licznik w kolumnie M (`Licznik błędów`) o 1 i aktualizuje datę w kolumnie L (`Ostatnie sprawdzenie`).

---

### Moduł 4: `src/discord.js` (Powiadomienia)

Wysyła estetyczne powiadomienia (Embedy) na webhook Discord:
- **Alert o spadku ceny (`sendPriceAlert`)**:
  - Prezentuje starą i nową cenę regularną oraz cenę po rabacie (z wyliczonym zyskiem).
  - Tytuł i kolor zależą od rodzaju alertu: 🏆 złoty (nowa najniższa cena w historii), 🔁 niebieski (ponownie w najniższej cenie), 📉 zielony (zwykły spadek). Pole z najniższą dotychczasową ceną pokazuje kontekst (poprzedni rekord lub „tyle co teraz”).
  - Czerwony pasek z oznaczeniem 🚨, gdy cena osiągnęła próg `alertPonizej`.
- **Alert o błędach (`sendErrorAlert`)**:
  - Czerwony pasek ostrzegawczy wysyłany po osiągnięciu 5 kolejnych błędów dla produktu.
  - Informuje o powodzie (np. brak selektora, błąd selektora, timeout).

---

## 3. Cykl życia pojedynczego uruchomienia (Execution Flow)

```mermaid
sequenceDiagram
    autonumber
    participant Engine as index.js
    participant Sheets as Google Sheets
    participant Shop as Sklep Internetowy
    participant SAPI as ScraperAPI
    participant Discord as Webhook Discord

    Engine->>Sheets: getProducts() [Produkty!A2:M1000]
    Sheets-->>Engine: Lista monitorowanych produktów

    loop Dla każdego produktu
        alt Brak selektora ceny
            Engine->>Sheets: incrementErrorCount() [kolumna L, M]
        else Posiada selektor
            Engine->>Shop: Faza 1: fetch(url, headers)
            alt Sukces Faza 1
                Shop-->>Engine: HTML 200 OK
            else Blokada / 403
                Engine->>Shop: Faza 1b: Impit, potem przeglądarka headless (tryb local)
                alt Nadal zablokowane, jest SCRAPER_API_KEY i produkt nie był dziś sprawdzony
                    Engine->>SAPI: Faza 2: fetch(proxyUrl)
                    SAPI-->>Engine: HTML przez Proxy
                end
            end

            alt Udało się pobrać i sparsować cenę
                Engine->>Engine: parsePrice() + parseDiscountDomain()
                opt Wykryto spadek ceny (baza lub rabat)
                    Engine->>Discord: sendPriceAlert()
                    Discord-->>Engine: 204 No Content
                end
                Engine->>Sheets: updatePrice() [kolumny E-J, L, M=0]
            else Błąd pobierania / parsowania
                Engine->>Sheets: incrementErrorCount() [kolumna L, M++]
                opt Licznik błędów >= 5
                    Engine->>Discord: sendErrorAlert()
                end
            end
        end
        Engine->>Engine: sleep(500ms)
    end
```

---

## 4. Strategia obsługi błędów i odporności

| Scenariusz błędu | Zachowanie systemu | Rezultat w arkuszu / Discordzie |
|---|---|---|
| **Kod HTTP 403 (Cloudflare/Bot block)** | Próba metod lokalnych (Impit, headless), potem Faza 2 (ScraperAPI, maks. raz dziennie na produkt). Jeśli brak klucza lub brak sukcesu, oznaczany jako `blocked`. | Strona jest pomijana bez nabijania licznika błędów w kolumnie M; licznik `blocked` zwiększony w podsumowaniu konsoli. |
| **ScraperAPI pominięte (produkt był dziś sprawdzony)** | Krok płatny jest omijany, wynik `skipped`. | Bez zmian w arkuszu, bez błędu; podsumowanie: „Pominięte (ScraperAPI już dziś)”. |
| **Błędny lub nieaktualny selektor CSS** | Cheerio nie odnajduje elementu w HTML; bot bierze cenę z JSON-LD / meta tej samej strony (bez ponownego pobierania). Błąd tylko wtedy, gdy nie ma też danych strukturalnych. | `incrementErrorCount`: data w kolumnie L, licznik w kolumnie M rośnie o 1; po 5 błędach alert Discord. |
| **Brak selektora dla produktu i domeny** | Nie jest błędem: cena z JSON-LD / meta / `itemprop`. Błąd („Brak selektora, a strona nie ma ceny w JSON-LD/meta”) tylko gdy strona nie ma danych strukturalnych. | `incrementErrorCount`: data w kolumnie L, licznik w kolumnie M rośnie o 1; po 5 błędach alert Discord. |
| **Błąd autoryzacji Google Sheets** | Przerwanie skryptu z kodem wyjścia `process.exit(1)`. | Zadanie w GitHub Actions kończy się statusem błędu (czerwony krzyżyk). |
| **Brak zmiennej `DISCORD_WEBHOOK_URL`** | Ostrzeżenie w konsoli `console.warn`, pominięcie wysyłki. | Skrypt kontynuuje pracę i aktualizuje arkusz bez wywoływania awarii. |
| **Nietypowy format ceny (spacje, waluty, przecinki)** | `parsePrice` normalizuje tekst do postaci liczbowej Float. | Prawidłowy zapis liczbowy w arkuszu. |

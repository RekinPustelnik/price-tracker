# 💰 Price Tracker

[![Node.js](https://img.shields.io/badge/Node.js-v18%2B-green.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Google Sheets API](https://img.shields.io/badge/Google%20Sheets-API%20v4-blue.svg)](https://developers.google.com/sheets/api)
[![Discord Webhook](https://img.shields.io/badge/Discord-Webhook%20Alerts-5865F2.svg)](https://discord.com)
[![GitHub Actions](https://img.shields.io/badge/Automated-GitHub%20Actions-2088FF.svg)](https://github.com/features/actions)

Bezserwerowy, zautomatyzowany tracker cen produktów ze sklepów internetowych. Działa w 100% za darmo w chmurze (**GitHub Actions**), przechowuje dane w **Google Sheets** i natychmiast wysyła powiadomienia o obniżkach na **Discord**.

---

## ⚡ Główne funkcje

- 🤖 **100% Automatyzacji**: Działa w chmurze bez potrzeby utrzymywania własnego serwera czy włączonego komputera.
- 📊 **Wygodny panel w Google Sheets**: Zarządzaj listą produktów, linkami i progami alertów bezpośrednio w arkuszu kalkulacyjnym.
- 🚨 **Alerty Discord**: Estetyczne powiadomienia w formie embedów ze starą i nową ceną, wyliczoną różnicą kwotową i procentową.
- 🛡️ **Dwufazowy scraping antybotowy**:
  - **Faza 1 (Direct)**: Losowa rotacja realistycznych User-Agentów i nagłówków przeglądarki.
  - **Faza 2 (Proxy Fallback)**: Automatyczne przekierowanie przez **ScraperAPI** w przypadku wykrycia blokad (HTTP 403 / Cloudflare).
- 🔢 **Inteligentny parser cen (`parsePrice`)**: Niezawodnie obsługuje formaty polskie i międzynarodowe (`1 234,56 zł`, `1,234.56`, `239,99 zł.` itp.).
- 🏷️ **Inteligentne kupony i rabaty**: Automatyczna detekcja kodów promocyjnych (np. Zalando, Modivo, Wojas, Answear). Dla rabatów kwotowych z minimalnym zamówieniem (np. Zalando -50 zł od 300 zł) system wylicza rzeczywisty rabat proporcjonalnie przy dobitce koszyka (+10 zł), gdy cena produktu jest poniżej progu.
- 🏆 **Mądre alerty cenowe**: porównanie ceny do zapłaty (z rabatem liczonym od aktualnej ceny bazowej) z poprzednią i z najniższą w historii. Osobne komunikaty: „🏆 Najniższa cena w historii”, „🔁 Ponownie w najniższej cenie” i zwykły „📉 Spadek ceny”. Powracający rabat droższy niż najniższa zapisana cena jest pomijany (strony włączają i wyłączają banery z kodem).
- 📈 **Śledzenie historii**: Automat zapisuje bieżącą cenę, historycznie najniższą cenę oraz dokładny znacznik czasu ostatniej weryfikacji.

---

## 🔄 Jak to działa?

```mermaid
flowchart LR
    A[⏰ GitHub Actions Cron] --> B[📋 Pobierz listę z Google Sheets]
    B --> C[🌐 Pobierz stronę i wyciągnij cenę CSS]
    C --> D{Czy cena spadła?}
    D -- TAK --> E[🔔 Wyślij alert na Discord]
    D -- NIE --> F[💾 Aktualizuj arkusz Sheets]
    E --> F
```

---

## 📚 Pełna dokumentacja

Szczegółowe poradniki i dokumentacja techniczna znajdują się w katalogu `docs/`:

- 🏛️ **[Architektura Systemu](docs/ARCHITECTURE.md)** — Opis modułów, diagramy sekwencji, przepływ danych i obsługa błędów.
- ⚙️ **[Instrukcja Konfiguracji Krok po Kroku](docs/CONFIGURATION.md)** — Konfiguracja Google Cloud Service Account, arkusza, Discorda i GitHub Actions.
- 🔍 **[Przewodnik po Scrapingu i Selektorach CSS](docs/SCRAPING_GUIDE.md)** — Jak dobierać selektory, testować je w DevTools i omijać zabezpieczenia.

---

## 🚀 Szybki start (Konfiguracja w 10 minut)

### 1. Przygotuj arkusz Google Sheets
W arkuszu przygotuj jedną zakładkę o nazwie **`Produkty`**. Selektory sklepów są w kodzie (`src/domains.js`), więc zakładka `Domeny` nie jest już potrzebna (możesz ją usunąć):

#### Zakładka 1: `Produkty` (Monitorowane artykuły)
Nagłówki w wierszu 1 (od A do M):

| A | B | C | D | E | F | G | H | I | J | K | L | M |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **Nazwa** | **URL** | **Selektor Ceny** | **Selektor Rabatu** | **Cena bez rabatu** | **Rabat** | **Cena z rabatem** | **Najniższa bez rabatu** | **Najniższa z rabatem** | **Największy zarejestrowany rabat** | **Alert poniżej** | **Ostatnie sprawdzenie** | **Licznik błędów** |

- **Wypełniasz ręcznie**:
  - **A (Nazwa)** i **B (URL)** — wymagane dla każdego wiersza.
  - **C (Selektor Ceny)** i **D (Selektor Rabatu)** — opcjonalne! Jeśli pozostawisz puste, skrypt użyje selektora sklepu z `src/domains.js`, a gdy go tam nie ma (albo chybi), weźmie cenę z danych strukturalnych strony (JSON-LD, meta, `itemprop="price"`). Wpis w kolumnie C ma pierwszeństwo.
  - **K (Alert poniżej)** — opcjonalna kwota wyzwalająca alert priorytetowy 🚨.
- **Wypełnia automat**:
  - Kolumny **E–J** (aktualne ceny bazowe, rabaty wyliczone kwotowo/procentowo, ceny po rabacie, historia najniższych cen i najlepszy rabat).
  - Kolumny **L–M** (data ostatniego sprawdzenia oraz licznik kolejnych nieudanych prób pobrania).

#### Selektory sklepów: `src/domains.js`
Mapa `domena → { price, discount }` (np. `'modivo.pl': { price: '.price > .price-container > .price-wrapper', discount: '.promotion-badge' }`). Subdomeny są dopasowywane automatycznie (`m.modivo.pl` → `modivo.pl`).

**Kolejność szukania ceny:** 1) selektor z kolumny C arkusza „Produkty”, 2) selektor sklepu z `src/domains.js`, 3) gdy selektora brak albo nic nie znalazł: JSON-LD / meta / `itemprop` z tej samej, już pobranej strony. Sklep z poprawnymi danymi strukturalnymi nie wymaga więc żadnego wpisu: wystarczy wkleić link do arkusza. Jeśli selektor i dane strukturalne różnią się o więcej niż 5%, w logu pojawia się ostrzeżenie „Rozjazd cen” (podpowiedź, że selektor jest przestarzały). Rabaty Zalando, JD Sports i Answear są czytane w kodzie niezależnie od selektora.

**Waluta i kraj.** Część sklepów wybiera walutę wg lokalizacji IP (np. Ann Summers przez Global-e: z serwera w USA pokazuje USD, z Polski PLN). Reguła sklepu może mieć pole `cookie`, wysyłane do sklepu w zwykłym fetch, Impit i przeglądarce headless (nie do ScraperAPI). Dla `annsummers.com` ciasteczko `GlobalE_Data` wymusza Polskę i PLN, więc cena jest taka sama lokalnie i w GitHub Actions. Dodatkowo cena z JSON-LD / meta w walucie innej niż `PRICE_CURRENCY` (domyślnie PLN) kończy się błędem zamiast zapisu obcej waluty jako złotówek.

### 2. Utwórz Google Cloud Service Account
1. Wejdź na [Google Cloud Console](https://console.cloud.google.com/), stwórz projekt i włącz **Google Sheets API**.
2. W **IAM & Admin → Service Accounts** utwórz konto serwisowe i wygeneruj klucz w formacie **JSON**.
3. Udostępnij swój arkusz Google Sheets na adres `client_email` z pobranego pliku JSON z uprawnieniami **Edytor**.

### 3. Skonfiguruj Webhook Discord
W ustawieniach wybranego kanału Discord przejdź do **Integracje → Webhooki → Nowy Webhook** i skopiuj jego URL.

### 4. Dodaj sekrety w repozytorium GitHub
W swoim repozytorium na GitHubie przejdź do **Settings → Secrets and variables → Actions** i dodaj:

| Nazwa sekretu | Opis |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Adres `client_email` z pliku JSON |
| `GOOGLE_PRIVATE_KEY` | Cały klucz prywatny `private_key` (wraz z nagłówkami BEGIN/END) |
| `SPREADSHEET_ID` | Identyfikator arkusza z adresu URL (`/d/<ID>/edit`) |
| `DISCORD_WEBHOOK_URL` | Adres URL webhooka Discord |
| `SCRAPER_API_KEY` | *(Opcjonalnie)* Darmowy klucz z [ScraperAPI](https://www.scraperapi.com/) do omijania blokad |
| `SCRAPER_API_ONCE_PER_DAY` | *(Opcjonalnie)* `0` wyłącza limit „ScraperAPI maks. raz dziennie na produkt” (domyślnie włączony) |
| `PRICE_CURRENCY` | *(Opcjonalnie)* oczekiwana waluta cen z danych strukturalnych (domyślnie `PLN`). Cena w innej walucie (np. USD z lokalizacji IP serwera) jest błędem, a nie zapisem w arkuszu. `any` wyłącza kontrolę |
| `ALERT_DISCOUNT_ABOVE_LOWEST` | *(Opcjonalnie)* `1` przywraca alerty o powracającym rabacie, nawet gdy cena jest wyższa niż najniższa zapisana w historii (domyślnie pomijane) |
| `ANSWEAR_CLUB` | *(Opcjonalnie)* `0` wyłącza doliczanie rabatu Answear Club (stałe 10% od ceny regularnej; domyślnie włączone) |

Po dodaniu sekretów przejdź do zakładki **Actions** w GitHubie i uruchom wybrany workflow (Pełny lub Szybki) ręcznie, używając przycisku *Run workflow*.
*(Automatyczne harmonogramy zostały wyłączone, aby oszczędzać limit minut w GitHub Actions - czytaj FAQ).*

---

## 🔍 Przykładowe selektory CSS dla sklepów

| Sklep | Przykładowy selektor |
|---|---|
| **x-kom.pl** | `.product-price` lub `[data-price]` |
| **morele.net** | `.product-price` |
| **mediaexpert.pl** | `.is-price` |
| **euro.com.pl** | `.product-price .price-normal` |
| **amazon.pl** | `.a-price .a-offscreen` |
| **ceneo.pl** | `.product-offer__price .price` |

> 💡 **Wskazówka:** Przetestuj selektor w konsoli przeglądarki (`F12`):
> ```javascript
> document.querySelector('TWÓJ_SELEKTOR').textContent.trim()
> ```
> Więcej informacji znajdziesz w [Przewodniku po Scrapingu](docs/SCRAPING_GUIDE.md).

> 🧭 **Nie wiesz, jaki selektor wpisać?** Uruchom lokalnie tester bez selektora: `node scripts/test-selector.js "<URL produktu>"`. Pobierze stronę tak jak bot (Impit / przeglądarka) i wypisze kandydatów: cenę z JSON-LD, meta tagi oraz elementy z tekstem wyglądającym jak cena, każdy z gotowym selektorem i liczbą trafień na stronie. Wybrany selektor sprawdź komendą `node scripts/test-selector.js "<URL>" "<selektor>"` (w PowerShellu cudzysłowy wewnątrz selektora zamień na apostrofy, np. `"span[data-e2e='product-price']"`). Aby znaleźć element z konkretnym tekstem (np. kodem rabatowym widocznym na stronie), użyj `node scripts/test-selector.js "<URL>" --find "SANTA15"`: wypisze selektor, fragment HTML i miejsca w skryptach, albo poinformuje, że tekstu nie ma w HTML-u pobieranym przez bota (doładowywany JavaScriptem).

---

## 🛠️ Uruchomienie lokalne

```bash
# 1. Klonowanie i instalacja zależności
git clone https://github.com/twoj-login/price-tracker.git
cd price-tracker
npm install

# 2. Konfiguracja zmiennych środowiskowych
cp .env.example .env
# Edytuj plik .env i wklej swoje klucze

# 3. Uruchomienie sprawdzania cen (kod sam nie czyta .env, więc podaj plik jawnie; Node 20.6+)
node --env-file=.env src/index.js
```

**Tryby pobierania: `local` i `cloud`.** Z domowego IP część sklepów (np. guess.com, gildia.pl, zara.com) przepuszcza emulację przeglądarki lub prawdziwą przeglądarkę, a z chmury (GitHub Actions) blokuje wszystko. Dlatego:

| Tryb | Kiedy | Kolejność metod |
|---|---|---|
| `local` | domyślnie poza CI (twój komputer, Harmonogram zadań) | zwykły fetch → emulacja przeglądarki (Impit) → przeglądarka bez okna (zainstalowany Chrome/Edge, z udawaną aktywnością) → **ScraperAPI dopiero na końcu** (jeśli jest klucz) |
| `cloud` | domyślnie w CI (GitHub Actions) | zwykły fetch → Impit → ScraperAPI (domeny z listy `JS_RENDER_DOMAINS` od razu ScraperAPI z `render=true`) |

Tryb wymusisz zmienną `SCRAPE_MODE=local|cloud` albo flagą `--local` / `--cloud` (np. `node --env-file=.env src/index.js --local`). `BROWSER_FALLBACK=0` wyłącza tylko przeglądarkę headless, a `BROWSER_CHANNEL=chrome|msedge` wskazuje, której użyć. Domena, na której wszystkie metody zawiodły, jest pomijana do końca przebiegu, żeby kolejne produkty nie traciły czasu.

**ScraperAPI maks. raz dziennie na produkt.** ScraperAPI zużywa płatne kredyty (strony z `render=true` 10 za żądanie), więc skrypt sprawdza w arkuszu kolumnę **„Ostatnie sprawdzenie”** (L). Jeśli produkt był już dziś sprawdzony (czas warszawski), a skrypt dochodzi do kroku ScraperAPI, krok jest pomijany (w logu: `⏭ ScraperAPI pominięte`, w podsumowaniu: „Pominięte (ScraperAPI już dziś)”). Darmowe metody (zwykły fetch, Impit, przeglądarka) nie podlegają limitowi. Pominięcie nie zwiększa licznika błędów. Kolumna L jest aktualizowana tylko po udanym sprawdzeniu, więc produkt, którego nie udało się pobrać, może dostać kolejną próbę ScraperAPI przy następnym przebiegu. Pusta lub nierozpoznana data oznacza „ScraperAPI dozwolone”. Limit wyłączysz zmienną `SCRAPER_API_ONCE_PER_DAY=0`.

Testowanie z GitHuba: workflow `🔎 Diagnostyka pobierania (Impit)` sprawdza, czy podane strony przechodzą z runnera Actions (raport na gałęzi `probe-report`).

---

## 📁 Struktura projektu

```
price-tracker/
├── .github/
│   └── workflows/
│       ├── price-check-full.yml  # Obieg pełny (z użyciem ScraperAPI)
│       ├── price-check-fast.yml  # Obieg szybki (bez ScraperAPI, pomija blokady)
│       └── probe-fetch.yml       # Diagnostyka: czy strony przechodzą z runnera GitHub Actions
├── docs/                     # Dokumentacja szczegółowa
│   ├── ARCHITECTURE.md       # Architektura, przepływ danych, moduły
│   ├── CONFIGURATION.md      # Instrukcja konfiguracji usług krok po kroku
│   └── SCRAPING_GUIDE.md     # Poradnik dobierania selektorów CSS i parsera cen
├── src/
│   ├── index.js              # Główny skrypt orkiestrujący
│   ├── scraper.js            # Pobieranie stron (fetch → Impit → headless → ScraperAPI), parser cen i rabatów
│   ├── impit-fetch.js        # Pobieranie z odciskiem TLS/HTTP2 przeglądarki (Impit)
│   ├── browser-fetch.js      # Prawdziwa przeglądarka headless (playwright-core + Chrome/Edge)
│   ├── daily-limit.js        # Limit: ScraperAPI maks. raz dziennie na produkt
│   ├── price-candidates.js   # Podpowiedzi selektora ceny i wyszukiwanie tekstu na stronie
│   ├── sheets.js             # Komunikacja z Google Sheets API v4
│   └── discord.js            # Wysyłanie powiadomień na Discord
├── scripts/
│   ├── test-selector.js      # Tester selektorów, podpowiedzi kandydatów, opcja --find
│   └── probe-fetch.js        # Diagnostyka pobierania (dla probe-fetch.yml)
├── .env.example              # Szablon zmiennych środowiskowych
├── package.json              # Zależności i skrypty npm
└── README.md                 # Główny dokument repozytorium
```

---

## ❓ Najczęstsze pytania (FAQ)

<details>
<summary><b>Jak często skrypt sprawdza ceny?</b></summary>

Domyślnie projekt posiada dwa niezależne obiegi (workflows): **Pełny** i **Szybki**.
Zostały one skonfigurowane do uruchamiania **ręcznego** (z zakładki Actions na GitHubie). Automatyczne harmonogramy (`cron`) zostały wyłączone, aby uniknąć szybkiego wyczerpania 2000 minut miesięcznie dostępnych za darmo dla prywatnych repozytoriów.

Jeśli chcesz je zautomatyzować za darmo:
1. **GitHub Self-Hosted Runner**: Skonfiguruj własny komputer jako runner dla GitHuba (brak limitu minut).
2. **Oracle Cloud VPS**: Wrzuć kod na darmowy serwer (Always Free) i użyj systemowego `crona`.
3. **Publiczne repozytorium**: Zmień widoczność repo na Publiczną (GitHub znosi wtedy limit 2000 minut dla Actions), po czym przywróć konfigurację `schedule` w plikach YAML.
</details>

<details>
<summary><b>Jak dodać własny, jednorazowy kod rabatowy z e-maila?</b></summary>

Projekt wspiera wprowadzanie prywatnych kodów rabatowych (np. kod zniżkowy -15% dla Zalando, który masz na skrzynce mailowej). Aby to zrobić:
1. Otwórz plik `src/index.js` w repozytorium.
2. Na samej górze znajdź zmienną `ZALANDO_CUSTOM_PROMO` (lub analogiczną dla innych sklepów).
3. Podmień wartość `percent` (np. na `15`) oraz wpisz swój kod w polu `code`. Zaktualizuj też `expiryDate`.
Skrypt sam wykryje, czy podany kod daje lepszą cenę niż ewentualna wyprzedaż dostępna publicznie na stronie, oraz (w przypadku Zalando) upewni się, że produkt jest sprzedawany przez samo Zalando, a nie partnera zewnętrznego. Po zużyciu jednorazowego kodu w sklepie, pamiętaj aby zmienić z powrotem `percent: 0`!
</details>

<details>
<summary><b>Co zrobić, gdy cena zwraca błąd lub null?</b></summary>

Upewnij się, że strona nie renderuje ceny dynamicznie przez JavaScript po załadowaniu szkieletu HTML. Jeśli sklep blokuje ruch kodem 403 (Cloudflare), dodaj darmowy klucz `SCRAPER_API_KEY`.
</details>

<details>
<summary><b>Czy korzystanie z GitHub Actions jest płatne?</b></summary>

Dla publicznych repozytoriów GitHub Actions są **w 100% darmowe i nielimitowane**. Dla prywatnych repozytoriów otrzymujesz 2000 darmowych minut miesięcznie (skrypt uruchamiany dwa razy dziennie zużywa jedynie kilkadziesiąt minut w miesiącu).
</details>

---

## 📄 Licencja

Projekt jest udostępniany na licencji MIT. Szczegóły w pliku LICENSE (o ile dodany).

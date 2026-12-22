// =============================================================================
// daily-limit.js — ScraperAPI maks. raz dziennie na produkt
//
// Kolumna „Ostatnie sprawdzenie” (L) w arkuszu jest zapisywana po każdym udanym sprawdzeniu.
// Jeśli produkt był dziś już sprawdzony, a skrypt dochodzi do kroku ScraperAPI (płatne kredyty),
// ten krok jest pomijany. Darmowe metody (zwykły fetch, Impit, przeglądarka) działają bez zmian.
// =============================================================================

const TIMEZONE = 'Europe/Warsaw';

/** Dzisiejsza data w Warszawie jako RRRR-MM-DD. */
export function warsawToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function toIso(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Wyciąga datę (RRRR-MM-DD) z tekstu komórki, np. "22.12.2026, 11:15:30", "22.12.2026 11:15",
 * "2026-12-22 11:15:30". Zapis z ukośnikami ("12/22/2026") jest akceptowany tylko wtedy,
 * gdy da się jednoznacznie odróżnić dzień od miesiąca. Nierozpoznany tekst → null.
 */
export function parseSheetDate(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;

  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return toIso(m[1], m[2], m[3]);

  m = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (m) return toIso(m[3], m[2], m[1]);

  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    if (first > 12 && second <= 12) return toIso(m[3], m[2], m[1]); // d/m/Y
    if (second > 12 && first <= 12) return toIso(m[3], m[1], m[2]); // m/d/Y
    return null;
  }

  return null;
}

/** Czy komórka „Ostatnie sprawdzenie” wskazuje na dzisiejszy dzień (czas warszawski)? */
export function wasCheckedToday(lastCheck, now = new Date()) {
  const date = parseSheetDate(lastCheck);
  return date !== null && date === warsawToday(now);
}

/** Limit można wyłączyć: SCRAPER_API_ONCE_PER_DAY=0 (np. do testów klucza). */
export function dailyLimitEnabled(env = process.env) {
  return String(env.SCRAPER_API_ONCE_PER_DAY ?? '1').trim() !== '0';
}

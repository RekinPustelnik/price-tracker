import assert from 'node:assert/strict';
import { parseSheetDate, wasCheckedToday, warsawToday, dailyLimitEnabled } from '../src/daily-limit.js';

console.log('Uruchamianie testów limitu dziennego ScraperAPI...');

// warsawToday: strefa Europe/Warsaw (zimą UTC+1), także tuż po północy czasu lokalnego
assert.equal(warsawToday(new Date('2026-12-22T10:15:00Z')), '2026-12-22');
assert.equal(warsawToday(new Date('2026-12-21T23:30:00Z')), '2026-12-22', '00:30 w Warszawie to już następny dzień');
assert.equal(warsawToday(new Date('2026-12-22T22:59:00Z')), '2026-12-22');

// parseSheetDate: format zapisywany przez updatePrice i warianty z arkusza
assert.equal(parseSheetDate('22.12.2026, 11:15:30'), '2026-12-22');
assert.equal(parseSheetDate('22.12.2026 11:15:30'), '2026-12-22');
assert.equal(parseSheetDate('2.1.2026'), '2026-01-02');
assert.equal(parseSheetDate('2026-12-22 11:15:30'), '2026-12-22');
assert.equal(parseSheetDate('22/12/2026 11:15'), '2026-12-22');
assert.equal(parseSheetDate('12/22/2026 11:15'), '2026-12-22');
assert.equal(parseSheetDate('03/04/2026'), null, 'niejednoznaczny zapis z ukośnikami → null');
for (const bad of ['', '   ', null, undefined, 'wczoraj', '32.13.2026', '0.0.2026']) {
  assert.equal(parseSheetDate(bad), null, `powinno być null dla ${JSON.stringify(bad)}`);
}

// wasCheckedToday
const now = new Date('2026-12-22T10:15:00Z');
assert.equal(wasCheckedToday('22.12.2026, 08:00:00', now), true);
assert.equal(wasCheckedToday('21.12.2026, 23:59:59', now), false);
assert.equal(wasCheckedToday('', now), false, 'brak daty = ScraperAPI dozwolone');
assert.equal(wasCheckedToday('nie data', now), false, 'nierozpoznany tekst = ScraperAPI dozwolone');
assert.equal(wasCheckedToday('22.12.2026, 00:05:00', new Date('2026-12-21T23:30:00Z')), true, 'północ czasu warszawskiego');

// dailyLimitEnabled
assert.equal(dailyLimitEnabled({}), true);
assert.equal(dailyLimitEnabled({ SCRAPER_API_ONCE_PER_DAY: '1' }), true);
assert.equal(dailyLimitEnabled({ SCRAPER_API_ONCE_PER_DAY: '0' }), false);

console.log('✅ Testy limitu dziennego zakończone sukcesem!');

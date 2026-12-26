// =============================================================================
// price-candidates.js — podpowiedzi selektora ceny (do scripts/test-selector.js)
//
// Przeszukuje stronę i zwraca: ceny z JSON-LD (offers.price), meta tagi z ceną oraz elementy, których
// cały tekst wygląda jak cena (np. "369,00 zł"), razem z gotowym selektorem CSS i liczbą trafień na stronie.
// =============================================================================

const PRICE_TEXT = /^\s*(?:od\s+)?\d[\d\s.\u00a0]*(?:[.,]\d{1,2})?\s*(?:zł|PLN)\s*$/i;
const USEFUL_DATA_ATTR = /^(data-(?:e2e|testid|test|qa|price|automation|cy|role)[\w-]*|itemprop)$/i;

function cssEscape(value) {
  return value.replace(/([^\w-])/g, '\\$1');
}

/** Selektor CSS opisujący element: tag + #id / klasy / atrybuty testowe (itemprop, data-e2e, data-testid...). */
export function selectorFor($, el) {
  const node = $(el);
  let sel = el.tagName.toLowerCase();

  const id = node.attr('id');
  if (id && !/\d{4,}/.test(id)) return `${sel}#${cssEscape(id)}`;

  for (const [name, value] of Object.entries(el.attribs ?? {})) {
    if (USEFUL_DATA_ATTR.test(name)) sel += value ? `[${name}="${value.replace(/"/g, '\\"')}"]` : `[${name}]`;
  }

  const classes = (node.attr('class') ?? '')
    .split(/\s+/)
    .filter((c) => c && c.length <= 40 && !/\d{5,}/.test(c)) // pomijamy klasy generowane (css-1a2b3c...)
    .slice(0, 3);
  if (classes.length) sel += classes.map((c) => `.${cssEscape(c)}`).join('');
  return sel;
}

function jsonLdPrices($) {
  const found = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    let data;
    try {
      data = JSON.parse($(el).text());
    } catch {
      return;
    }
    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (Array.isArray(node)) stack.push(...node);
      else if (node && typeof node === 'object') {
        if (node.price !== undefined && (node['@type'] === 'Offer' || node.priceCurrency)) {
          found.push(`offers.price = ${node.price} ${node.priceCurrency ?? ''}`.trim());
        }
        stack.push(...Object.values(node));
      }
    }
  });
  return [...new Set(found)].slice(0, 5);
}

/**
 * @param {import('cheerio').CheerioAPI} $
 * @returns {{ jsonLd: string[], meta: string[], elements: {selector: string, text: string, matches: number}[] }}
 */
export function findPriceCandidates($, limit = 15) {
  const meta = [];
  $('meta[property*="price" i], meta[name*="price" i], meta[itemprop*="price" i]').each((_, el) => {
    const key = el.attribs.property ?? el.attribs.name ?? el.attribs.itemprop;
    meta.push(`meta[${el.attribs.property ? 'property' : el.attribs.name ? 'name' : 'itemprop'}="${key}"]  →  content="${el.attribs.content ?? ''}"`);
  });

  const bySelector = new Map();
  $('body *').each((_, el) => {
    if (['script', 'style', 'noscript'].includes(el.tagName)) return;
    const node = $(el);
    if (node.children().length > 0) return; // tylko elementy z samym tekstem
    const text = node.text().replace(/\s+/g, ' ').trim();
    if (!PRICE_TEXT.test(text)) return;
    const selector = selectorFor($, el);
    if (!bySelector.has(selector)) {
      let matches = 0;
      try {
        matches = $(selector).length;
      } catch {
        matches = 0;
      }
      bySelector.set(selector, { selector, text, matches });
    }
  });

  return {
    jsonLd: jsonLdPrices($),
    meta: [...new Set(meta)].slice(0, 6),
    elements: [...bySelector.values()].slice(0, limit),
  };
}

export function printPriceCandidates(candidates, log = console.log) {
  log('\n--- Kandydaci na selektor ceny ---');
  if (candidates.jsonLd.length) {
    log('JSON-LD (schema.org):');
    candidates.jsonLd.forEach((c) => log(`  ${c}`));
  }
  if (candidates.meta.length) {
    log('Meta tagi:');
    candidates.meta.forEach((c) => log(`  ${c}`));
  }
  if (candidates.elements.length) {
    log('Elementy z tekstem wyglądającym jak cena (selektor | tekst | ile elementów pasuje na stronie):');
    candidates.elements.forEach((c) => log(`  ${c.selector}   |   "${c.text}"   |   ${c.matches}`));
    log('Wybierz selektor, który pasuje do 1 elementu (albo takiego, którego pierwszy wynik to właściwa cena), i przetestuj go:');
    log('   node scripts/test-selector.js "<URL>" "<selektor>"');
  } else if (!candidates.jsonLd.length && !candidates.meta.length) {
    log('  (nic nie znaleziono — cena może być doładowywana przez JavaScript)');
  }
}

function clipText(text, max) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * Szuka podanego tekstu (np. kodu rabatowego "SANTA15") na stronie: w elementach DOM
 * (z gotowym selektorem i fragmentem HTML) oraz w skryptach / JSON-ie osadzonym w stronie.
 *
 * @param {import('cheerio').CheerioAPI} $
 * @param {string} html surowy HTML strony
 * @param {string} needle szukany tekst (wielkość liter bez znaczenia)
 */
export function findTextOnPage($, html, needle, limit = 8) {
  const lower = needle.toLowerCase();
  const elements = [];
  $('body *').each((_, el) => {
    if (['script', 'style', 'noscript'].includes(el.tagName)) return;
    const node = $(el);
    // tylko najgłębsze elementy, które zawierają szukany tekst
    const deeper = node.children().toArray().some((child) => $(child).text().toLowerCase().includes(lower));
    if (deeper || !node.text().toLowerCase().includes(lower)) return;
    const parent = node.parent();
    elements.push({
      selector: selectorFor($, el),
      text: clipText(node.text(), 120),
      html: clipText($.html(el) ?? '', 300),
      parentSelector: parent.length && parent[0].tagName ? selectorFor($, parent[0]) : '',
    });
  });

  const inScripts = [];
  $('script').each((_, el) => {
    const code = $(el).html() ?? '';
    const idx = code.toLowerCase().indexOf(lower);
    if (idx >= 0) inScripts.push(clipText(code.slice(Math.max(0, idx - 150), idx + needle.length + 150), 320));
  });

  return {
    inDom: elements.slice(0, limit),
    inScripts: inScripts.slice(0, 3),
    totalInHtml: html.toLowerCase().split(lower).length - 1,
  };
}

export function printTextMatches(found, needle, log = console.log) {
  log(`\n--- Szukanie tekstu "${needle}" na stronie ---`);
  log(`Wystąpień w pobranym HTML: ${found.totalInHtml}`);
  if (found.totalInHtml === 0) {
    log('Nie ma go w HTML, który dostaje bot — element jest doładowywany przez JavaScript (wtedy potrzebna jest przeglądarka headless).');
    return;
  }
  if (found.inDom.length) {
    log('W elementach strony:');
    found.inDom.forEach((m) => {
      log(`  selektor: ${m.selector}   (rodzic: ${m.parentSelector || '-'})`);
      log(`  tekst:    "${m.text}"`);
      log(`  HTML:     ${m.html}`);
    });
  }
  if (found.inScripts.length) {
    log('W skryptach / JSON-ie osadzonym w stronie:');
    found.inScripts.forEach((s) => log(`  …${s}…`));
  }
}

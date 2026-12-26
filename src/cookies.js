// =============================================================================
// cookies.js — drobne narzędzia do nagłówka Cookie ("a=b; c=d"), używane przy wymuszaniu kraju/waluty sklepu
// (np. Global-e w annsummers.com) w zwykłym fetch, Impit i przeglądarce headless.
// =============================================================================

/** "a=b; c=d%20e" → [{ name: 'a', value: 'b' }, { name: 'c', value: 'd%20e' }] (wartości bez dekodowania). */
export function parseCookieHeader(header) {
  return String(header ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=');
      return eq > 0 ? { name: part.slice(0, eq).trim(), value: part.slice(eq + 1).trim() } : null;
    })
    .filter(Boolean);
}

/** Łączy nagłówki Cookie; przy tej samej nazwie wygrywa późniejszy argument. */
export function mergeCookieHeaders(...headers) {
  const merged = new Map();
  for (const header of headers) {
    for (const { name, value } of parseCookieHeader(header)) merged.set(name, value);
  }
  return [...merged].map(([name, value]) => `${name}=${value}`).join('; ');
}

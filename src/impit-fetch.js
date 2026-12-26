// =============================================================================
// impit-fetch.js — fetch z emulacją przeglądarki (TLS/HTTP2 fingerprint Chrome/Firefox)
//
// Zwykły fetch z Node.js ma "odcisk" TLS, który Akamai/Cloudflare rozpoznają jako bota.
// Impit udaje prawdziwą przeglądarkę, więc z domowego IP często przechodzi tam, gdzie zwykły
// fetch dostaje 403. Zwraca obiekt zgodny z fetch (ok, status, statusText, text()),
// więc można go podać jako `fetchImpl` do scrapera. Profile (chrome/firefox) rotują między
// kolejnymi wywołaniami, a ciasteczka sesyjne (np. Akamai) są trzymane w cookie jar.
// =============================================================================

import { Impit } from 'impit';
import { mergeCookieHeaders } from './cookies.js';

const TIMEOUT_MS = 45_000;
const BROWSER_PROFILES = ['chrome', 'firefox'];
const ACCEPT_LANGUAGE = 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7';

/**
 * Prosty cookie jar per domena, zgodny z Impit.
 * Trzyma ciasteczka sesyjne Akamai osobno dla każdego profilu przeglądarki.
 */
export function createCookieJar() {
  const store = new Map();

  const matchesDomain = (hostname, cookieDomain) =>
    hostname === cookieDomain || hostname.endsWith('.' + cookieDomain);

  return {
    setCookie(rawCookie, url) {
      if (!rawCookie || !url) return;
      let host;
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return;
      }

      const segments = rawCookie.split(';').map((s) => s.trim()).filter(Boolean);
      const eqIdx = segments[0]?.indexOf('=') ?? -1;
      if (eqIdx <= 0) return;

      const name = segments[0].slice(0, eqIdx).trim();
      const value = segments[0].slice(eqIdx + 1).trim();

      let domain = host;
      let expired = value === '';
      for (const attr of segments.slice(1)) {
        const [rawKey, ...rawVal] = attr.split('=');
        const key = rawKey.toLowerCase();
        const attrVal = rawVal.join('=').trim();
        if (key === 'domain' && attrVal) {
          const cleanDomain = attrVal.replace(/^\./, '').toLowerCase();
          if (matchesDomain(host, cleanDomain)) domain = cleanDomain;
        } else if (key === 'max-age' && Number(attrVal) <= 0) {
          expired = true;
        }
      }

      if (!store.has(domain)) store.set(domain, new Map());
      if (expired) store.get(domain).delete(name);
      else store.get(domain).set(name, value);
    },

    getCookieString(url) {
      let host;
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return '';
      }

      const pairs = [];
      for (const [domain, cookies] of store.entries()) {
        if (matchesDomain(host, domain)) {
          for (const [name, value] of cookies.entries()) pairs.push(`${name}=${value}`);
        }
      }
      return pairs.join('; ');
    },
  };
}

/**
 * @param {{ browsers?: string[] }} [options]
 * @returns {(url: string, init?: { headers?: Record<string, string> }) => Promise<Response>}
 */
export function createImpitFetch({ browsers = BROWSER_PROFILES } = {}) {
  const clients = new Map();
  let calls = 0;

  function getClient(profile) {
    if (clients.has(profile)) return clients.get(profile);
    let client;
    try {
      const cookieJar = createCookieJar();
      const impit = new Impit({ browser: profile, cookieJar, timeout: TIMEOUT_MS, followRedirects: true });
      client = { cookieJar, fetch: (url, init) => impit.fetch(url, init) };
    } catch {
      // Natywne bindingi Impit niedostępne — zwykły fetch (częściej blokowany).
      client = {
        cookieJar: null,
        fetch: (url, init) => globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow' }),
      };
    }
    clients.set(profile, client);
    return client;
  }

  return async function impitFetch(url, init = {}) {
    const profile = browsers[calls++ % browsers.length];
    const client = getClient(profile);

    // Pierwsze wejście na stronę główną daje ciasteczka sesyjne (Akamai), bez których deep-linki bywają blokowane.
    if (client.cookieJar && !client.cookieJar.getCookieString(url)) {
      try {
        await client.fetch(new URL(url).origin + '/', { headers: { 'Accept-Language': ACCEPT_LANGUAGE } });
      } catch {
        // best effort
      }
    }
    // Własny nagłówek Cookie (np. wymuszenie kraju) nie może wyrzucić ciasteczek sesyjnych z jara: scalamy je.
    let headers = init.headers;
    const custom = headers?.Cookie ?? headers?.cookie;
    if (custom) {
      const { cookie: _lower, ...rest } = headers;
      headers = { ...rest, Cookie: mergeCookieHeaders(client.cookieJar?.getCookieString(url) ?? '', custom) };
    }
    return client.fetch(url, { headers });
  };
}

let shared = null;
/** Współdzielony klient na cały przebieg (jedna sesja/cookie jar per domena). */
export function getImpitFetch() {
  shared ??= createImpitFetch();
  return shared;
}

'use client';
import { useEffect } from 'react';

/**
 * Contador de visitas do site, sem cookies e sem identificar ninguém:
 *  - "visit" na 1ª página da sessão (sessionStorage), "pageview" em toda página;
 *  - clique em "Teste grátis" conta como signup_click e leva a origem para o cadastro (?origem=).
 * A origem é a utm_source/origem do link ou o site de onde a pessoa veio (Google, Instagram…).
 */
const KEY_SRC = 'df-origem';
const KEY_VISIT = 'df-visita';

function send(kind: 'visit' | 'pageview' | 'signup_click', extra: { utm?: string; ref?: string } = {}) {
  try {
    const body = JSON.stringify({ kind, path: window.location.pathname, ...extra });
    const blob = new Blob([body], { type: 'application/json' });
    if (!navigator.sendBeacon?.('/api/public/site-event', blob)) {
      fetch('/api/public/site-event', { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, keepalive: true }).catch(() => undefined);
    }
  } catch { /* nunca atrapalhar a página */ }
}

export function SiteBeacon() {
  useEffect(() => {
    let utm = '', ref = '';
    try {
      const q = new URLSearchParams(window.location.search);
      utm = q.get('utm_source') || q.get('origem') || '';
      const ind = (q.get('indicacao') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      if (ind) { sessionStorage.setItem('df-indicacao', ind); if (!utm) utm = 'indicacao'; }
      ref = document.referrer || '';
      const saved = sessionStorage.getItem(KEY_SRC);
      if (!saved) sessionStorage.setItem(KEY_SRC, JSON.stringify({ utm, ref }));
      else ({ utm, ref } = JSON.parse(saved));
      if (!sessionStorage.getItem(KEY_VISIT)) { sessionStorage.setItem(KEY_VISIT, '1'); send('visit', { utm, ref }); }
    } catch { send('visit', { utm, ref }); }
    send('pageview', { utm, ref });

    // Links para o cadastro: contam o clique e levam a origem junto.
    const label = (() => {
      try {
        if (utm) return utm;
        const h = ref ? new URL(ref).hostname.replace(/^www\./, '') : '';
        return h && !h.endsWith('distribuiflow.tech') ? h : 'site';
      } catch { return 'site'; }
    })();
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a') as HTMLAnchorElement | null;
      if (!a || !/\/cadastro(\?|$)/.test(a.href)) return;
      try {
        const u = new URL(a.href);
        if (!u.searchParams.get('origem')) u.searchParams.set('origem', label.slice(0, 40));
        const ind = (() => { try { return sessionStorage.getItem('df-indicacao') || ''; } catch { return ''; } })();
        if (ind && !u.searchParams.get('indicacao')) u.searchParams.set('indicacao', ind);
        a.href = u.toString();
      } catch { /* segue o link normal */ }
      send('signup_click', { utm, ref });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
  return null;
}

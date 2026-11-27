// ==UserScript==
// @name         WhatsApp PDF-Helfer
// @namespace    wapdf-helper
// @version      1.0.3
// @description  Übernimmt PDFs von freigegebenen Seiten und legt sie im geöffneten WhatsApp-Web-Chat in die Sendevorschau. Gesendet wird nie automatisch.
// @match        https://web.whatsapp.com/*
// @match        https://whatsapp-pdf-browser-test-c271126.eissele.chatgpt.site/*
// @match        https://christianeissele.github.io/*
// @match        http://127.0.0.1/*
// @match        http://localhost/*
// @run-at       document-start
// @grant        GM.setValue
// @grant        GM.getValue
// @grant        GM.deleteValue
// @grant        GM.closeTab
// @grant        window.close
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const VERSION = '1.0.3';
  const STORE_KEY = 'wapdf-job';
  const HANDOFF_KEY = 'wapdf-last-handoff'; // Zeitpunkt des letzten Knopfdrucks
  const WHATSAPP_ORIGIN = 'https://web.whatsapp.com';
  // Seiten, die PDF-Aufträge übergeben dürfen (inkl. Port). Jede neue Domain zusätzlich oben als @match
  // eintragen – dort OHNE Port, denn Match-Muster dürfen laut Norm keinen Port enthalten.
  const ALLOWED_SITES = [
    'https://whatsapp-pdf-browser-test-c271126.eissele.chatgpt.site',
    'https://christianeissele.github.io',
    'http://127.0.0.1:3217',
    'http://localhost:3217',
  ];
  const MAX_JOB_AGE_MS = 2 * 60 * 1000;
  const MAX_FILES = 10;
  const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

  // Ursprüngliche Adresse des Tabs. WhatsApp schreibt sie nach dem Laden auf "/" um,
  // der Navigationseintrag behält aber die Original-URL.
  const START_HREF = (() => {
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav && nav.name) return nav.name;
    } catch (_) { /* ignorieren */ }
    return location.href;
  })();

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitFor(check, timeoutMs, intervalMs = 250) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        const value = await check();
        if (value) return value;
      } catch (_) { /* weiter versuchen */ }
      await sleep(intervalMs);
    }
    return null;
  }

  function validateJob(job) {
    if (!job || typeof job !== 'object') return null;
    if (typeof job.id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(job.id)) return null;
    if (typeof job.phone !== 'string' || !/^\d{6,20}$/.test(job.phone)) return null;
    if (!Array.isArray(job.files) || job.files.length < 1 || job.files.length > MAX_FILES) return null;
    let total = 0;
    const files = [];
    for (const f of job.files) {
      if (!f || typeof f.name !== 'string' || typeof f.data !== 'string') return null;
      if (f.type !== 'application/pdf') return null;
      const name = f.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'dokument.pdf';
      total += Math.floor((f.data.length * 3) / 4);
      files.push({ name, type: 'application/pdf', data: f.data });
    }
    if (total > MAX_TOTAL_BYTES) return null;
    return { id: job.id, phone: job.phone, createdAt: Number(job.createdAt) || 0, files };
  }

  // ---------------------------------------------------------------------------
  // Teil 1: auf der freigegebenen Seite. Nimmt den Auftrag vom grünen Knopf an
  // und legt ihn im Speicher des Userscripts ab (für WhatsApp Web lesbar).
  // ---------------------------------------------------------------------------
  function runOnSite() {
    const post = (msg) =>
      window.postMessage(Object.assign({ source: 'wapdf-helper', version: VERSION }, msg), location.origin);

    window.addEventListener('message', async (event) => {
      // Nur Nachrichten derselben Seite. Bewusst kein event.source-Vergleich: In der
      // abgeschotteten Skript-Umgebung von Safari ist "window" ein anderes Objekt.
      if (event.origin !== location.origin) return;
      const msg = event.data;
      if (!msg || msg.source !== 'wapdf-page') return;
      if (msg.type === 'ping') {
        post({ type: 'ready' });
        return;
      }
      if (msg.type !== 'job') return;
      const job = validateJob(msg.job);
      if (!job) {
        post({ type: 'error', message: 'Auftrag ungültig (nur PDF, höchstens 10 Dateien und 20 MB).' });
        return;
      }
      job.createdAt = Date.now();
      job.site = location.origin;
      try {
        await GM.setValue(STORE_KEY, JSON.stringify(job));
        await GM.setValue(HANDOFF_KEY, Date.now());
        post({ type: 'stored', id: job.id, files: job.files.length });
      } catch (e) {
        post({ type: 'error', message: 'Speichern fehlgeschlagen: ' + (e && e.message) });
      }
    });

    const announce = () => {
      document.documentElement.dataset.wapdfHelper = VERSION;
      post({ type: 'ready' });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announce, { once: true });
    else announce();
  }

  // ---------------------------------------------------------------------------
  // Teil 2: in WhatsApp Web. Holt den Auftrag, wartet auf den Chat und legt die
  // PDFs in die Sendevorschau. Der Senden-Knopf wird nie betätigt.
  // ---------------------------------------------------------------------------
  function toast(text, kind) {
    const show = () => {
      let el = document.getElementById('wapdf-toast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'wapdf-toast';
        el.setAttribute('role', 'status');
        el.style.cssText =
          'position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);max-width:560px;' +
          'padding:10px 16px;border-radius:8px;font:14px/1.4 -apple-system,Segoe UI,sans-serif;' +
          'box-shadow:0 4px 16px rgba(0,0,0,.25);color:#fff';
        document.body.appendChild(el);
      }
      el.style.background = kind === 'error' ? '#b3261e' : '#176c3b';
      el.textContent = 'PDF-Helfer: ' + text;
      clearTimeout(el.wapdfTimer);
      el.wapdfTimer = setTimeout(() => el.remove(), kind === 'error' ? 15000 : 8000);
    };
    if (document.body) show();
    else document.addEventListener('DOMContentLoaded', show, { once: true });
  }

  function b64ToFile(f) {
    const bin = atob(f.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], f.name, { type: f.type });
  }

  const composeBox = () => document.querySelector('footer [contenteditable="true"]');

  // Die Anhangvorschau bringt ein eigenes Beschriftungsfeld mit und legt sich über das normale
  // Eingabefeld (das im DOM bleibt). Gemessen wird als Vorher-nachher-Vergleich, damit
  // Platzhalter, Suchfeld usw. (in Safari anders aufgebaut als in Chrome) nicht stören.
  function uiState() {
    const box = composeBox();
    const editables = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(
      (el) => el !== box && el.offsetParent !== null
    ).length;
    let covered = false;
    if (box) {
      const r = box.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      covered = !!top && !top.closest('footer'); // verdeckt von etwas außerhalb der Fußzeile
    }
    return { editables, covered };
  }

  function previewOpened(before) {
    const now = uiState();
    return now.editables > before.editables || (now.covered && !before.covered);
  }

  function transferOf(files) {
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    return dt;
  }

  async function attachViaPaste(files, before) {
    const box = composeBox();
    if (!box) return null;
    box.focus();
    box.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: transferOf(files), bubbles: true, cancelable: true })
    );
    return waitFor(() => previewOpened(before), 8000);
  }

  async function attachViaDrop(files, before) {
    if (previewOpened(before)) return true; // Vorschau kam verspätet, nichts doppelt anhängen.
    const box = composeBox();
    const target = document.querySelector('#main') || (box && box.closest('footer'));
    if (!target) return null;
    const dt = transferOf(files);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      await sleep(150);
    }
    return waitFor(() => previewOpened(before), 8000);
  }

  async function runOnWhatsApp() {
    let url;
    try {
      url = new URL(START_HREF);
    } catch (_) {
      return;
    }
    const jobId = url.searchParams.get('wapdf');
    if (!jobId) return; // Nur Tabs, die vom grünen Knopf geöffnet wurden.

    const job = await waitFor(async () => {
      const raw = await GM.getValue(STORE_KEY, null);
      if (!raw) return null;
      const parsed = validateJob(JSON.parse(raw));
      return parsed && parsed.id === jobId ? parsed : null;
    }, 20000, 400);

    if (!job) {
      toast('Kein passender PDF-Auftrag gefunden. Bitte den Knopf auf der Seite erneut drücken.', 'error');
      return;
    }
    await GM.deleteValue(STORE_KEY); // Jeder Auftrag wird nur einmal verwendet.

    if (Date.now() - job.createdAt > MAX_JOB_AGE_MS) {
      toast('Der PDF-Auftrag ist abgelaufen. Bitte den Knopf erneut drücken.', 'error');
      return;
    }
    if (url.searchParams.get('phone') !== job.phone) {
      toast('Der geöffnete Chat passt nicht zum Auftrag.', 'error');
      return;
    }

    toast(`Warte auf den Chat … (${job.files.length} PDF)`);
    const box = await waitFor(composeBox, 60000, 300);
    if (!box) {
      toast('Der Chat wurde nicht geöffnet. Ist WhatsApp Web angemeldet?', 'error');
      return;
    }
    await sleep(800);

    const files = job.files.map(b64ToFile);
    const before = uiState();
    const ok = (await attachViaPaste(files, before)) || (await attachViaDrop(files, before));
    if (ok) toast(`${files.length} PDF in der Vorschau. Bitte prüfen und selbst senden.`);
    else toast('Die PDFs konnten nicht angehängt werden.', 'error');
  }

  // Übernimmt ein neues WhatsApp-Fenster, schickt WhatsApp das alte auf "/inactive".
  // Wurde gerade der grüne Knopf gedrückt, schließt sich dieses alte Fenster selbst,
  // damit immer nur ein WhatsApp-Fenster offen bleibt. Sonst wird nie etwas geschlossen.
  function closeWhenReplaced() {
    let closing = false;
    const check = async () => {
      if (closing || !location.pathname.startsWith('/inactive')) return;
      const last = Number(await GM.getValue(HANDOFF_KEY, 0));
      if (!last || Date.now() - last > MAX_JOB_AGE_MS) return;
      closing = true;
      if (typeof GM.closeTab === 'function') await GM.closeTab(); // Userscripts (Safari)
      else window.close(); // Tampermonkey mit @grant window.close
    };
    check();
    setInterval(check, 1500);
  }

  if (location.origin === WHATSAPP_ORIGIN) {
    closeWhenReplaced();
    runOnWhatsApp();
  }
  else if (ALLOWED_SITES.includes(location.origin)) runOnSite();
})();

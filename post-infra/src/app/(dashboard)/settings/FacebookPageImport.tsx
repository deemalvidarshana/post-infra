'use client';

import { useEffect, useRef, useState } from 'react';
import { FacebookImportError, getConnectedIds, listManagedPages } from './facebook-import-graph';
import type { ImportableFacebookPage } from './facebook-import-graph';

const MAX_SELECTION = 20;

export default function FacebookPageImport() {
  const [token, setToken] = useState('');
  const [pages, setPages] = useState<ImportableFacebookPage[] | null>(null);
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'fetch' | 'connect' | null>(null);
  const [notice, setNotice] = useState('');
  const transientTokens = useRef(new Map<string, string>());
  const operation = useRef<AbortController | null>(null);

  useEffect(() => () => { operation.current?.abort(); transientTokens.current.clear(); }, []);

  function clearResults() {
    transientTokens.current.clear();
    setPages(null); setExisting(new Set()); setSelected(new Set()); setFailures(new Set()); setNotice('');
  }

  async function loadPages() {
    const submitted = token.trim();
    if (operation.current || !submitted) return;
    if (submitted.length > 4096 || /\s/.test(submitted)) {
      setNotice('Paste one Meta User Access Token without spaces.');
      return;
    }
    clearResults();
    const controller = new AbortController(); operation.current = controller; setBusy('fetch');
    const timeout = window.setTimeout(() => controller.abort(), 45000);
    try {
      const list = await listManagedPages(submitted, controller.signal);
      const connected = await getConnectedIds(controller.signal);
      if (controller.signal.aborted) return;
      transientTokens.current = list.tokens;
      setPages(list.pages); setExisting(connected); setToken('');
      setNotice(list.pages.length ? 'Choose the Pages you want to connect.'
        : 'Meta returned no Pages. Check the account, pages_show_list permission, and Page access.');
    } catch (error) {
      if (operation.current === controller) setNotice(error instanceof FacebookImportError ? error.message
        : controller.signal.aborted ? 'Loading timed out. Nothing was connected.' : 'Could not load Pages. Check the connection and try again.');
    } finally {
      window.clearTimeout(timeout);
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  }

  async function connectSelected() {
    if (operation.current || !pages || !selected.size) return;
    const targets = pages.filter(page => selected.has(page.id) && !existing.has(page.id) && transientTokens.current.has(page.id));
    if (!targets.length) return;
    const controller = new AbortController(); operation.current = controller; setBusy('connect'); setNotice('');
    let added = 0, skipped = 0;
    const failed = new Set<string>();
    try {
      // Check again at the time of import, and never deliberately update an existing connection.
      const connected = await getConnectedIds(controller.signal);
      for (const page of targets) {
        if (controller.signal.aborted) return;
        if (connected.has(page.id)) { skipped++; transientTokens.current.delete(page.id); continue; }
        const pageToken = transientTokens.current.get(page.id);
        if (!pageToken) { failed.add(page.id); continue; }
        try {
          const response = await fetch('/api/smapi/Pages/facebook/connect', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, cache: 'no-store', signal: controller.signal,
            body: JSON.stringify({ userId: page.id, pageId: page.id, pageName: page.name, accessToken: pageToken }) });
          const result: { success?: boolean } = await response.json();
          if (!response.ok || !result.success) { failed.add(page.id); continue; }
          connected.add(page.id); transientTokens.current.delete(page.id); added++;
        } catch {
          if (controller.signal.aborted) return;
          failed.add(page.id);
        }
      }
      setExisting(connected); setFailures(failed); setSelected(failed);
      setNotice([added + ' connected', skipped ? skipped + ' already connected' : '', failed.size ? failed.size + ' failed. Retry those Pages if needed.' : ''].filter(Boolean).join(' · '));
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof FacebookImportError ? error.message : 'Could not check connected Pages. Nothing was changed.');
    } finally {
      if (operation.current === controller) { operation.current = null; setBusy(null); }
    }
  }

  function toggle(id: string) {
    setSelected(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else if (next.size < MAX_SELECTION) next.add(id);
      return next;
    });
  }

  return (
    <section id="facebook-page-import" className="sm-settings-panel" aria-labelledby="settings-facebook-import-title">
      <div className="sm-settings-panel-heading">
        <div><h2 id="settings-facebook-import-title">Facebook Page Import</h2>
          <p>Find Pages available to your Meta User Access Token and connect only the ones you select.</p></div>
      </div>
      <label className="sm-settings-field">
        <span>Meta User Access Token</span>
        <input type="password" autoComplete="off" spellCheck={false} value={token} disabled={!!busy} maxLength={4096}
          onChange={event => { setToken(event.target.value); if (pages !== null) clearResults(); }} placeholder="Paste a User Access Token" />
        <small>Use a User Token with pages_show_list. Page tokens are not shown or kept in the browser after you leave.</small>
      </label>
      <div className="sm-fb-import-buttons">
        <button type="button" className="sm-settings-button sm-settings-primary" disabled={!token.trim() || !!busy} onClick={loadPages}>{busy === 'fetch' ? 'Loading…' : 'Load Pages'}</button>
        {(pages !== null || token) && <button type="button" className="sm-settings-button" disabled={!!busy} onClick={() => { setToken(''); clearResults(); }}>Clear</button>}
      </div>
      {notice && <p role="status" className="sm-fb-import-notice">{notice}</p>}
      {!!pages?.length && <>
        <ul className="sm-fb-import-list" aria-label="Meta Pages available to connect">
          {pages.map(page => {
            const connected = existing.has(page.id);
            return <li key={page.id} className="sm-fb-import-row">
              <label className="sm-fb-import-choice"><input type="checkbox" checked={selected.has(page.id)}
                disabled={!!busy || connected || !page.hasToken || (!selected.has(page.id) && selected.size >= MAX_SELECTION)}
                onChange={() => toggle(page.id)} />
                <span><strong>{page.name}</strong><small>{page.id}</small></span>
              </label>
              <span className="sm-fb-import-status">{connected ? 'Connected' : failures.has(page.id) ? 'Connect failed' : !page.hasToken ? 'No Page token' : page.canPublish ? 'Token ready' : 'Token ready · check publish access'}</span>
            </li>;
          })}
        </ul>
        <div className="sm-fb-import-footer">
          <small>Existing connections are skipped. Select up to {MAX_SELECTION} Pages at a time.</small>
          <button type="button" className="sm-settings-button sm-settings-primary" disabled={!selected.size || !!busy} onClick={connectSelected}>
            {busy === 'connect' ? 'Connecting…' : 'Connect selected (' + selected.size + ')'}
          </button>
        </div>
      </>}
    </section>
  );
}

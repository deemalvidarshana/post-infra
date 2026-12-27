'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';

export default function SavedAiKeyDialog({ provider, label, onClose }: {
  provider: 'groq' | 'openrouter' | 'airouter'; label: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [key, setKey] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    function onHidden() { if (document.visibilityState === 'hidden') dialog.current?.close(); }
    document.addEventListener('visibilitychange', onHidden);
    return () => { document.removeEventListener('visibilitychange', onHidden); request.current?.abort(); };
  }, []);

  useEffect(() => {
    if (!key) return;
    const timeout = window.setTimeout(() => dialog.current?.close(), 20000);
    return () => window.clearTimeout(timeout);
  }, [key]);

  async function reveal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || !email.trim() || !password) return;
    const controller = new AbortController();
    request.current = controller; setBusy(true); setMessage('');
    try {
      const currentPassword = password;
      setPassword('');
      const response = await fetch('/api/smapi/Settings/ai/' + provider + '/reveal', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password: currentPassword }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setMessage(response.status === 401
          ? 'Use the email and password for this Post-Infra account.'
          : response.status === 429 ? 'Too many attempts. Try again shortly.'
          : 'Could not show the saved key. Check the provider settings and try again.');
        return;
      }
      const result: { apiKey?: string } = await response.json();
      if (!controller.signal.aborted && typeof result.apiKey === 'string' && result.apiKey) {
        setKey(result.apiKey);
      } else if (!controller.signal.aborted) {
        setMessage('No key was returned.');
      }
    } catch {
      if (!controller.signal.aborted) setMessage('Could not verify your account. Please try again.');
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }

  function close() {
    request.current?.abort();
    setKey(''); setPassword('');
    onClose();
  }

  return (
    <dialog ref={dialog} className="sm-settings-panel sm-key-reveal-dialog" aria-labelledby="saved-ai-key-title" onClose={close}>
      <header className="sm-settings-panel-heading">
        <div><h2 id="saved-ai-key-title">{label} API key</h2>
          <p>Only the key saved in your account can be shown.</p></div>
        <button type="button" className="sm-settings-button" aria-label="Close saved key" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {key ? (
        <label className="sm-settings-field"><span>Saved API key · hides after 20 seconds</span>
          <input readOnly aria-label="Saved API key" value={key} autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" />
        </label>
      ) : (
        <form className="sm-settings-form" onSubmit={reveal}>
          <label className="sm-settings-field"><span>Post-Infra email</span>
            <input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" autoFocus maxLength={320} required />
          </label>
          <label className="sm-settings-field"><span>Confirm your password</span>
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" maxLength={1024} required />
          </label>
          {message && <p role="alert">{message}</p>}
          <div className="sm-settings-action-row">
            <button className="sm-settings-button sm-settings-primary" disabled={busy || !password} type="submit">
              {busy ? 'Verifying…' : 'Show saved key'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

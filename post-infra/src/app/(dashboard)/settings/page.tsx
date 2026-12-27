"use client";

import './settings-editorial.css';
import FacebookPageImport from './FacebookPageImport';
import SavedAiKeyDialog from './SavedAiKeyDialog';
import React, { useCallback, useEffect, useRef, useState } from 'react';

interface LocalStorageSettingsResponse {
  userId: string;
  bucket: string;
  region: string;
  endpointUrl?: string;
}

interface ApifySettingsResponse {
  userId: string;
  apiToken?: string;
  hasApiToken: boolean;
  apiTokenLength: number;
  updatedAt?: string;
}

type AiProviderId = 'openrouter' | 'groq' | 'airouter';

interface AiProviderOptionResponse {
  provider: AiProviderId;
  label: string;
  defaultModel: string;
  model: string;
  hasApiKey: boolean;
  apiKeyLength: number;
  isActive: boolean;
  updatedAt?: string;
}

interface AiProviderSettingsResponse {
  canRevealSavedKeys?: boolean;
  activeProvider: AiProviderId;
  provider: AiProviderId;
  label: string;
  model: string;
  hasApiKey: boolean;
  apiKeyLength: number;
  updatedAt?: string;
  providers: AiProviderOptionResponse[];
}

const normalizeAiProvider = (provider?: string): AiProviderId =>
  provider === 'airouter' ? 'airouter' : provider === 'openrouter' ? 'openrouter' : 'groq';

const getDefaultAiModel = (provider: AiProviderId) =>
  provider === 'airouter' ? '@cf/google/gemma-4-26b-a4b-it' : provider === 'groq' ? 'llama-3.1-8b-instant' : 'openrouter/free';

const getProviderLabel = (provider: AiProviderId) =>
  provider === 'airouter' ? 'AI Router' : provider === 'groq' ? 'Groq' : 'OpenRouter';

const getProviderApiKeyPlaceholder = (provider: AiProviderId) =>
  provider === 'airouter' ? 'Router API key' : provider === 'groq' ? 'gsk_...' : 'sk-or-v1-...';

const settingsSections = [
  ['local-downloads', 'Local Downloads'],
  ['apify-api', 'Apify API'],
  ['backup-migration', 'Backup & Migration'],
  ['ai-provider', 'AI Provider'],
  ['facebook-page-import', 'Facebook Page Import'],
  ['automation', 'Automation'],
] as const;

type SettingsSectionId = typeof settingsSections[number][0];

export default function SettingsPage() {
  const [message, setMessage] = useState('');
  const [isSavingApify, setIsSavingApify] = useState(false);
  const [isSavingAiProvider, setIsSavingAiProvider] = useState(false);
  const [downloadFolder, setDownloadFolder] = useState('');
  const [publicBaseUrl, setPublicBaseUrl] = useState('');
  const [apifyToken, setApifyToken] = useState('');
  const [hasSavedApifyToken, setHasSavedApifyToken] = useState(false);
  const [apifyTokenLength, setApifyTokenLength] = useState(0);
  const [apifyUpdatedAt, setApifyUpdatedAt] = useState('');
  const [aiProvider, setAiProvider] = useState<AiProviderId>('groq');
  const [activeAiProvider, setActiveAiProvider] = useState<AiProviderId | null>(null);
  const [aiProviderOptions, setAiProviderOptions] = useState<AiProviderOptionResponse[]>([]);
  const [aiModel, setAiModel] = useState(getDefaultAiModel('groq'));
  const [aiApiKey, setAiApiKey] = useState('');
  const [canRevealSavedKeys, setCanRevealSavedKeys] = useState(false);
  const [savedKeyDialog, setSavedKeyDialog] = useState<AiProviderId | null>(null);
  const [hasSavedAiApiKey, setHasSavedAiApiKey] = useState(false);
  const [aiApiKeyLength, setAiApiKeyLength] = useState(0);
  const [aiUpdatedAt, setAiUpdatedAt] = useState('');
  const hasLoadedStoredUser = useRef(false);

  const [activeSection, setActiveSection] = useState<SettingsSectionId>('local-downloads');

  useEffect(() => {
    const syncSection = () => {
      const matching = settingsSections.find(([id]) => id === window.location.hash.slice(1));
      setActiveSection(matching?.[0] ?? 'local-downloads');
    };
    syncSection();
    window.addEventListener('hashchange', syncSection);
    return () => window.removeEventListener('hashchange', syncSection);
  }, []);

  const activeProviderLabel = getProviderLabel(aiProvider);

  const loadSettings = useCallback(async () => {
    setMessage('');

    try {
      const [localResponse, apifyResponse, aiProviderResponse] = await Promise.all([
        fetch('/api/smapi/Settings/s3/global'),
        fetch('/api/smapi/Settings/apify'),
        fetch('/api/smapi/Settings/ai')
      ]);

      if (!localResponse.ok) {
        setMessage('Could not load local storage settings.');
        return;
      }

      const localData = await localResponse.json() as LocalStorageSettingsResponse;
      setDownloadFolder(localData.bucket || '');
      setPublicBaseUrl(localData.endpointUrl || '');

      if (apifyResponse.status === 404) {
        setHasSavedApifyToken(false);
        setApifyTokenLength(0);
        setApifyUpdatedAt('');
        setApifyToken('');
      } else if (apifyResponse.ok) {
        const apifyData = await apifyResponse.json() as ApifySettingsResponse;
        setHasSavedApifyToken(apifyData.hasApiToken);
        setApifyTokenLength(apifyData.apiTokenLength || 0);
        setApifyUpdatedAt(apifyData.updatedAt || '');
        setApifyToken(apifyData.apiToken || '');
      } else {
        setMessage('Local settings loaded, but Apify settings could not be loaded.');
        return;
      }

      if (aiProviderResponse.status === 404) {
        setAiProvider('groq');
        setActiveAiProvider(null);
        setAiProviderOptions([]);
        setAiModel(getDefaultAiModel('groq'));
        setAiApiKey('');
        setHasSavedAiApiKey(false);
        setAiApiKeyLength(0);
        setAiUpdatedAt('');
      } else if (aiProviderResponse.ok) {
        const aiData = await aiProviderResponse.json() as AiProviderSettingsResponse;
        setCanRevealSavedKeys(aiData.canRevealSavedKeys === true);
        const selectedProvider = normalizeAiProvider(aiData.provider || aiData.activeProvider);
        const providers = (aiData.providers || []).map((provider) => ({
          ...provider,
          provider: normalizeAiProvider(provider.provider)
        }));
        const selectedOption = providers.find((provider) => provider.provider === selectedProvider);
        setActiveAiProvider(aiData.activeProvider ? normalizeAiProvider(aiData.activeProvider) : null);
        setAiProvider(selectedProvider);
        setAiProviderOptions(providers);
        setAiModel(aiData.model || selectedOption?.model || getDefaultAiModel(selectedProvider));
        setAiApiKey('');
        setHasSavedAiApiKey(aiData.hasApiKey);
        setAiApiKeyLength(aiData.apiKeyLength || 0);
        setAiUpdatedAt(aiData.updatedAt || '');
      } else {
        setMessage('Local and Apify settings loaded, but AI provider settings could not be loaded.');
        return;
      }

      setMessage('Settings loaded.');
    } catch {
      setMessage('Could not connect to the backend server.');
    }
  }, []);

  useEffect(() => {
    if (hasLoadedStoredUser.current) {
      return;
    }

    hasLoadedStoredUser.current = true;
    void loadSettings();
  }, [loadSettings]);

  const saveApifySettings = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage('');

    if (!apifyToken.trim()) {
      setMessage('Enter an Apify API key before saving.');
      return;
    }

    setIsSavingApify(true);
    try {
      const response = await fetch('/api/smapi/Settings/apify', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiToken: apifyToken.trim()
        })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage(data.message || `Failed to save Apify settings. Backend status ${response.status}.`);
        return;
      }

      const savedSettings = data.settings as ApifySettingsResponse | undefined;
      setHasSavedApifyToken(savedSettings?.hasApiToken ?? true);
      setApifyTokenLength(savedSettings?.apiTokenLength || apifyToken.trim().length);
      setApifyUpdatedAt(savedSettings?.updatedAt || new Date().toISOString());
      setApifyToken(savedSettings?.apiToken || apifyToken.trim());
      setMessage('Global Apify API key saved successfully.');
    } catch {
      setMessage('Could not connect to the backend server.');
    } finally {
      setIsSavingApify(false);
    }
  };

  const handleAiProviderChange = (nextProvider: AiProviderId) => {
    const nextOption = aiProviderOptions.find((provider) => provider.provider === nextProvider);
    setAiProvider(nextProvider);
    setAiModel(nextOption?.model || getDefaultAiModel(nextProvider));
    setAiApiKey('');
    setHasSavedAiApiKey(nextOption?.hasApiKey ?? false);
    setAiApiKeyLength(nextOption?.apiKeyLength || 0);
    setAiUpdatedAt(nextOption?.updatedAt || '');
  };

  const saveAiProviderSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage('');

    if (!aiModel.trim()) {
      setMessage(`Enter a ${activeProviderLabel} model before saving.`);
      return;
    }

    if (!aiApiKey.trim() && !hasSavedAiApiKey) {
      setMessage(`Enter a ${activeProviderLabel} API key before saving.`);
      return;
    }

    setIsSavingAiProvider(true);
    try {
      const response = await fetch('/api/smapi/Settings/ai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          model: aiModel.trim(),
          apiKey: aiApiKey.trim() || undefined
        })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage(data.message || `Failed to save ${activeProviderLabel} settings. Backend status ${response.status}.`);
        return;
      }

      const savedSettings = data.settings as AiProviderSettingsResponse | undefined;
      const savedProvider = normalizeAiProvider(savedSettings?.provider || aiProvider);
      const providers = (savedSettings?.providers || aiProviderOptions).map((provider) => ({
        ...provider,
        provider: normalizeAiProvider(provider.provider)
      }));
      setActiveAiProvider(savedSettings?.activeProvider ? normalizeAiProvider(savedSettings.activeProvider) : null);
      setAiProvider(savedProvider);
      setAiProviderOptions(providers);
      setAiModel(savedSettings?.model || aiModel.trim());
      setAiApiKey('');
      setHasSavedAiApiKey(savedSettings?.hasApiKey ?? true);
      setAiApiKeyLength(savedSettings?.apiKeyLength || aiApiKey.trim().length);
      setAiUpdatedAt(savedSettings?.updatedAt || new Date().toISOString());
      setMessage(`${getProviderLabel(savedProvider)} settings saved and selected for AI replies.`);
    } catch {
      setMessage('Could not connect to the backend server.');
    } finally {
      setIsSavingAiProvider(false);
    }
  };

  return (
    <div className="sm-editorial-settings">
      <header className="sm-settings-heading">
        <span>System</span>
        <h1>Settings</h1>
      </header>

      <div className="sm-settings-layout">
        <nav className="sm-settings-index" aria-label="Settings sections">
          {settingsSections.map(([id, label]) => (
            <a key={id} href={'#' + id} aria-current={activeSection === id ? 'location' : undefined} onClick={() => setActiveSection(id)}>
              {label}
            </a>
          ))}
        </nav>

        <div className="sm-settings-sections">
          {message && message !== 'Settings loaded.' && <p className="sm-settings-notice" role="status">{message}</p>}

          <section id="local-downloads" className="sm-settings-panel" aria-labelledby="settings-local-title">
            <SettingsPanelHeading id="settings-local-title" title="Local Downloads" description="Local storage directory and optional public URL for automated publishing." />
            <label className="sm-settings-field">
              <span>Download Folder</span>
              <input readOnly value={downloadFolder} placeholder="Download folder configured on the server" />
            </label>
            <label className="sm-settings-field">
              <span>Public Base URL (optional)</span>
              <input readOnly value={publicBaseUrl || 'Not configured'} />
              <small>Used when automated publishing needs a public media URL.</small>
            </label>
            <div className="sm-settings-action-row sm-settings-readonly">
              <SettingsIcon name="lock" />
              <span>Managed on the server. New downloads are saved locally.</span>
            </div>
          </section>

          <section id="apify-api" className="sm-settings-panel" aria-labelledby="settings-apify-title">
            <SettingsPanelHeading id="settings-apify-title" title="Apify API" description="API key used by scraper runs.">
              <span className="sm-settings-badge" data-configured={hasSavedApifyToken} title={savedKeyDetails(apifyTokenLength, apifyUpdatedAt)}>
                {hasSavedApifyToken && <SettingsIcon name="check" />}
                {hasSavedApifyToken ? 'Key saved' : 'No key'}
              </span>
            </SettingsPanelHeading>
            <form onSubmit={saveApifySettings} className="sm-settings-form">
              <SettingsSecretInput id="apify-api-key" label="Apify API key" value={apifyToken}
                onChange={setApifyToken} placeholder={hasSavedApifyToken ? 'Enter a replacement key' : 'apify_api_...'} required />
              <div className="sm-settings-action-row">
                <button type="submit" disabled={isSavingApify} className="sm-settings-button sm-settings-primary">
                  {isSavingApify ? 'Saving…' : 'Save Apify Key'}
                </button>
              </div>
            </form>
          </section>

          <section id="backup-migration" className="sm-settings-panel" aria-labelledby="settings-backup-title">
            <SettingsPanelHeading id="settings-backup-title" title="Backup & Migration" description="Download a local archive of your database or full workspace." />
            <div className="sm-settings-backup-actions">
              <a href="/api/backups/download?type=db-only" className="sm-settings-button" title="Database only; does not include downloaded videos">
                <SettingsIcon name="download" />
                DB Only Backup
              </a>
              <a href="/api/backups/download?type=full" className="sm-settings-button" title="Database and locally downloaded videos">
                <SettingsIcon name="archive" />
                Full Backup
              </a>
            </div>
            <p className="sm-settings-backup-note">Keep backup files private. They can contain credentials and access tokens.</p>
          </section>

          <section id="ai-provider" className="sm-settings-panel" aria-labelledby="settings-ai-title">
            <SettingsPanelHeading id="settings-ai-title" title="AI Provider" description="Configure credentials and default models for captioning and replies." />
            <ul className="sm-settings-providers" aria-label="Provider configuration status">
              {(['groq', 'openrouter', 'airouter'] as AiProviderId[]).map((provider) => {
                const option = aiProviderOptions.find((item) => item.provider === provider);
                const configured = provider === aiProvider ? hasSavedAiApiKey : option?.hasApiKey ?? false;
                const active = activeAiProvider === provider;
                const details = provider === aiProvider
                  ? savedKeyDetails(aiApiKeyLength, aiUpdatedAt)
                  : savedKeyDetails(option?.apiKeyLength, option?.updatedAt);
                return (
                  <li key={provider} data-selected={provider === aiProvider} title={details}>
                    <span>{getProviderLabel(provider)}</span>
                    <span className="sm-settings-badge" data-configured={configured} data-active={active}>
                      {active ? 'Active' : configured ? 'Saved' : 'No key'}
                    </span>
                  </li>
                );
              })}
            </ul>

            <form onSubmit={saveAiProviderSettings} className="sm-settings-form">
              <div className="sm-settings-paired-fields">
                <label className="sm-settings-field">
                  <span>Provider</span>
                  <select value={aiProvider} onChange={(event) => handleAiProviderChange(normalizeAiProvider(event.target.value))}>
                    <option value="groq">Groq</option>
                    <option value="openrouter">OpenRouter</option>
                    <option value="airouter">AI Router</option>
                  </select>
                </label>
                <label className="sm-settings-field">
                  <span>Model</span>
                  <input required type="text" value={aiModel} onChange={(event) => setAiModel(event.target.value)}
                    placeholder={getDefaultAiModel(aiProvider)} autoComplete="off" spellCheck={false} />
                </label>
              </div>
              <SettingsSecretInput key={aiProvider} id="ai-api-key" label={activeProviderLabel + ' API key'}
                value={aiApiKey} onChange={setAiApiKey}
                placeholder={getProviderApiKeyPlaceholder(aiProvider)} hasSavedKey={hasSavedAiApiKey}
                required={!hasSavedAiApiKey}
                onRevealSaved={canRevealSavedKeys && hasSavedAiApiKey ? () => setSavedKeyDialog(aiProvider) : undefined} />
              <div className="sm-settings-action-row">
                <button type="submit" disabled={isSavingAiProvider} className="sm-settings-button sm-settings-primary">
                  {isSavingAiProvider ? 'Saving…' : 'Save ' + activeProviderLabel}
                </button>
              </div>
            </form>
          </section>

          {savedKeyDialog && <SavedAiKeyDialog provider={savedKeyDialog}
            label={getProviderLabel(savedKeyDialog)} onClose={() => setSavedKeyDialog(null)} />}

          <FacebookPageImport />

          <section id="automation" className="sm-settings-panel" aria-labelledby="settings-automation-title">
            <SettingsPanelHeading id="settings-automation-title" title="Automation" description="Default scraping and captioning behavior." />
            <div className="sm-settings-checkboxes">
              <label><input defaultChecked type="checkbox" /> <span>Save scraped Facebook post URLs</span></label>
              <label><input defaultChecked type="checkbox" /> <span>Skip duplicate post URLs</span></label>
              <label><input type="checkbox" /> <span>Include captions by default</span></label>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function SettingsPanelHeading({ id, title, description, children }: { id: string; title: string; description: string; children?: React.ReactNode }) {
  return (
    <div className="sm-settings-panel-heading">
      <div><h2 id={id}>{title}</h2><p>{description}</p></div>
      {children}
    </div>
  );
}

function savedKeyDetails(length?: number, updatedAt?: string) {
  return [length ? length + ' characters' : '', updatedAt ? 'Updated ' + new Date(updatedAt).toLocaleString() : ''].filter(Boolean).join(' · ') || undefined;
}

function SettingsSecretInput({ id, label, value, onChange, placeholder, required, hasSavedKey = false, onRevealSaved }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  required?: boolean;
  hasSavedKey?: boolean;
  onRevealSaved?: () => void;
}) {
  const [show, setShow] = useState(false);
  const visible = show && value.length > 0;

  return (
    <div className="sm-settings-field">
      <label htmlFor={id} className="sm-settings-secret-label">API Key</label>
      <div className="sm-settings-secret"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setShow(false);
        }}
        onKeyDown={(event) => { if (event.key === 'Escape') setShow(false); }}>
        <textarea id={id} aria-label={label} rows={1} wrap="off"
          required={required} value={value} placeholder={hasSavedKey ? '\u2022'.repeat(16) : placeholder}
          aria-describedby={hasSavedKey ? id + '-saved' : undefined}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          data-revealed={visible} data-1p-ignore data-lpignore="true"
          onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
          onChange={(event) => {
            const nextValue = event.target.value.replace(/[\r\n]/g, '');
            if (!nextValue) setShow(false);
            onChange(nextValue);
          }} />
        <button type="button" aria-controls={id}
          aria-label={!value && onRevealSaved ? 'View saved ' + label : visible ? 'Hide ' + label : 'Show ' + label}
          aria-haspopup={!value && onRevealSaved ? 'dialog' : undefined}
          disabled={!value && !onRevealSaved}
          title={value ? (visible ? 'Hide entered key' : 'Show entered key') : onRevealSaved ? 'View saved key' : 'Enter a new key to preview it'}
          onClick={() => value ? setShow((current) => !current) : onRevealSaved?.()}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
            <circle cx="12" cy="12" r="2.5" />
            {visible && <path d="m3 3 18 18" />}
          </svg>
        </button>
      </div>
      {hasSavedKey && <small id={id + '-saved'} className="sm-settings-saved-key">Key saved. Leave blank to keep it.</small>}
    </div>
  );
}

function SettingsIcon({ name }: { name: 'archive' | 'check' | 'download' | 'lock' }) {
  const paths = {
    archive: 'M3 7h18v14H3zM2 3h20v4H2zM10 11h4',
    check: 'M5 12l4 4L19 6',
    download: 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
    lock: 'M6 10h12v11H6zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

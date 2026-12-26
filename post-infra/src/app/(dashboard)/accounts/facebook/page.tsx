"use client";

import './facebook-editorial.css';
import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';

interface FBPage {
  databaseId: number;
  userId: string;
  pageId: string;
  name: string;
  category: string;
  accessToken: string;
  avatar: string;
  facebookMetaAppId?: number;
  status: 'connected';
}

interface FacebookPageApi {
  id: number;
  userId?: string;
  pageId: string;
  pageName: string;
  category?: string;
  accessToken: string;
  avatarUrl?: string;
  facebookMetaAppId?: number;
}

interface FacebookMetaAppApi {
  id: number;
  userId: string;
  name: string;
  appId?: string;
  verifyToken: string;
  webhookKey: string;
  callbackPath: string;
  graphApiVersion: string;
  isDefault: boolean;
}

interface FacebookPageStorageStatsApi {
  userId: string;
  pageId: string;
  storageBytes: number;
}

export default function FacebookAccountsPage() {
  const [userId, setUserId] = useState('');
  const [pages, setPages] = useState<FBPage[]>([]);
  const [selectedPageKey, setSelectedPageKey] = useState<string | null>(null);
  const detailRef = useRef<HTMLElement | null>(null);
  const activePage = pages.find((page) => pageSelectionKey(page) === selectedPageKey) ?? pages[0];

  function selectPage(page: FBPage) {
    setSelectedPageKey(pageSelectionKey(page));
    if (window.matchMedia("(max-width: 1119px)").matches) {
      detailRef.current?.focus({ preventScroll: true });
      detailRef.current?.scrollIntoView({ block: "start" });
    }
  }
  const [metaApps, setMetaApps] = useState<FacebookMetaAppApi[]>([]);
  const [pageStorageStats, setPageStorageStats] = useState<Record<string, FacebookPageStorageStatsApi>>({});
  const [message, setMessage] = useState('');
  const [modalMessage, setModalMessage] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [editingPage, setEditingPage] = useState<FBPage | null>(null);
  const [subscribingPageId, setSubscribingPageId] = useState('');
  const [formData, setFormData] = useState({
    name: '',
    pageId: '',
    category: '',
    avatarUrl: '',
    accessToken: '',
    facebookMetaAppId: ''
  });

  const hasLoadedStoredUser = useRef(false);

  const fetchPages = useCallback(async (nextUserId = userId) => {
    setIsLoading(true);
    setMessage('');
    if (nextUserId.trim()) {
      window.localStorage.setItem('smapi_user_id', nextUserId.trim());
    }

    try {
      const [response, metaAppsResponse, storageStatsResponse] = await Promise.all([
        fetch('/api/smapi/Pages/facebook'),
        nextUserId.trim()
          ? fetch(`/api/smapi/FacebookMetaApps?userId=${encodeURIComponent(nextUserId.trim())}`)
          : Promise.resolve(null),
        fetch('/api/smapi/Pages/facebook/storage-stats')
      ]);
      const data = await response.json();
      if (Array.isArray(data)) {
        setPages((data as FacebookPageApi[]).map(toPageViewModel));
      } else {
        setPages([]);
      }

      if (metaAppsResponse?.ok) {
        const metaAppsData = await metaAppsResponse.json();
        setMetaApps(Array.isArray(metaAppsData) ? metaAppsData as FacebookMetaAppApi[] : []);
      } else if (!nextUserId.trim()) {
        setMetaApps([]);
      }

      if (storageStatsResponse.ok) {
        const statsData = await storageStatsResponse.json();
        setPageStorageStats(
          Array.isArray(statsData)
            ? (statsData as FacebookPageStorageStatsApi[]).reduce<Record<string, FacebookPageStorageStatsApi>>((accumulator, item) => {
                accumulator[pageStorageStatsKey(item.userId, item.pageId)] = item;
                return accumulator;
              }, {})
            : {}
        );
      } else {
        setPageStorageStats({});
      }
    } catch {
      setMessage('Failed to fetch Facebook pages from the backend.');
    } finally {
      setIsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (hasLoadedStoredUser.current) {
      return;
    }

    hasLoadedStoredUser.current = true;
    const storedUserId = getStoredUserId();
    if (storedUserId) {
      window.setTimeout(() => setUserId(storedUserId), 0);
    }

    void fetchPages(storedUserId);
  }, [fetchPages, userId]);

  const resetForm = () => {
    const defaultMetaApp = metaApps.find((item) => item.isDefault) ?? metaApps[0];
    setFormData({
      name: '',
      pageId: '',
      category: '',
      avatarUrl: '',
      accessToken: '',
      facebookMetaAppId: defaultMetaApp ? String(defaultMetaApp.id) : ''
    });
    setEditingPage(null);
    setModalMessage('');
  };

  const openConnectModal = () => {
    resetForm();
    setIsModalOpen(true);
  };

  const openEditModal = async (page: FBPage) => {
    setEditingPage(page);
    setModalMessage('');
    setMetaApps([]);
    if (page.userId) {
      setUserId(page.userId);
      window.localStorage.setItem('smapi_user_id', page.userId);

      try {
        const response = await fetch(`/api/smapi/FacebookMetaApps?userId=${encodeURIComponent(page.userId)}`);
        if (response.ok) {
          const data = await response.json();
          setMetaApps(Array.isArray(data) ? data as FacebookMetaAppApi[] : []);
        } else {
          setModalMessage('Could not load Meta Apps for this page owner.');
        }
      } catch {
        setModalMessage('Could not load Meta Apps for this page owner.');
      }
    }
    setFormData({
      name: page.name,
      pageId: page.pageId,
      category: page.category,
      avatarUrl: page.avatar,
      accessToken: page.accessToken,
      facebookMetaAppId: page.facebookMetaAppId ? String(page.facebookMetaAppId) : ''
    });
    setIsModalOpen(true);
  };

  const handleSavePage = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalMessage('');
    setMessage('');

    if (!userId.trim()) {
      setModalMessage('Enter a User ID before connecting a page.');
      return;
    }

    setIsConnecting(true);
    window.localStorage.setItem('smapi_user_id', userId.trim());

    try {
      const response = await fetch(editingPage ? `/api/smapi/Pages/facebook/${editingPage.databaseId}` : '/api/smapi/Pages/facebook/connect', {
        method: editingPage ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          pageId: formData.pageId.trim(),
          pageName: formData.name.trim(),
          accessToken: formData.accessToken,
          userId: userId.trim(),
          category: formData.category.trim() || null,
          avatarUrl: formData.avatarUrl.trim() || null,
          facebookMetaAppId: formData.facebookMetaAppId ? Number(formData.facebookMetaAppId) : null
        }),
      });

      const responseText = await response.text();
      let data: { success?: boolean; message?: string } | null = null;

      try {
        data = JSON.parse(responseText);
      } catch {
        data = null;
      }

      if (response.ok && data?.success) {
        await fetchPages(userId);
        setIsModalOpen(false);
        setModalMessage('');
        setMessage(editingPage ? 'Facebook Page updated successfully.' : 'Facebook Page connected successfully.');
        resetForm();
      } else {
        setModalMessage(data?.message || `Failed to save page. Backend status ${response.status}.`);
      }
    } catch {
      setModalMessage('Could not connect to the backend server.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleSubscribeWebhook = async (page: FBPage) => {
    setMessage('');

    if (!page.userId && !userId.trim()) {
      setMessage('Page owner User ID is required before subscribing the webhook.');
      return;
    }

    if (!page.facebookMetaAppId) {
      setMessage('Select a Meta App for this page before subscribing the webhook.');
      return;
    }

    setSubscribingPageId(page.pageId);
    try {
      const response = await fetch('/api/smapi/FacebookMetaApps/page-subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: page.userId || userId.trim(),
          pageId: page.pageId
        })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage(data.message || `Webhook subscription failed. Backend status ${response.status}.`);
        return;
      }

      setMessage(data.message || 'Webhook subscribed for this page.');
    } catch {
      setMessage('Could not connect to the backend server.');
    } finally {
      setSubscribingPageId('');
    }
  };

  const handleDeletePage = async (databaseId: number) => {
    setMessage('');

    try {
      const response = await fetch(`/api/smapi/Pages/facebook/${databaseId}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        setMessage(`Failed to delete page. Backend status ${response.status}.`);
        return;
      }

      setPages((previousPages) => previousPages.filter((page) => page.databaseId !== databaseId));
    } catch {
      setMessage('Could not connect to the backend server.');
    }
  };

  return (
    <div className="sm-editorial-facebook min-w-0 space-y-6 animate-in fade-in duration-700">
      <div className="sm-facebook-heading flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <p className="sm-eyebrow">Workspace / Accounts</p><h1 className="sm-facebook-title font-semibold">Facebook Pages</h1>
          <p className="mt-1 text-sm text-neutral-400">Connect and manage Facebook Pages for Reel publishing.</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            onClick={openConnectModal}
            className="flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-500 transition-all shadow-lg shadow-blue-600/20 active:scale-95"
          >
            <span className="material-symbols-outlined">add_circle</span>
            Connect Facebook Page
          </button>
          <Link
            href={metaAppsHref(userId)}
            className="flex items-center justify-center gap-2 px-6 py-3 bg-emerald-600/20 text-emerald-100 rounded-lg font-bold hover:bg-emerald-600/30 transition-all border border-emerald-500/20"
          >
            <span className="material-symbols-outlined">apps</span>
            Meta Apps
          </Link>
        </div>
      </div>

      <form className="sm-owner-toolbar sm-workspace-panel" onSubmit={(event) => { event.preventDefault(); void fetchPages(); }}>
        <label htmlFor="facebook-owner-id">Owner / User ID</label>
        <div className="sm-owner-fields">
          <input
            id="facebook-owner-id"
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
            className="w-full sm:w-56 bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none"
            placeholder="Owner/User ID"
          />
          <button
            type="submit"
            disabled={isLoading}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-white px-4 py-3 text-sm font-bold text-black hover:bg-neutral-200 disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-sm">sync</span>
            {isLoading ? 'Loading' : 'Load Pages'}
          </button>
        </div>
      </form>

      {message && (
        <div className="rounded-lg border border-white/5 bg-black/30 px-4 py-3 text-sm text-neutral-300">
          {message}
        </div>
      )}

      <section aria-label="Facebook account workspace" className="sm-account-workspace">
        <aside className="sm-workspace-panel sm-account-index">
          <header className="sm-panel-heading">
            <div><h2 id="sm-connected-pages">Connected pages</h2><p>Select any part of a row to open its tools.</p></div>
            <span className="sm-index-count">{pages.length}</span>
          </header>
          {pages.length ? (
            <div className="sm-account-directory">
              <table>
                <thead><tr>{['Page', 'Page ID', 'Meta App', 'Storage'].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
                <tbody>
                  {pages.map((page) => {
                    const key = pageSelectionKey(page);
                    const isSelected = activePage != null && pageSelectionKey(activePage) === key;
                    return (
                      <tr key={key} data-selected={isSelected} onClick={() => selectPage(page)}>
                        <td>
                          <button type="button" className="sm-directory-page" aria-pressed={isSelected} aria-controls="sm-selected-page">
                            <span aria-hidden="true" className="sm-page-icon">f</span>
                            <span className="sm-directory-name">{page.name}</span>
                            {isSelected && <span className="sm-directory-selected" aria-hidden="true">Selected</span>}
                          </button>
                        </td>
                        <td className="font-mono sm-directory-id">{page.pageId}</td>
                        <td className="sm-directory-app">{metaAppName(page.facebookMetaAppId, metaApps)}</td>
                        <td className="tabular-nums sm-directory-storage">{formatStorageGb(pageStorageStats[pageStorageStatsKey(page.userId, page.pageId)]?.storageBytes ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="sm-empty-copy">No connected pages.</p>}
        </aside>
        {activePage ? ((page: FBPage) => (
          <section id="sm-selected-page" ref={detailRef} tabIndex={-1} aria-labelledby="sm-selected-page-title" className="sm-workspace-panel sm-account-detail">
            <header className="sm-account-hero">
              <div className="sm-account-avatar">
                {page.avatar ? <img src={page.avatar} alt="" className="h-full w-full object-cover" /> : <span aria-hidden="true">f</span>}
              </div>
              <div className="min-w-0">
                <p className="sm-eyebrow">Selected Facebook page</p>
                <h2 id="sm-selected-page-title" aria-live="polite">{page.name}</h2>
                <span className="sm-connected">Connected</span>
              </div>
              <button type="button" className="sm-ui-button sm-account-edit" title="Edit page" onClick={() => openEditModal(page)}>Edit page</button>
            </header>
            <section className="sm-detail-section" aria-labelledby="sm-publishing-heading">
              <h3 id="sm-publishing-heading">Page tools</h3>
              <div className="sm-tool-grid">
                <Link href={pageToolHref(page, 'apify', userId)}><span aria-hidden="true" className="material-symbols-outlined">travel_explore</span><div><strong>Reels Scraper</strong><small>Find reels for this page</small></div></Link>
                <Link href={pageToolHref(page, 'rednote', userId)}><span aria-hidden="true" className="material-symbols-outlined">download</span><div><strong>RedNote Downloader</strong><small>Download RedNote videos</small></div></Link>
                <Link href={pageToolHref(page, 'queue', userId)}><span aria-hidden="true" className="material-symbols-outlined">queue_play_next</span><div><strong>Upload Queue</strong><small>Review pending uploads</small></div></Link>
                <Link href={pageToolHref(page, 'comments', userId)}><span aria-hidden="true" className="material-symbols-outlined">forum</span><div><strong>Auto Replies</strong><small>Manage comment replies</small></div></Link>
              </div>
            </section>
            <details className="sm-detail-section sm-connection-disclosure">
              <summary>Connection details</summary>
              <dl className="sm-detail-facts">
                <div><dt>Page ID</dt><dd>{page.pageId}</dd></div>
                {page.userId && <div><dt>Owner ID</dt><dd>{page.userId}</dd></div>}
                <div><dt>Meta App</dt><dd>{metaAppName(page.facebookMetaAppId, metaApps)}</dd></div>
                <div><dt>Access token</dt><dd className="font-mono">{maskToken(page.accessToken)}</dd></div>
                <div><dt>Storage used</dt><dd>{formatStorageGb(pageStorageStats[pageStorageStatsKey(page.userId, page.pageId)]?.storageBytes ?? 0)}</dd></div>
              </dl>
            </details>
            <footer className="sm-detail-footer">
              <button type="button" onClick={() => handleSubscribeWebhook(page)} disabled={subscribingPageId === page.pageId || !page.facebookMetaAppId} className="sm-ui-button" title={page.facebookMetaAppId ? 'Subscribe this page to its selected Meta App webhook' : 'Select a Meta App first'}>
                {subscribingPageId === page.pageId ? 'Subscribing...' : 'Subscribe Webhook'}
              </button>
              <button type="button" onClick={() => handleDeletePage(page.databaseId)} className="sm-ui-button sm-ui-danger" title="Delete page">Delete page</button>
            </footer>
          </section>
        ))(activePage) : <div className="sm-workspace-panel sm-account-empty"><h2>No page selected</h2><p>Enter an Owner/User ID, load pages, or connect a Facebook Page.</p></div>}
      </section>

      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => !isConnecting && setIsModalOpen(false)}></div>
          <div className="relative glass-panel w-full max-w-md max-h-[calc(100vh-3rem)] overflow-y-auto p-8 rounded-2xl border border-white/10 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="space-y-6">
              <div className="text-center">
                <h2 className="text-2xl font-bold text-white">{editingPage ? 'Edit Facebook Page' : 'Connect Facebook Page'}</h2>
                <p className="text-neutral-400 text-sm mt-1">{editingPage ? 'Update the saved Page details and access token.' : 'Enter the Page details and Page access token.'}</p>
              </div>

              <form onSubmit={handleSavePage} className="space-y-4">
                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">User ID</span>
                  <input
                    required
                    type="text"
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Page Name</span>
                  <input
                    required
                    type="text"
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Facebook Page ID</span>
                  <input
                    required
                    type="text"
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                    value={formData.pageId}
                    onChange={(e) => setFormData({ ...formData, pageId: e.target.value })}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Category</span>
                  <input
                    type="text"
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                    value={formData.category}
                    onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Avatar URL</span>
                  <input
                    type="url"
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                    value={formData.avatarUrl}
                    onChange={(e) => setFormData({ ...formData, avatarUrl: e.target.value })}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Page Access Token</span>
                  <textarea
                    required
                    rows={3}
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all resize-none"
                    value={formData.accessToken}
                    onChange={(e) => setFormData({ ...formData, accessToken: e.target.value })}
                  />
                </label>

                <label className="space-y-1 block">
                  <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Meta Developer App</span>
                  <select
                    value={formData.facebookMetaAppId}
                    onChange={(e) => setFormData({ ...formData, facebookMetaAppId: e.target.value })}
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                  >
                    <option value="">No Meta App selected</option>
                    {metaApps.map((metaApp) => (
                      <option key={metaApp.id} value={metaApp.id}>
                        {metaApp.name}{metaApp.isDefault ? ' (default)' : ''}
                      </option>
                    ))}
                  </select>
                  <span className="block text-xs text-neutral-500">
                    Create apps from the Meta Apps page if this list is empty.
                  </span>
                </label>

                {modalMessage && (
                  <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                    {modalMessage}
                  </div>
                )}

                <div className="pt-4 flex flex-col gap-3">
                  <button
                    type="submit"
                    disabled={isConnecting}
                    className="w-full py-4 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-bold transition-all flex items-center justify-center gap-3 disabled:opacity-50 shadow-lg shadow-blue-600/20"
                  >
                    {isConnecting ? (
                      <>
                        <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                        Connecting...
                      </>
                    ) : (
                      editingPage ? 'Save Changes' : 'Connect Page'
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsModalOpen(false);
                      resetForm();
                    }}
                    disabled={isConnecting}
                    className="w-full py-2 bg-transparent text-neutral-500 hover:text-white transition-colors font-medium text-sm"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function toPageViewModel(page: FacebookPageApi): FBPage {
  return {
    databaseId: page.id,
    userId: page.userId || '',
    pageId: page.pageId,
    name: page.pageName,
    category: page.category || '',
    accessToken: page.accessToken,
    avatar: page.avatarUrl || '',
    facebookMetaAppId: page.facebookMetaAppId,
    status: 'connected'
  };
}

function pageToolHref(page: FBPage, tool: 'apify' | 'rednote' | 'queue' | 'comments', fallbackUserId: string) {
  const href = `/accounts/facebook/${encodeURIComponent(page.pageId)}/${tool}`;
  const ownerUserId = page.userId || fallbackUserId.trim();
  return ownerUserId ? `${href}?userId=${encodeURIComponent(ownerUserId)}` : href;
}

function maskToken(token: string) {
  if (!token) {
    return '-';
  }

  if (token.length <= 10) {
    return 'Saved';
  }

  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

function metaAppName(metaAppId: number | undefined, metaApps: FacebookMetaAppApi[]) {
  if (!metaAppId) {
    return 'Not selected';
  }

  return metaApps.find((item) => item.id === metaAppId)?.name || `Meta App #${metaAppId}`;
}

function metaAppsHref(userId: string) {
  const trimmedUserId = userId.trim();
  return trimmedUserId
    ? `/accounts/facebook/meta-apps?userId=${encodeURIComponent(trimmedUserId)}`
    : '/accounts/facebook/meta-apps';
}

function pageSelectionKey(page: FBPage) {
  return JSON.stringify([page.userId, page.pageId, page.databaseId]);
}

function pageStorageStatsKey(userId: string, pageId: string) {
  return `${userId.trim()}::${pageId.trim()}`;
}

function formatStorageGb(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 GB';
  }

  const gb = bytes / 1024 / 1024 / 1024;
  return `${gb >= 10 ? gb.toFixed(1) : gb.toFixed(2)} GB`;
}

function getStoredUserId() {
  if (typeof window === 'undefined') {
    return '';
  }

  return window.localStorage.getItem('smapi_user_id') || '';
}

"use client";

import './facebook-editorial.css';
import { getPageFormIdentity } from './page-form-identity';
import { legacyFavoriteCandidates, retireLegacyFavorites, readLegacyFavorites } from './page-favorite-import';
import Link from 'next/link';
import Cookies from 'js-cookie';
import { Star } from 'lucide-react';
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
  futureScheduledCount?: number;
}

const FAVORITES_API = '/api/smapi/FacebookPageFavorites';
const ROW_TOOLS = [
  ['queue', 'queue_play_next', 'Upload Queue'],
  ['comments', 'forum', 'Auto Replies'],
  ['apify', 'travel_explore', 'Reels Scraper']
] as const;
const DETAIL_TOOLS = [...ROW_TOOLS, ['rednote', 'download', 'RedNote Downloader'] as const];

export default function FacebookAccountsPage() {
  const [userId, setUserId] = useState('');
  const [pages, setPages] = useState<FBPage[]>([]);
  const [favorites, setFavorites] = useState<Set<number>>(() => new Set());
  const [favoritesLoaded, setFavoritesLoaded] = useState(false);
  const [favoritePending, setFavoritePending] = useState(false);
  const [favoriteError, setFavoriteError] = useState('');
  const [favoritesRetry, setFavoritesRetry] = useState(0);
  const mutationInFlight = useRef(false);
  const orderedPages = [...pages].sort((a, b) =>
    Number(favorites.has(b.databaseId)) - Number(favorites.has(a.databaseId))
  );

  async function toggleFavorite(page: FBPage) {
    if (!favoritesLoaded || mutationInFlight.current) return;
    const sessionAtRequest = Cookies.get('auth_token');
    const isFavorite = !favorites.has(page.databaseId);
    mutationInFlight.current = true;
    setFavoritePending(true);
    setFavoriteError('');
    try {
      const response = await fetch(FAVORITES_API + '/' + page.databaseId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isFavorite }),
      });
      if (!response.ok) throw new Error('Could not save favorite');
      if (Cookies.get('auth_token') !== sessionAtRequest) return;
      setFavorites(current => {
        const next = new Set(current);
        if (isFavorite) next.add(page.databaseId);
        else next.delete(page.databaseId);
        return next;
      });
    } catch {
      if (Cookies.get('auth_token') === sessionAtRequest)
        setFavoriteError('Could not save the favorite. Try again.');
    } finally {
      mutationInFlight.current = false;
      setFavoritePending(false);
    }
  }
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
  const [scheduledCountsReady, setScheduledCountsReady] = useState(false);
  const [pageStorageStats, setPageStorageStats] = useState<Record<string, FacebookPageStorageStatsApi>>({});
  const [message, setMessage] = useState('');
  const [modalMessage, setModalMessage] = useState('');
  const [modalMetaApps, setModalMetaApps] = useState<{ owner: string; apps: FacebookMetaAppApi[]; failed?: boolean }>({ owner: '', apps: [] });
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [editingPage, setEditingPage] = useState<FBPage | null>(null);
  const [subscribingPageId, setSubscribingPageId] = useState('');
  const [formData, setFormData] = useState({
    name: '',
    pageId: '',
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
      const sessionAtRequest = Cookies.get('auth_token');
      const response = await fetch('/api/smapi/Pages/facebook', { cache: 'no-store' });
      if (response.status === 401) {
        // An in-flight fetch from an old session must not clear a newer login.
        if (Cookies.get('auth_token') === sessionAtRequest) {
          Cookies.remove('auth_token');
          window.location.replace('/login?reason=session-expired');
        }
        return;
      }
      if (!response.ok) {
        setScheduledCountsReady(false);
        setMessage('Could not load Facebook Pages. Please refresh and try again.');
        return;
      }
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error('Unexpected Facebook Pages response');
      setPages((data as FacebookPageApi[]).map(toPageViewModel));

      const [metaAppsResponse, storageStatsResponse] = await Promise.all([
        nextUserId.trim()
          ? fetch(`/api/smapi/FacebookMetaApps?userId=${encodeURIComponent(nextUserId.trim())}`)
          : Promise.resolve(null),
        fetch('/api/smapi/Pages/facebook/storage-stats')
      ]);
      if (metaAppsResponse?.ok) {
        const metaAppsData = await metaAppsResponse.json();
        setMetaApps(Array.isArray(metaAppsData) ? metaAppsData as FacebookMetaAppApi[] : []);
      } else if (!nextUserId.trim()) {
        setMetaApps([]);
      }

      if (storageStatsResponse.ok) {
        const statsData = await storageStatsResponse.json();
        setScheduledCountsReady(
          storageStatsResponse.headers.get('X-Facebook-Page-Upcoming-Counts') === '1' && Array.isArray(statsData)
        );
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
        setScheduledCountsReady(false);
      }
    } catch {
      setScheduledCountsReady(false);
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

  useEffect(() => {
    if (pages.length === 0) return;
    const abort = new AbortController();
    const sessionAtRequest = Cookies.get('auth_token');
    const current = () => !abort.signal.aborted && Cookies.get('auth_token') === sessionAtRequest;

    async function loadFavorites() {
      if (!current()) return;
      setFavoritesLoaded(false);
      setFavoriteError('');
      try {
        const candidates = legacyFavoriteCandidates(pages, readLegacyFavorites());
        const init: RequestInit = { cache: 'no-store', signal: abort.signal };
        let response: Response | undefined;
        for (let offset = 0; offset < candidates.length; offset += 200) {
          if (!current()) return;
          const batch = candidates.slice(offset, offset + 200);
          response = await fetch(FAVORITES_API + '/import', {
            ...init,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pageRecordIds: batch.map(item => item.id) }),
          });
          if (!response.ok) throw new Error('Could not import favorites');
        }
        if (!response) response = await fetch(FAVORITES_API, init);
        if (!response.ok) throw new Error('Could not load favorites');
        const data: { pageRecordIds?: number[] } = await response.json();
        if (!Array.isArray(data.pageRecordIds)) throw new Error('Invalid favorites response');
        if (!current()) return;
        retireLegacyFavorites(candidates.map(item => item.key));
        setFavorites(new Set(data.pageRecordIds));
        setFavoritesLoaded(true);
      } catch {
        if (current()) setFavoriteError('Could not load synced favorites.');
      }
    }

    const start = window.setTimeout(loadFavorites, 0);
    return () => { window.clearTimeout(start); abort.abort(); };
  }, [pages, favoritesRetry]);

  const { pageId: modalPageId, ownerId: modalOwnerId } = getPageFormIdentity(formData.pageId, editingPage);
  const modalAppsReady = !!modalOwnerId && modalMetaApps.owner === modalOwnerId;
  const availableModalApps = modalAppsReady ? modalMetaApps.apps : [];

  useEffect(() => {
    if (!isModalOpen || !modalOwnerId) return;
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch('/api/smapi/FacebookMetaApps?userId=' + encodeURIComponent(modalOwnerId), { signal: abort.signal });
        if (!response.ok) throw new Error('Could not load Meta Apps');
        const data: unknown = await response.json();
        if (abort.signal.aborted) return;
        const apps = Array.isArray(data) ? data as FacebookMetaAppApi[] : [];
        setModalMetaApps({ owner: modalOwnerId, apps });
        const defaultApp = apps.find(item => item.isDefault) ?? apps[0];
        if (!editingPage && defaultApp) setFormData(current =>
          current.pageId.trim() === modalOwnerId && !current.facebookMetaAppId
            ? { ...current, facebookMetaAppId: String(defaultApp.id) }
            : current);
      } catch {
        if (!abort.signal.aborted) setModalMetaApps({ owner: modalOwnerId, apps: [], failed: true });
      }
    }, 250);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [editingPage, isModalOpen, modalOwnerId]);

  const resetForm = () => {
    setFormData({ name: '', pageId: '', accessToken: '', facebookMetaAppId: '' });
    setModalMetaApps({ owner: '', apps: [] });
    setEditingPage(null);
    setModalMessage('');
  };

  const openConnectModal = () => {
    resetForm();
    setIsModalOpen(true);
  };

  const openEditModal = (page: FBPage) => {
    setEditingPage(page);
    setModalMessage('');
    setModalMetaApps({ owner: '', apps: [] });
    setFormData({ name: page.name, pageId: page.pageId, accessToken: page.accessToken,
      facebookMetaAppId: page.facebookMetaAppId ? String(page.facebookMetaAppId) : '' });
    setIsModalOpen(true);
  };

  const handleSavePage = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalMessage('');
    setMessage('');

    if (!modalPageId || !modalOwnerId) {
      setModalMessage(editingPage ? 'The saved page is missing its original owner or Page ID. Nothing was changed.' : 'Enter a Facebook Page ID before connecting a page.');
      return;
    }
    if (!editingPage && pages.some(page => page.pageId.trim() === modalPageId)) {
      setModalMessage('This Page is already connected. Use Edit Page to update its details.');
      return;
    }

    setIsConnecting(true);

    try {
      const response = await fetch(editingPage ? `/api/smapi/Pages/facebook/${editingPage.databaseId}` : '/api/smapi/Pages/facebook/connect', {
        method: editingPage ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          pageId: modalPageId,
          pageName: formData.name.trim(),
          accessToken: formData.accessToken,
          userId: modalOwnerId,
          category: editingPage?.category.trim() || null,
          avatarUrl: editingPage?.avatar.trim() || null,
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
        setUserId(modalOwnerId);
        await fetchPages(modalOwnerId);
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
    <div className="sm-editorial-facebook min-w-0">
      <section aria-label="Facebook account workspace" className="sm-account-workspace">
        <div className="sm-fb-main">
          <header className="sm-facebook-heading sm-stitch-heading">
            <div><p className="sm-fb-kicker">Facebook</p><h1 className="sm-facebook-title">Facebook Pages</h1></div>
            <div className="sm-fb-actions">
              <Link href={metaAppsHref(activePage, userId)} className="sm-ui-button">Meta Apps</Link>
              <button type="button" onClick={openConnectModal} className="sm-ui-button sm-fb-primary"><span aria-hidden="true">+</span> Connect Facebook Page</button>
            </div>
          </header>
          {message && <p className="sm-fb-message" role="status">{message}</p>}
          <section className="sm-account-index" aria-label="Connected pages">

          {favoriteError && <p className="sm-empty-copy" role="status">
            {favoriteError}{!favoritesLoaded && <> <button type="button" onClick={() => setFavoritesRetry(value => value + 1)}>Retry</button></>}
          </p>}
          {pages.length ? (
            <div className="sm-account-directory">
              <table>
                <thead><tr>
                  <th scope="col">Page</th>
                  <th scope="col">Page ID</th>
                  <th scope="col">Meta App</th>
                  <th scope="col" className="sm-directory-upcoming" title="Future videos in the local queue plus videos confirmed as scheduled on Facebook">Upcoming</th>
                  <th scope="col" className="sm-directory-storage">Storage</th>
                  <th scope="col" className="sm-directory-actions">Actions</th>
                </tr></thead>
                <tbody>
                  {orderedPages.map((page) => {
                    const key = pageSelectionKey(page);
                    const isFavorite = favorites.has(page.databaseId);
                    const stats = pageStorageStats[pageStorageStatsKey(page.userId, page.pageId)];
                    const isSelected = activePage != null && pageSelectionKey(activePage) === key;
                    return (
                      <tr key={key} data-selected={isSelected} onClick={() => selectPage(page)}>
                        <td>
                          <div className="sm-directory-page-cell">
                            <button
                              type="button"
                              className="sm-directory-star"
                              aria-pressed={isFavorite}
                              aria-disabled={!favoritesLoaded || favoritePending}
                              aria-label={`Favorite ${page.name}`}
                              title={isFavorite ? 'Remove favorite' : 'Add favorite'}
                              onClick={(event) => {
                                event.stopPropagation();
                                void toggleFavorite(page);
                              }}
                            >
                              <Star size={15} fill={isFavorite ? 'currentColor' : 'none'} aria-hidden="true" />
                            </button>
                            <button type="button" className="sm-directory-page" aria-pressed={isSelected} aria-controls="sm-selected-page">
                              <span className="sm-directory-name">{page.name}</span>
                            </button>
                          </div>
                        </td>
                        <td className="font-mono sm-directory-id">{page.pageId}</td>
                        <td className="sm-directory-app">{metaAppName(page.facebookMetaAppId, metaApps)}</td>
                        <td className="tabular-nums sm-directory-upcoming">
                          {scheduledCountsReady ? stats?.futureScheduledCount ?? 0 : <span title="Upcoming count unavailable">–</span>}
                        </td>
                        <td className="tabular-nums sm-directory-storage">{formatStorageGb(stats?.storageBytes ?? 0)}</td>
                        <td className="sm-directory-actions">
                          <div className="sm-directory-action-links" role="group" aria-label={"Actions for " + page.name}>
                            {ROW_TOOLS.map(([route, icon, title]) => (
                              <Link key={route} href={pageToolHref(page, route, userId)} title={title} prefetch={false}
                                aria-label={title + " for " + page.name} onClick={(event) => event.stopPropagation()}>
                                <FacebookToolIcon icon={icon} />
                              </Link>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="sm-empty-copy" role="status">{isLoading ? 'Loading connected pages…' : 'No connected pages.'}</p>}
          </section>
        </div>
        {activePage ? ((page: FBPage) => (
          <section id="sm-selected-page" ref={detailRef} tabIndex={-1} aria-labelledby="sm-selected-page-title" className="sm-account-detail">
            <header className="sm-account-hero">
              <div className="min-w-0">
                <p className="sm-fb-kicker">Selected page</p>
                <h2 id="sm-selected-page-title" aria-live="polite">{page.name}</h2>
              </div>
              <div className="sm-fb-actions">
                <button type="button" className="sm-ui-button" aria-label="Edit page" onClick={() => openEditModal(page)}>Edit</button>
                <button type="button" className="sm-ui-button sm-ui-danger" aria-label="Delete page" onClick={() => handleDeletePage(page.databaseId)}>Delete</button>
              </div>
            </header>
            <dl className="sm-detail-facts" aria-label="Connection details">
              <div><dt>Page ID</dt><dd>{page.pageId}</dd></div>
              {page.userId && <div><dt>Owner ID</dt><dd>{page.userId}</dd></div>}
              <div><dt>Meta App</dt><dd className="sm-fb-app-name">{metaAppName(page.facebookMetaAppId, metaApps)}</dd></div>
              <div><dt>Access Token</dt><dd>{maskToken(page.accessToken)}</dd></div>
              <div><dt>Storage</dt><dd>{formatStorageGb(pageStorageStats[pageStorageStatsKey(page.userId, page.pageId)]?.storageBytes ?? 0)}</dd></div>
            </dl>
            <section className="sm-fb-group" aria-labelledby="sm-fb-webhook">
              <h3 id="sm-fb-webhook">Webhook</h3>
              <button type="button" onClick={() => handleSubscribeWebhook(page)} disabled={subscribingPageId === page.pageId || !page.facebookMetaAppId} className="sm-ui-button sm-fb-webhook" title={page.facebookMetaAppId ? 'Subscribe this page to its selected Meta App webhook' : 'Select a Meta App first'}>
                <FacebookToolIcon icon="hub" />
                {subscribingPageId === page.pageId ? 'Subscribing...' : 'Subscribe Webhook'}
              </button>
            </section>
            <section className="sm-fb-group" aria-labelledby="sm-publishing-heading">
              <h3 id="sm-publishing-heading">Page tools</h3>
              <div className="sm-fb-tools">
                {DETAIL_TOOLS.map(([route, icon, title]) => (
                  <Link key={route} href={pageToolHref(page, route, userId)}><FacebookToolIcon icon={icon} /><span>{title}</span><span aria-hidden="true" className="sm-fb-arrow">›</span></Link>
                ))}
              </div>
            </section>
          </section>
        ))(activePage) : <div className="sm-account-detail sm-account-empty"><h2>No page selected</h2><p>Connect a Facebook Page to get started.</p></div>}
      </section>


      {isModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => !isConnecting && setIsModalOpen(false)}></div>
          <div role="dialog" aria-modal="true" aria-labelledby="sm-page-dialog-title" className="sm-fb-page-dialog relative glass-panel w-full max-w-md max-h-[calc(100dvh-3rem)] overflow-y-auto p-5 sm:p-7 rounded-2xl border border-white/10 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="space-y-6">
              <div className="text-center">
                <h2 id="sm-page-dialog-title" className="text-2xl font-bold text-white">{editingPage ? 'Edit Facebook Page' : 'Connect Facebook Page'}</h2>
                <p className="text-neutral-400 text-sm mt-1">{editingPage ? 'Update the saved Page details and access token.' : 'Enter the Page details and Page access token.'}</p>
              </div>

              <form onSubmit={handleSavePage} className="space-y-4">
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
                    inputMode="numeric"
                    readOnly={!!editingPage}
                    onChange={(e) => setFormData({ ...formData, pageId: e.target.value, facebookMetaAppId: '' })}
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
                    disabled={!modalAppsReady || !!modalMetaApps.failed}
                    onChange={(e) => setFormData({ ...formData, facebookMetaAppId: e.target.value })}
                    className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none transition-all"
                  >
                    <option value="">No Meta App selected</option>
                    {formData.facebookMetaAppId && !availableModalApps.some(app => String(app.id) === formData.facebookMetaAppId) && (
                      <option value={formData.facebookMetaAppId}>Currently assigned Meta App</option>
                    )}
                    {availableModalApps.map((metaApp) => (
                      <option key={metaApp.id} value={metaApp.id}>
                        {metaApp.name}{metaApp.isDefault ? ' (default)' : ''}
                      </option>
                    ))}
                  </select>
                  <span className="block text-xs text-neutral-500">
                    {!modalOwnerId ? 'Enter the Facebook Page ID to load Meta Apps.'
                      : !modalAppsReady ? 'Loading Meta Apps…'
                        : modalMetaApps.failed ? 'Could not load Meta Apps. Existing selection will be kept.'
                          : 'Create apps from the Meta Apps page if this list is empty.'}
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
                    disabled={isConnecting || (!editingPage && !!modalOwnerId && !modalAppsReady)}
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

function metaAppsHref(page: FBPage | undefined, userId: string) {
  const query = new URLSearchParams();
  const owner = (page?.userId || userId).trim();
  if (owner) query.set('userId', owner);
  if (page?.pageId) query.set('pageId', page.pageId);
  return query.size ? `/accounts/facebook/meta-apps?${query}` : '/accounts/facebook/meta-apps';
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

function FacebookToolIcon({ icon }: { icon: "hub" | "queue_play_next" | "forum" | "travel_explore" | "download" }) {
  const paths = {
    hub: "M12 3v5m0 8v5M3 12h5m8 0h5M8 8h8v8H8z",
    queue_play_next: "M3 5h18v12H3z M8 21h8m-7-9h6m-3-3v6",
    forum: "M4 4h16v12H9l-5 4V4z M8 8h8m-8 4h5",
    travel_explore: "M3 5h18v14H3z M8 9l6 3-6 3z",
    download: "M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4",
  };
  return <svg className="sm-fb-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[icon]} /></svg>;
}

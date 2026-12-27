"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

interface FacebookMetaApp {
  id: number;
  userId: string;
  name: string;
  appId?: string;
  hasAppSecret: boolean;
  appSecretLength: number;
  verifyToken: string;
  webhookKey: string;
  callbackPath: string;
  graphApiVersion: string;
  isDefault: boolean;
  updatedAt: string;
}

interface ConnectedPage {
  id: number;
  pageId: string;
  userId: string;
  pageName: string;
  facebookMetaAppId: number | null;
}

interface MetaAppForm {
  id?: number;
  name: string;
  appId: string;
  appSecret: string;
  verifyToken: string;
  webhookKey: string;
  graphApiVersion: string;
  isDefault: boolean;
}

const EMPTY_FORM: MetaAppForm = {
  name: "",
  appId: "",
  appSecret: "",
  verifyToken: "",
  webhookKey: "",
  graphApiVersion: "v24.0",
  isDefault: false,
};

export default function FacebookMetaAppsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-neutral-400">Loading Meta Apps...</div>}>
      <FacebookMetaAppsContent />
    </Suspense>
  );
}

function FacebookMetaAppsContent() {
  const searchParams = useSearchParams();
  const initialUserId = searchParams.get("userId") || "";
  const initialPageId = searchParams.get("pageId") || "";
  const [pages, setPages] = useState<ConnectedPage[]>([]);
  const [selectedPageId, setSelectedPageId] = useState<number | null>(null);
  const [loadingPages, setLoadingPages] = useState(true);
  const [metaApps, setMetaApps] = useState<FacebookMetaApp[]>([]);
  const [form, setForm] = useState<MetaAppForm>(EMPTY_FORM);
  const [message, setMessage] = useState("");
  const [origin, setOrigin] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const appLoadRequest = useRef(0);
  const revealRequest = useRef(0);
  const [savedSecret, setSavedSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showVerifyToken, setShowVerifyToken] = useState(false);
  const [revealing, setRevealing] = useState(false);

  const selectedPage = pages.find((page) => page.id === selectedPageId);
  const effectiveUserId = selectedPage?.userId ?? "";
  const isEditing = Boolean(form.id);
  const hasSavedSecret = metaApps.some((app) => app.id === form.id && app.userId === effectiveUserId && app.hasAppSecret);

  const invalidateReveal = useCallback(() => { ++revealRequest.current; }, []);
  const invalidateAppLoad = useCallback(() => { ++appLoadRequest.current; }, []);

  const hideSensitiveValues = useCallback(() => {
    invalidateReveal();
    setSavedSecret("");
    setShowSecret(false);
    setShowVerifyToken(false);
    setRevealing(false);
  }, [invalidateReveal]);

  useEffect(() => {
    const onHidden = () => { if (document.hidden) hideSensitiveValues(); };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      invalidateReveal();
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [hideSensitiveValues, invalidateReveal]);

  useEffect(() => {
    if (!showSecret && !showVerifyToken) return;
    const timer = window.setTimeout(hideSensitiveValues, 30_000);
    return () => window.clearTimeout(timer);
  }, [showSecret, showVerifyToken, hideSensitiveValues]);

  const toggleSecret = async () => {
    if (showSecret) {
      hideSensitiveValues();
      return;
    }
    if (form.appSecret) {
      setShowSecret(true);
      return;
    }
    if (!form.id || !hasSavedSecret) return;
    const request = ++revealRequest.current;
    setRevealing(true);
    try {
      const result = await fetch('/api/smapi/FacebookMetaApps/' + form.id + '/app-secret', {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      if (!result.ok) throw new Error("Reveal failed");
      const data: { appSecret?: string } = await result.json();
      if (!data.appSecret) throw new Error("No saved secret");
      if (request !== revealRequest.current || document.hidden) return;
      setSavedSecret(data.appSecret);
      setShowSecret(true);
    } catch {
      if (request === revealRequest.current) setMessage("Could not show the saved app secret. Refresh and try again.");
    } finally {
      if (request === revealRequest.current) setRevealing(false);
    }
  };

  const resetForm = () => {
    hideSensitiveValues();
    setForm(EMPTY_FORM);
  };

  const editMetaApp = useCallback((metaApp: FacebookMetaApp, scroll = true) => {
    hideSensitiveValues();
    setForm({
      id: metaApp.id,
      name: metaApp.name,
      appId: metaApp.appId || "",
      appSecret: "",
      verifyToken: metaApp.verifyToken,
      webhookKey: metaApp.webhookKey,
      graphApiVersion: metaApp.graphApiVersion,
      isDefault: metaApp.isDefault,
    });
    if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
  }, [hideSensitiveValues]);

  const loadMetaApps = useCallback(async (page: ConnectedPage, preferId: number | null = page.facebookMetaAppId) => {
    const requestId = ++appLoadRequest.current;
    setIsLoading(true);
    setMessage("");
    setMetaApps([]);
    hideSensitiveValues();
    setForm(EMPTY_FORM);
    try {
      const response = await fetch("/api/smapi/FacebookMetaApps?userId=" + encodeURIComponent(page.userId), { cache: "no-store" });
      if (!response.ok) throw new Error("Meta app load failed");
      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error("Unexpected response");
      const apps = (data as FacebookMetaApp[]).filter((app) => app.userId === page.userId);
      if (requestId !== appLoadRequest.current) return;
      setMetaApps(apps);
      const linkedApp = apps.find((app) => app.id === preferId);
      if (linkedApp) editMetaApp(linkedApp, false);
      else if (preferId !== null) setMessage("The Page’s linked Meta App could not be loaded.");
    } catch {
      if (requestId === appLoadRequest.current) setMessage("Could not load this Page’s Meta Apps. Please refresh and try again.");
    } finally {
      if (requestId === appLoadRequest.current) setIsLoading(false);
    }
  }, [editMetaApp, hideSensitiveValues]);

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      // Fetch setup is deferred so navigation starts from a clean, batched UI state.
      await Promise.resolve();
      if (abort.signal.aborted) return;
      ++appLoadRequest.current;
      hideSensitiveValues();
      setLoadingPages(true);
      setIsLoading(false);
      setSelectedPageId(null);
      setPages([]);
      setMetaApps([]);
      setForm(EMPTY_FORM);
      setMessage("");
      setOrigin(window.location.origin);
      try {
        const response = await fetch("/api/smapi/Pages/facebook?view=meta-app-pages", {
          cache: "no-store",
          signal: abort.signal,
        });
        if (!response.ok) throw new Error("Page list failed");
        const data: unknown = await response.json();
        if (!Array.isArray(data) || abort.signal.aborted) return;
        const choices = (data as ConnectedPage[]).sort((a, b) => a.pageName.localeCompare(b.pageName) || a.id - b.id);
        const storedPage = window.localStorage.getItem("smapi_meta_app_page");
        const chosen = (initialPageId ? choices.find((p) => p.pageId === initialPageId && (!initialUserId || p.userId === initialUserId)) : undefined)
          ?? (initialUserId ? choices.find((p) => p.userId === initialUserId) : undefined)
          ?? choices.find((p) => String(p.id) === storedPage)
          ?? choices.find((p) => p.facebookMetaAppId !== null)
          ?? choices[0];
        setPages(choices);
        if (chosen) {
          setSelectedPageId(chosen.id);
          void loadMetaApps(chosen);
        }
      } catch {
        if (!abort.signal.aborted) setMessage("Could not load your connected Facebook Pages. Please refresh and try again.");
      } finally {
        if (!abort.signal.aborted) setLoadingPages(false);
      }
    })();
    return () => { abort.abort(); invalidateAppLoad(); };
  }, [initialPageId, initialUserId, loadMetaApps, hideSensitiveValues, invalidateAppLoad]);

  const changePage = (value: string) => {
    const page = pages.find((item) => String(item.id) === value);
    if (!page || isSaving) return;
    setSelectedPageId(page.id);
    window.localStorage.setItem("smapi_meta_app_page", String(page.id));
    void loadMetaApps(page);
  };

  const saveMetaApp = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage("");

    if (!selectedPage || isLoading) {
      setMessage("Select a Facebook Page first.");
      return;
    }

    if (!form.name.trim()) {
      setMessage("Meta App name is required.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(isEditing ? `/api/smapi/FacebookMetaApps/${form.id}` : "/api/smapi/FacebookMetaApps", {
        method: isEditing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: effectiveUserId,
          name: form.name.trim(),
          appId: form.appId.trim() || null,
          appSecret: form.appSecret.trim() || null,
          verifyToken: form.verifyToken.trim() || null,
          webhookKey: form.webhookKey.trim() || null,
          graphApiVersion: form.graphApiVersion.trim() || "v24.0",
          isDefault: form.isDefault,
        }),
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage(data.message || `Failed to save Meta App. Backend status ${response.status}.`);
        return;
      }

      await loadMetaApps(selectedPage, typeof data.metaApp?.id === "number" ? data.metaApp.id : selectedPage.facebookMetaAppId);
      setMessage(data.message || "Meta App saved.");
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setIsSaving(false);
    }
  };

  const deleteMetaApp = async (metaApp: FacebookMetaApp) => {
    if (!selectedPage || isSaving || isLoading || !window.confirm(`Delete Meta App "${metaApp.name}"?`)) {
      return;
    }

    setMessage("");
    try {
      const response = await fetch(`/api/smapi/FacebookMetaApps/${metaApp.id}`, {
        method: "DELETE",
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage(data.message || `Failed to delete Meta App. Backend status ${response.status}.`);
        return;
      }

      await loadMetaApps(selectedPage, metaApp.id === selectedPage.facebookMetaAppId ? null : selectedPage.facebookMetaAppId);
      setMessage(data.message || "Meta App deleted.");
    } catch {
      setMessage("Could not connect to the backend server.");
    }
  };

  const callbackUrlPreview = useMemo(() => {
    if (!origin) {
      return "";
    }

    const callbackPath = form.webhookKey
      ? `/api/smapi/FacebookWebhooks/meta/${encodeURIComponent(form.webhookKey.trim())}`
      : "/api/smapi/FacebookWebhooks/meta/{auto-generated}";

    return `${origin}${callbackPath}`;
  }, [form.webhookKey, origin]);

  const copyText = async (value: string, label: string) => {
    if (!value) {
      return;
    }

    await navigator.clipboard.writeText(value);
    setMessage(`${label} copied.`);
  };

  return (
    <div className="min-w-0 space-y-6 animate-in fade-in duration-700">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <Link href="/accounts/facebook" className="text-xs text-blue-300 hover:text-blue-200">← Facebook Pages</Link>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl mt-2">Meta Developer Apps</h1>
          <p className="mt-1 text-sm text-neutral-400">Select a connected Facebook Page to manage its linked Meta App.</p>
        </div>
        <label className="block w-full max-w-sm space-y-1">
          <span className="block text-sm font-semibold text-neutral-200">Facebook Page</span>
          <select
            value={selectedPageId === null ? "" : String(selectedPageId)}
            onChange={(event) => changePage(event.target.value)}
            disabled={loadingPages || isSaving || pages.length === 0}
            className="w-full rounded-lg border border-white/10 bg-black/50 px-4 py-3 text-base text-white focus:border-blue-500 focus:outline-none"
          >
            <option value="" disabled>{loadingPages ? "Loading Facebook Pages…" : pages.length ? "Choose a Facebook Page" : "No connected Facebook Pages"}</option>
            {pages.map((page) => <option key={page.id} value={page.id}>{page.pageName || "Unnamed Page"}</option>)}
          </select>
        </label>
      </div>

      {message && (
        <div className="rounded-lg border border-white/5 bg-black/30 px-4 py-3 text-sm text-neutral-300">
          {message}
        </div>
      )}

      <form onSubmit={saveMetaApp} aria-busy={isLoading} className="glass-panel rounded-xl border border-white/5 p-6 space-y-5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-white">{isLoading ? "Loading Meta App…" : isEditing ? "Edit Meta App" : "Add Meta App"}</h2>
            <p className="text-sm text-neutral-500 mt-1">
              {isLoading ? "Fetching saved settings for this Page." : isEditing && selectedPage ? `Editing Meta App settings for ${selectedPage.pageName}.` :
                selectedPage ? "Each Meta App gets its own callback URL and verify token." : "Select a connected Facebook Page to get started."}
            </p>
          </div>
          {isEditing && (
            <button
              type="button"
              onClick={resetForm}
              className="px-4 py-2 rounded-lg bg-white/5 text-sm font-bold text-white hover:bg-white/10 border border-white/5"
            >
              New App
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <label className="space-y-1 block">
            <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Display Name</span>
            <input
              required
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none"
              placeholder="My Meta App / Ayya Meta App"
            />
          </label>
          <label className="space-y-1 block">
            <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Meta App ID</span>
            <input
              value={form.appId}
              onChange={(event) => setForm({ ...form, appId: event.target.value })}
              className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none"
              placeholder="1234567890"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label htmlFor="meta-app-secret" className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">App Secret</label>
            <div className="flex min-w-0 gap-2">
              <input id="meta-app-secret" type={showSecret ? "text" : "password"}
                spellCheck={false} autoCapitalize="off" autoCorrect="off"
                value={savedSecret || form.appSecret} readOnly={Boolean(savedSecret)}
                onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
                onChange={(event) => {
                  if (revealing) hideSensitiveValues();
                  setForm({ ...form, appSecret: event.target.value });
                }}
                className="w-full min-w-0 bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-base text-white focus:border-blue-500 focus:outline-none"
                placeholder={hasSavedSecret ? "••••••••••••  Saved" : "Optional but recommended"}
                autoComplete="off" data-1p-ignore data-lpignore="true" />
              <button type="button" onClick={() => void toggleSecret()}
                disabled={revealing || (!form.appSecret && !hasSavedSecret)}
                aria-label={showSecret ? "Hide app secret" : "Show app secret"} aria-pressed={showSecret}
                className="grid w-11 shrink-0 place-items-center rounded-lg border border-white/10 disabled:opacity-40">
                <span aria-hidden="true" className="material-symbols-outlined text-lg">{showSecret ? "visibility_off" : "visibility"}</span>
              </button>
            </div>
            {savedSecret && <p className="text-xs text-neutral-500">Hide the saved value to enter a replacement.</p>}
          </div>
          <label className="space-y-1 block">
            <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Graph API Version</span>
            <input
              value={form.graphApiVersion}
              onChange={(event) => setForm({ ...form, graphApiVersion: event.target.value })}
              className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none"
              placeholder="v24.0"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label htmlFor="meta-verify-token" className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Verify Token</label>
            <div className="flex min-w-0 gap-2">
              <input id="meta-verify-token" type={showVerifyToken ? "text" : "password"} autoComplete="off" spellCheck={false}
                value={form.verifyToken}
                onChange={(event) => setForm({ ...form, verifyToken: event.target.value })}
                className="w-full min-w-0 bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-base text-white focus:border-blue-500 focus:outline-none"
                placeholder="Leave blank to auto-generate" />
              <button type="button" onClick={() => setShowVerifyToken(!showVerifyToken)} disabled={!form.verifyToken}
                aria-label={showVerifyToken ? "Hide verify token" : "Show verify token"} aria-pressed={showVerifyToken}
                className="grid w-11 shrink-0 place-items-center rounded-lg border border-white/10 disabled:opacity-40">
                <span aria-hidden="true" className="material-symbols-outlined text-lg">{showVerifyToken ? "visibility_off" : "visibility"}</span>
              </button>
            </div>
          </div>
          <label className="space-y-1 block">
            <span className="text-[10px] uppercase tracking-widest font-bold text-neutral-400 block">Webhook Key</span>
            <input
              value={form.webhookKey}
              onChange={(event) => setForm({ ...form, webhookKey: event.target.value })}
              className="w-full bg-black/50 border border-white/10 rounded-lg px-4 py-3 text-sm text-white focus:border-blue-500 focus:outline-none"
              placeholder="Leave blank to auto-generate"
            />
          </label>
        </div>

        <div className="rounded-lg border border-blue-500/10 bg-blue-500/5 px-4 py-4 text-sm text-blue-100 space-y-2">
          <p className="font-bold">Callback URL preview</p>
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <code className="flex-1 rounded bg-black/40 px-3 py-2 text-xs text-blue-100 break-all">
              {callbackUrlPreview || "Save the app to generate the callback URL."}
            </code>
            <button
              type="button"
              onClick={() => copyText(callbackUrlPreview, "Callback URL")}
              className="px-3 py-2 rounded bg-blue-600 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-50"
              disabled={!callbackUrlPreview}
            >
              Copy
            </button>
          </div>
        </div>

        <label className="flex items-center gap-3 rounded-lg border border-white/5 bg-black/30 px-4 py-3 text-sm text-neutral-200">
          <input
            checked={form.isDefault}
            onChange={(event) => setForm({ ...form, isDefault: event.target.checked })}
            type="checkbox"
            className="h-4 w-4 accent-blue-500"
          />
          Use as default Meta App for this user
        </label>

        <button
          type="submit"
          disabled={!selectedPage || isLoading || isSaving}
          className="w-full sm:w-auto px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-bold transition-all disabled:opacity-50"
        >
          {isSaving ? "Saving..." : isEditing ? "Save Meta App" : "Add Meta App"}
        </button>
      </form>

      <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {metaApps.map((metaApp) => {
          const callbackUrl = `${origin}${metaApp.callbackPath}`;
          return (
            <article key={metaApp.id} className="glass-panel rounded-xl border border-white/5 p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-xl font-bold text-white">{metaApp.name}</h3>
                    {metaApp.isDefault && (
                      <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold text-emerald-200">
                        DEFAULT
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-neutral-500 mt-1">App ID: {metaApp.appId || "Not set"}</p>
                  <p className="text-xs text-neutral-500">Secret: {metaApp.hasAppSecret ? `Saved (${metaApp.appSecretLength} chars)` : "Not set"}</p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => editMetaApp(metaApp)}
                    className="px-3 py-2 rounded bg-white/5 text-xs font-bold text-white hover:bg-white/10 border border-white/5"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteMetaApp(metaApp)}
                    className="px-3 py-2 rounded bg-red-500/10 text-xs font-bold text-red-200 hover:bg-red-500/20 border border-red-500/20"
                  >
                    Delete
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-[10px] uppercase tracking-widest font-bold text-neutral-400">Meta Callback URL</p>
                <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                  <code className="flex-1 rounded bg-black/40 px-3 py-2 text-xs text-neutral-200 break-all">{callbackUrl}</code>
                  <button
                    type="button"
                    onClick={() => copyText(callbackUrl, "Callback URL")}
                    className="px-3 py-2 rounded bg-white/5 text-xs font-bold text-white hover:bg-white/10 border border-white/5"
                  >
                    Copy
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-[10px] uppercase tracking-widest font-bold text-neutral-400">Verify Token</p>
                <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                  <code className="flex-1 rounded bg-black/40 px-3 py-2 text-xs text-neutral-200 break-all">{metaApp.verifyToken ? "••••••••••••  Saved" : "Not set"}</code>
                  <button
                    type="button"
                    onClick={() => copyText(metaApp.verifyToken, "Verify token")}
                    className="px-3 py-2 rounded bg-white/5 text-xs font-bold text-white hover:bg-white/10 border border-white/5"
                  >
                    Copy
                  </button>
                </div>
              </div>
            </article>
          );
        })}

        {metaApps.length === 0 && (
          <div className="rounded-xl border border-white/5 bg-black/20 px-4 py-12 text-center text-sm text-neutral-500 xl:col-span-2">
            No Meta Developer Apps saved for this User ID yet.
          </div>
        )}
      </section>
    </div>
  );
}

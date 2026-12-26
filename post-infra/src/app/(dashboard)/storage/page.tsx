"use client";

import './storage-editorial.css';
import React, { useCallback, useEffect, useMemo, useState } from "react";

interface StorageEntry {
  name: string;
  relativePath: string;
  kind: "folder" | "file";
  sizeBytes: number;
  modifiedAtUtc: string;
  childCount?: number | null;
}

interface StorageBrowserResponse {
  rootName: string;
  currentPath: string;
  parentPath?: string | null;
  sizeBytes: number;
  entries: StorageEntry[];
}

export default function StorageManagerPage() {
  const [currentPath, setCurrentPath] = useState("");
  const [browserData, setBrowserData] = useState<StorageBrowserResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [deletingPath, setDeletingPath] = useState("");
  const [message, setMessage] = useState("");

  const loadStorage = useCallback(async (nextPath = currentPath) => {
    setIsLoading(true);
    setMessage("");

    try {
      const query = nextPath ? `?path=${encodeURIComponent(nextPath)}` : "";
      const response = await fetch(`/api/smapi/StorageBrowser${query}`);
      const data = await response.json();

      if (!response.ok) {
        setMessage(data?.message || `Could not load storage. Backend status ${response.status}.`);
        return;
      }

      setBrowserData(data as StorageBrowserResponse);
      setCurrentPath((data as StorageBrowserResponse).currentPath || "");
    } catch {
      setMessage("Could not connect to the backend storage browser.");
    } finally {
      setIsLoading(false);
    }
  }, [currentPath]);

  useEffect(() => {
    void loadStorage("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const breadcrumbs = useMemo(() => {
    const parts = currentPath.split("/").filter(Boolean);
    const items = [{ name: browserData?.rootName || "downloads", path: "" }];

    let path = "";
    for (const part of parts) {
      path = path ? `${path}/${part}` : part;
      items.push({ name: part, path });
    }

    return items;
  }, [browserData?.rootName, currentPath]);

  const deleteEntry = async (entry: StorageEntry) => {
    const label = entry.kind === "folder"
      ? `folder "${entry.name}" and everything inside it`
      : `file "${entry.name}"`;
    const confirmed = window.confirm(`Delete ${label} permanently from VPS storage? Database records will stay, but local video files will be removed.`);

    if (!confirmed) {
      return;
    }

    setDeletingPath(entry.relativePath);
    setMessage("");

    try {
      const response = await fetch(`/api/smapi/StorageBrowser/entry?path=${encodeURIComponent(entry.relativePath)}`, {
        method: "DELETE"
      });
      const data = await response.json();

      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Delete failed. Backend status ${response.status}.`);
        return;
      }

      setMessage(data.message || "Storage item deleted.");
      await loadStorage(currentPath);
    } catch {
      setMessage("Could not connect to the backend storage browser.");
    } finally {
      setDeletingPath("");
    }
  };

  const entries = browserData?.entries || [];
  const folders = entries.filter((entry) => entry.kind === "folder").length;
  const files = entries.filter((entry) => entry.kind === "file").length;

  return (
    <div className="sm-editorial-storage min-w-0 space-y-6 animate-in fade-in duration-700">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Storage Manager</h1>
          <p className="mt-1 text-sm text-neutral-400">
            Browse local VPS video folders, check GB usage by client/page, and delete files or folders when needed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadStorage(currentPath)}
          disabled={isLoading}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-white px-4 py-3 text-sm font-bold text-black hover:bg-neutral-200 disabled:opacity-50"
        >
          <span className={`material-symbols-outlined text-sm ${isLoading ? "animate-spin" : ""}`}>sync</span>
          {isLoading ? "Refreshing" : "Refresh"}
        </button>
      </div>

      {message && (
        <div className="rounded-lg border border-white/5 bg-black/30 px-4 py-3 text-sm text-neutral-300">
          {message}
        </div>
      )}

      <div className="sm-storage-summary">
        <MetricCard title="Current Folder" value={formatStorage(browserData?.sizeBytes ?? 0)} icon="database" />
        <MetricCard title="Folders" value={String(folders)} icon="folder" />
        <MetricCard title="Files" value={String(files)} icon="movie" />
      </div>

      <div className="glass-panel rounded-xl border border-white/5 overflow-hidden">
        <div className="border-b border-white/5 p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {breadcrumbs.map((breadcrumb, index) => (
              <React.Fragment key={breadcrumb.path || "root"}>
                {index > 0 && <span className="text-neutral-600">/</span>}
                <button
                  type="button"
                  onClick={() => loadStorage(breadcrumb.path)}
                  className={`rounded px-2 py-1 transition-colors ${
                    index === breadcrumbs.length - 1
                      ? "bg-blue-500/10 text-blue-200"
                      : "text-neutral-400 hover:bg-white/5 hover:text-white"
                  }`}
                >
                  {breadcrumb.name}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500">
            <span className="inline-flex items-center gap-1">
              <span className="material-symbols-outlined text-sm">shield_lock</span>
              Delete is locked to the configured downloads folder only.
            </span>
            {browserData?.parentPath !== null && browserData?.parentPath !== undefined && (
              <button
                type="button"
                onClick={() => loadStorage(browserData.parentPath || "")}
                className="inline-flex items-center gap-1 rounded border border-white/10 px-3 py-1.5 text-neutral-300 hover:bg-white/5 hover:text-white"
              >
                <span className="material-symbols-outlined text-sm">arrow_upward</span>
                Up one folder
              </button>
            )}
          </div>
        </div>

<div className="sm-storage-workspace p-3 sm:p-4">
          <aside className="sm-workspace-panel" aria-label="Folders">
            <div className="sm-panel-heading"><div><h2>Folders</h2><p>Browse this location</p></div><span className="sm-index-count">{folders}</span></div>
            <ul className="sm-folder-list">
              {entries.filter((entry) => entry.kind === "folder").map((entry) => (
                <li key={entry.relativePath} className="sm-folder-line">
                  <button type="button" className="sm-folder-link" onClick={() => loadStorage(entry.relativePath)}>
                    <span aria-hidden="true" className="material-symbols-outlined">folder</span>
                    <span className="min-w-0"><span className="sm-folder-name">{entry.name}</span><span className="sm-folder-size">{formatStorage(entry.sizeBytes)} · {formatDate(entry.modifiedAtUtc)}</span></span>
                  </button>
                  <button type="button" title="Delete folder" aria-label={`Delete folder ${entry.name}`} onClick={() => deleteEntry(entry)} disabled={deletingPath === entry.relativePath} className="sm-ui-button sm-ui-danger"><span aria-hidden="true" className="material-symbols-outlined text-sm">delete</span></button>
                </li>
              ))}
            </ul>
            {!isLoading && folders === 0 && <p className="sm-empty-copy">No subfolders here.</p>}
          </aside>
          <section className="sm-workspace-panel overflow-hidden" aria-label="Files">
            <div className="sm-panel-heading"><div><h2>Files</h2><p>Contents of this folder</p></div><span className="sm-index-count">{files}</span></div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[500px] text-left text-sm">
                <thead className="text-xs text-neutral-500"><tr><th className="px-4 py-3">File</th><th className="px-4 py-3">Size</th><th className="px-4 py-3">Modified</th><th className="px-4 py-3 text-right">Action</th></tr></thead>
                <tbody className="divide-y divide-white/10">
                  {entries.filter((entry) => entry.kind === "file").map((entry) => (
                    <tr key={entry.relativePath}>
                      <td className="px-4 py-3"><strong className="block max-w-[340px] truncate">{entry.name}</strong><span className="block max-w-[340px] truncate text-xs text-neutral-500">{entry.relativePath}</span></td>
                      <td className="px-4 py-3">{formatStorage(entry.sizeBytes)}</td>
                      <td className="px-4 py-3 text-neutral-500">{formatDate(entry.modifiedAtUtc)}</td>
                      <td className="px-4 py-3 text-right"><button type="button" onClick={() => deleteEntry(entry)} disabled={deletingPath === entry.relativePath} className="sm-ui-button sm-ui-danger">{deletingPath === entry.relativePath ? "Deleting" : "Delete"}</button></td>
                    </tr>
                  ))}
                  {!isLoading && files === 0 && <tr><td colSpan={4} className="px-4 py-12 text-center text-sm text-neutral-500">No files in this folder.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function MetricCard({ title, value, icon }: { title: string; value: string; icon: string }) {
  return (
    <div className="glass-panel rounded-xl border border-white/5 p-6">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-[10px] font-bold uppercase tracking-widest text-neutral-500">{title}</p>
        <span className="material-symbols-outlined text-neutral-500">{icon}</span>
      </div>
      <p className="text-3xl font-bold text-white">{value}</p>
    </div>
  );
}

function formatStorage(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 GB";
  }

  const gb = bytes / 1024 / 1024 / 1024;
  if (gb >= 0.01) {
    return `${gb >= 10 ? gb.toFixed(1) : gb.toFixed(2)} GB`;
  }

  const mb = bytes / 1024 / 1024;
  return `${Math.max(mb, 0.01).toFixed(2)} MB`;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return date.toLocaleString();
}

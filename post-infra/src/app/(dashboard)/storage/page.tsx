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
    <div className="sm-editorial-storage">
      <header className="sm-storage-header">
        <div className="sm-storage-title">
          <h1>Storage Manager</h1>
          <nav className="sm-storage-path" aria-label="Storage path">
            {breadcrumbs.map((breadcrumb, index) => (
              <React.Fragment key={breadcrumb.path || "root"}>
                {index > 0 && <span aria-hidden="true">/</span>}
                <button
                  type="button"
                  aria-current={index === breadcrumbs.length - 1 ? "location" : undefined}
                  onClick={() => loadStorage(breadcrumb.path)}
                >
                  {breadcrumb.name}
                </button>
              </React.Fragment>
            ))}
          </nav>
        </div>
        <div className="sm-storage-header-actions">
          <dl className="sm-storage-summary">
            <div><dt>Folder Size</dt><dd>{formatStorage(browserData?.sizeBytes ?? 0)}</dd></div>
            <div><dt>Folders</dt><dd>{folders}</dd></div>
            <div><dt>Files</dt><dd>{files}</dd></div>
          </dl>
          <button type="button" onClick={() => loadStorage(currentPath)} disabled={isLoading} className="sm-ui-button">
            <span aria-hidden="true" className={`material-symbols-outlined ${isLoading ? "animate-spin" : ""}`}>sync</span>
            {isLoading ? "Refreshing" : "Refresh"}
          </button>
        </div>
      </header>

      {message && <p className="sm-storage-message" role="status">{message}</p>}

      <div className="sm-storage-browser">
        <aside className="sm-storage-folders" aria-labelledby="sm-folder-heading">
          <h2 id="sm-folder-heading">Folders ({folders})</h2>
          <ul className="sm-storage-folder-scroll" tabIndex={folders > 0 ? 0 : undefined} aria-labelledby="sm-folder-heading">
            {entries.filter((entry) => entry.kind === "folder").map((entry) => (
              <li key={entry.relativePath} className="sm-storage-folder-row">
                <button type="button" className="sm-storage-folder-open" onClick={() => loadStorage(entry.relativePath)}>
                  <span aria-hidden="true" className="material-symbols-outlined">folder</span>
                  <span className="sm-storage-folder-name">{entry.name}</span>
                  <span className="sm-storage-number">{formatStorage(entry.sizeBytes)}</span>
                </button>
                <button type="button" title={`Delete folder ${entry.name}`} aria-label={`Delete folder ${entry.name}`} onClick={() => deleteEntry(entry)} disabled={deletingPath === entry.relativePath} className="sm-storage-delete">
                  <span aria-hidden="true" className="material-symbols-outlined">delete</span>
                </button>
              </li>
            ))}
          </ul>
          {!isLoading && folders === 0 && <p className="sm-storage-empty">No subfolders here.</p>}
        </aside>
        <section className="sm-storage-files" aria-label="Files in folder">
          <table>
            <thead><tr><th scope="col">File</th><th scope="col">Modified</th><th scope="col">Size</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {entries.filter((entry) => entry.kind === "file").map((entry) => (
                <tr key={entry.relativePath}>
                  <td><span className="sm-storage-file-name" title={entry.relativePath}>
                    <span aria-hidden="true" className="material-symbols-outlined">{storageFileIcon(entry.name)}</span>
                    {entry.name}
                  </span></td>
                  <td className="sm-storage-number">{formatDate(entry.modifiedAtUtc)}</td>
                  <td className="sm-storage-number">{formatStorage(entry.sizeBytes)}</td>
                  <td><button type="button" title={`Delete ${entry.name}`} aria-label={deletingPath === entry.relativePath ? `Deleting ${entry.name}` : `Delete ${entry.name}`} onClick={() => deleteEntry(entry)} disabled={deletingPath === entry.relativePath} className="sm-storage-delete">
                    <span aria-hidden="true" className={`material-symbols-outlined ${deletingPath === entry.relativePath ? "animate-spin" : ""}`}>{deletingPath === entry.relativePath ? "sync" : "delete"}</span>
                  </button></td>
                </tr>
              ))}
              {!isLoading && files === 0 && <tr><td colSpan={4} className="sm-storage-empty">No files in this folder.</td></tr>}
            </tbody>
          </table>
        </section>
      </div>

      <footer className="sm-storage-note">
        <span><span aria-hidden="true" className="material-symbols-outlined">shield_lock</span> Delete is locked to the configured downloads folder only.</span>
        {browserData?.parentPath !== null && browserData?.parentPath !== undefined && (
          <button type="button" onClick={() => loadStorage(browserData.parentPath || "")} className="sm-ui-button">
            <span aria-hidden="true" className="material-symbols-outlined">arrow_upward</span>
            Up one folder
          </button>
        )}
      </footer>
    </div>
  );
}

function storageFileIcon(name: string) {
  if (/\.(mp4|mov|webm|mkv|avi)$/i.test(name)) return "movie";
  if (/\.(jpe?g|png|gif|webp|avif)$/i.test(name)) return "image";
  return "draft";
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

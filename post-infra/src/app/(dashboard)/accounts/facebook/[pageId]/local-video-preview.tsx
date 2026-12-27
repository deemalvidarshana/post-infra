"use client";

import { useEffect, useId, useRef, useState } from "react";
import { localVideoPath } from "./local-video-copy-check";
import "./local-video-preview.css";

type Preview = {
  label: string;
  sources: string[];
  lookup?: { userId: string; pageId: string; postId: number };
};

export function useLocalVideoPreview(scope: string) {
  const [selection, setSelection] = useState<{ scope: string; preview: Preview } | null>(null);
  const preview = selection?.scope === scope ? selection.preview : null;
  return {
    open: (label: string, keys: (string | null | undefined)[], lookup?: Preview["lookup"]) => {
      const sources = [...new Set(keys.map(localVideoPath).filter((path): path is string => !!path))];
      setSelection({ scope, preview: { label, sources, lookup } });
    },
    panel: preview && <VideoPreview preview={preview} onClose={() => setSelection(null)} />,
  };
}

function VideoPreview({ preview, onClose }: { preview: Preview; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [ready, setReady] = useState(!preview.lookup);
  const [sourceIndex, setSourceIndex] = useState(0);
  const [lookupFailed, setLookupFailed] = useState(false);
  const { lookup, sources } = preview;
  const source = ready && !lookupFailed ? sources[sourceIndex] : undefined;
  const original = source ?? (ready && !lookupFailed ? sources[0] : undefined);

  function tryNextSource() {
    // Ignore late events from a video element that has already been replaced.
    setSourceIndex((index) => index === sourceIndex ? index + 1 : index);
  }

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  useEffect(() => {
    if (!lookup || !sources.length) return;
    const controller = new AbortController();
    const { userId, pageId, postId } = lookup;
    const params = new URLSearchParams({ userId, pageId });
    async function verifyDownload() {
      try {
        const response = await fetch(`/api/smapi/FacebookS3Uploads/facebook/reels/${postId}/url?${params}`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        const result = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setLookupFailed(result?.success !== true);
      } catch {
        if (!controller.signal.aborted) setLookupFailed(true);
      } finally {
        if (!controller.signal.aborted) setReady(true);
      }
    }
    void verifyDownload();
    return () => controller.abort();
  }, [lookup, sources.length]);

  return (
    <dialog ref={dialog} className="sm-video-preview" aria-labelledby={titleId} onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      <div className="sm-video-preview__inner">
        <header className="sm-video-preview__header">
          <div>
            <p>LOCAL VIDEO</p>
            <h2 id={titleId}>{preview.label}</h2>
          </div>
          <button type="button" className="sm-q-button sm-ql-icon-button" autoFocus
            aria-label="Close video preview" onClick={() => dialog.current?.close()}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
        </header>
        {source ? (
          <video key={source} src={source} controls autoPlay muted playsInline preload="metadata"
            aria-label={preview.label}
            onLoadedData={(event) => {
              // Some browsers keep playing AAC from an HEVC MP4 but expose no picture.
              if (!event.currentTarget.videoWidth) tryNextSource();
            }}
            onError={tryNextSource} />
        ) : (
          <p className="sm-video-preview__message" role="status">
            {sources.length && !ready ? "Loading local video…" :
              original ? "This browser could not play the original video. Download it and open it in an HEVC-capable player such as VLC. If the download fails, the local file may already have been removed." :
              "The original local video is no longer available."}
          </p>
        )}
        {original && <p>
          <a className="sm-q-button" href={original} download>Download original video</a>
        </p>}
      </div>
    </dialog>
  );
}

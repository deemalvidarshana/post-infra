"use client";

import { useState } from "react";

type CopyState = "unchecked" | "checking" | "present" | "missing" | "unknown";
const copyLabel: Record<CopyState, string> = {
  unchecked: "Check VPS video copy",
  checking: "Checking VPS video copy…",
  present: "VPS video copy exists. Click to check again.",
  missing: "No video file on the VPS. Click to check again.",
  unknown: "Could not check the VPS video copy. Click to retry.",
};

export function LocalVideoCopyCheck({ storageKeys }: { storageKeys: (string | null | undefined)[] }) {
  const paths = [...new Set(storageKeys.flatMap((key) => {
    const path = localVideoPath(key);
    return path ? [path] : [];
  }))];

  return <CopyCheck key={JSON.stringify(paths)} paths={paths} />;
}

function CopyCheck({ paths }: { paths: string[] }) {
  const [state, setState] = useState<CopyState>("unchecked");
  const label = paths.length > 0 ? copyLabel[state] : "No local video copy recorded";

  async function check() {
    if (!paths.length || state === "checking") return;
    setState("checking");
    let unknown = false;
    for (const path of paths) {
      try {
        const result = await fetch(path, {
          headers: { Range: "bytes=0-0" },
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        const present = (result.status === 206 || result.status === 200)
          && result.headers.get("content-type")?.startsWith("video/");
        // Inspect headers only; never read or play the video.
        void result.body?.cancel().catch(() => undefined);
        if (present) {
          setState("present");
          return;
        }
        if (result.status !== 404) unknown = true;
      } catch {
        unknown = true;
      }
    }
    setState(unknown ? "unknown" : "missing");
  }

  const pathData = !paths.length || state === "missing"
    ? "M15 17l5 5m0-5-5 5" : state === "present"
      ? "m15 19 2 2 4-4" : "M17 18h.01m2 0h.01";
  return (
    <>
      <button
        type="button"
        className="sm-q-button sm-ql-icon-button sm-ql-copy-icon"
        style={{ color: !paths.length || state === "missing" ? "#942e2b" : state === "present" ? "var(--sm-accent)" : "var(--sm-muted)" }}
        disabled={state === "checking"}
        aria-disabled={!paths.length || state === "checking"}
        onClick={() => void check()}
        aria-label={label}
        title={label}
      >
        <svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.65"
          viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5h16v9H4zM4 9h16M7 11.5h.01" />
          <path d={pathData} />
        </svg>
      </button>
      <span className="sr-only" role="status">{state !== "unchecked" ? label : ""}</span>
    </>
  );
}

export function localVideoPath(key: string | null | undefined) {
  if (!key?.trim()) return null;
  const segments = key.trim().split(String.fromCharCode(92)).join("/").split("/");
  if (segments.some((segment) =>
    !segment || segment === "." || segment === ".." || segment.includes(":")
      || [...segment].some((character) => character.charCodeAt(0) < 32)
  )) return null;
  return "/api/smapi/FacebookS3Uploads/local/" + segments.map(encodeURIComponent).join("/");
}

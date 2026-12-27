"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

type CopyState = "unchecked" | "checking" | "present" | "missing" | "unknown";
type Result = "present" | "missing" | "unknown";

const copyLabel: Record<CopyState, string> = {
  unchecked: "Check VPS video copy",
  checking: "Checking VPS video copy",
  present: "Local video available on the VPS. Click to check again.",
  missing: "No local video on the VPS. Click to check again.",
  unknown: "VPS video availability could not be verified. Click to retry.",
};

// Only check visible rows, and limit parallel calls to the existing media route.
const probes = new Map<string, Promise<Result>>();
const waiting: (() => void)[] = [];
let active = 0;
function drain() {
  while (active < 4 && waiting.length) {
    active++;
    waiting.shift()!();
  }
}
function probe(path: string): Promise<Result> {
  const pending = probes.get(path);
  if (pending) return pending;
  const request = new Promise<Result>((resolve) => {
    waiting.push(() => {
      void (async () => {
        try {
          const response = await fetch(path, {
            headers: { Range: "bytes=0-0" },
            cache: "no-store",
            signal: AbortSignal.timeout(8000),
          });
          void response.body?.cancel().catch(() => undefined);
          resolve((response.status === 206 || response.status === 200) &&
            response.headers.get("content-type")?.startsWith("video/")
            ? "present" : response.status === 404 ? "missing" : "unknown");
        } catch {
          resolve("unknown");
        } finally {
          active--;
          probes.delete(path);
          drain();
        }
      })();
    });
  });
  probes.set(path, request);
  drain();
  return request;
}

export function LocalVideoCopyCheck({ storageKeys, children }: {
  storageKeys: (string | null | undefined)[];
  children?: ReactNode;
}) {
  const paths = [...new Set(storageKeys.map(localVideoPath).filter((path): path is string => !!path))];
  const pathKey = JSON.stringify(paths);
  return <CopyCheck key={pathKey} pathKey={pathKey}>{children}</CopyCheck>;
}

function CopyCheck({ pathKey, children }: { pathKey: string; children?: ReactNode }) {
  const [state, setState] = useState<CopyState>("unchecked");
  const button = useRef<HTMLButtonElement>(null);
  const running = useRef(false);
  const mounted = useRef(false);
  const hasPaths = pathKey !== "[]";
  const shownState = hasPaths ? state : "missing";
  const label = hasPaths ? copyLabel[shownState] : "No local video copy recorded";

  const check = useCallback(async (manual = false) => {
    if (!hasPaths || running.current) return;
    running.current = true;
    if (manual) setState("checking");
    else setState((prior) => prior === "unchecked" ? "checking" : prior);
    let result: Result = "missing";
    for (const path of JSON.parse(pathKey) as string[]) {
      if (!mounted.current) break;
      const next = await probe(path);
      if (next === "present") {
        result = next;
        break;
      }
      if (next === "unknown") result = next;
    }
    running.current = false;
    if (mounted.current) setState(result);
  }, [hasPaths, pathKey]);

  useEffect(() => {
    mounted.current = true;
    let visible = false;
    let observer: IntersectionObserver | undefined;
    if (hasPaths && button.current) {
      if (typeof IntersectionObserver === "undefined") {
        visible = true;
        void check();
      } else {
        observer = new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          if (visible) void check();
        });
        observer.observe(button.current);
      }
    }
    const timer = hasPaths ? window.setInterval(() => {
      if (visible && !document.hidden) void check();
    }, 30000) : undefined;
    return () => {
      mounted.current = false;
      observer?.disconnect();
      window.clearInterval(timer);
    };
  }, [check, hasPaths]);

  const pathData = shownState === "missing" ? "M15 17l5 5m0-5-5 5"
    : shownState === "present" ? "m15 19 2 2 4-4"
    : shownState === "unknown" ? "M16 17a2 2 0 1 1 3 2c-1 .5-1 1-1 1m0 2h.01"
    : shownState === "checking" ? "M18 16v4l2 1M22 19a4 4 0 1 1-8 0 4 4 0 1 1 8 0"
    : "M15 19h.01m3 0h.01m3 0h.01";
  return (
    <>
      <button
        ref={button}
        type="button"
        className="sm-q-button sm-ql-icon-button sm-ql-copy-icon"
        style={{ color: shownState === "missing" ? "#942e2b" : shownState === "present" ? "var(--sm-accent)" : "var(--sm-muted)" }}
        aria-disabled={!hasPaths || state === "checking"}
        onClick={() => { if (hasPaths) void check(true); }}
        aria-label={label}
        title={label}
      >
        <svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.65"
          viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5h16v9H4zM4 9h16M7 11.5h.01" />
          <path d={pathData} />
        </svg>
      </button>
      {shownState === "present" ? children : null}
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

"use client";

import './comments-editorial.css';
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";

interface AutoReplySettings {
  userId: string;
  pageId: string;
  enabled: boolean;
  autoLikeAfterReply?: boolean;
  mode: "ManualApproval" | "Auto";
  prompt: string;
  tone: string;
  language: string;
  maxRepliesPerPostPerDay: number;
  ignoreKeywords?: string;
  escalationKeywords?: string;
  graphApiVersion: string;
  updatedAt?: string;
}

interface CommentEvent {
  id: number;
  userId: string;
  pageId: string;
  postId?: string;
  commentId: string;
  parentCommentId?: string;
  commentText?: string;
  mediaKind?: "sticker" | "attachment";
  commentAuthorName?: string;
  verb: string;
  status: string;
  generatedReply?: string;
  replyCommentId?: string;
  skipReason?: string;
  errorMessage?: string;
  attempts: number;
  receivedAt: string;
  processedAt?: string;
}

const COMMENTS_PER_PAGE = 5;

const DEFAULT_SETTINGS: AutoReplySettings = {
  userId: "",
  pageId: "",
  enabled: false,
  autoLikeAfterReply: false,
  mode: "ManualApproval",
  prompt: "Reply as the Facebook Page. Be helpful, natural, and short. Answer only what the commenter asked. Do not mention that you are AI.",
  tone: "Friendly",
  language: "Sinhala/English",
  maxRepliesPerPostPerDay: 0,
  graphApiVersion: "v24.0",
};

interface PageOption {
  pageId: string;
  pageName: string;
  userId: string;
}

function pageKey(page: PageOption) {
  return JSON.stringify([page.pageId, page.userId]);
}

export default function FacebookCommentsPage() {
  const params = useParams<{ pageId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const routePageId = useMemo(() => safeDecode(params.pageId), [params.pageId]);
  const routeUserId = searchParams.get("userId")?.trim() || "";
  const [pages, setPages] = useState<PageOption[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [storedOwner, setStoredOwner] = useState("");
  const [pendingPage, setPendingPage] = useState<PageOption>();
  const [isNavigating, startTransition] = useTransition();

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/smapi/Pages/facebook", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load connected pages.");
        const data = await response.json() as unknown;
        if (!Array.isArray(data)) throw new Error("Could not read connected pages.");
        if (controller.signal.aborted) return;
        try { setStoredOwner(window.localStorage.getItem("smapi_user_id") || ""); } catch {}
        const verified = data.flatMap((entry: Partial<PageOption> | null) => {
          if (typeof entry?.pageId !== "string" || !entry.pageId || typeof entry.userId !== "string" || !entry.userId) return [];
          const pageName = typeof entry.pageName === "string" && entry.pageName.trim() ? entry.pageName : "Page " + entry.pageId;
          return [{ pageId: entry.pageId, userId: entry.userId, pageName }];
        });
        setPages(verified);
        setCatalogError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true);
      });
    return () => controller.abort();
  }, [catalogAttempt]);

  const matches = pages?.filter((page) => page.pageId === routePageId) ?? [];
  const currentPage = routeUserId
    ? matches.find((page) => page.userId === routeUserId)
    : matches.find((page) => page.userId === storedOwner) ?? (matches.length === 1 ? matches[0] : undefined);
  const displayedPage = isNavigating ? pendingPage || currentPage : currentPage;
  const pageLabel = displayedPage?.pageName || "Facebook Page";

  return (
    <div className="sm-editorial-replies">
      <header className="sm-ar-header">
        <nav className="sm-ar-crumbs" aria-label="Breadcrumb">
          <Link href="/accounts/facebook">Facebook</Link>
          <span aria-hidden="true">/</span>
          <Link href="/accounts/facebook">{pageLabel}</Link>
          <span aria-hidden="true">/</span>
          <strong aria-current="page">Auto Replies</strong>
        </nav>
        <div className="sm-ar-title-row">
          <div>
            <h1>Facebook Auto Replies</h1>
            <p>{pageLabel} · Per-page AI comment automation settings and approval inbox.</p>
          </div>
          <div className="sm-ar-page-tools">
            <label className="sm-ar-field">
              <span>Facebook Page</span>
              <select value={displayedPage ? pageKey(displayedPage) : ""} disabled={!pages?.length}
                onChange={(event) => {
                  const page = pages?.find((option) => pageKey(option) === event.target.value);
                  if (!page) return;
                  setPendingPage(page);
                  startTransition(() => {
                    router.push("/accounts/facebook/" + encodeURIComponent(page.pageId) + "/comments?userId=" + encodeURIComponent(page.userId));
                  });
                }}>
                <option value="" disabled>{pages ? (pages.length ? "Choose a page" : "No connected pages") : "Loading pages… "}</option>
                {pages?.map((page) => {
                  const duplicates = pages.filter((candidate) => candidate.pageName === page.pageName);
                  const duplicateId = duplicates.some((candidate) => candidate.pageId === page.pageId && candidate.userId !== page.userId);
                  return <option key={pageKey(page)} value={pageKey(page)}>{page.pageName}{duplicates.length > 1 ? " · " + (duplicateId ? page.userId : page.pageId) : ""}</option>;
                })}
              </select>
            </label>
            {displayedPage && (
              <Link className="sm-ar-button" href={"/accounts/facebook/" + encodeURIComponent(displayedPage.pageId) + "/queue?userId=" + encodeURIComponent(displayedPage.userId)}>Upload Queue</Link>
            )}
          </div>
        </div>
      </header>

      {catalogError ? (
        <p className="sm-ar-message" role="status">Could not load connected Facebook pages. <button type="button" className="sm-ar-button" onClick={() => { setCatalogError(false); setCatalogAttempt((attempt) => attempt + 1); }}>Retry</button></p>
      ) : isNavigating || !pages ? (
        <p className="sm-ar-message" role="status">{isNavigating ? "Loading this page…" : "Loading connected Facebook pages…"}</p>
      ) : currentPage ? (
        <AutoRepliesWorkspace key={pageKey(currentPage)} page={currentPage} />
      ) : (
        <p className="sm-ar-message" role="status">{pages.length ? "Choose a connected Facebook Page to load its settings and comments." : "Connect a Facebook Page before managing auto replies."}</p>
      )}
    </div>
  );
}

function AutoRepliesWorkspace({ page }: { page: PageOption }) {
  const routePageId = page.pageId;
  const effectiveUserId = page.userId;
  const [settings, setSettings] = useState<AutoReplySettings>({ ...DEFAULT_SETTINGS, pageId: routePageId });
  const [events, setEvents] = useState<CommentEvent[]>([]);
  const [inboxPage, setInboxPage] = useState(1);
  const [totalEvents, setTotalEvents] = useState(0);
  const [message, setMessage] = useState("");
  const [inboxError, setInboxError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isInboxLoading, setIsInboxLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const inboxRequest = useRef<AbortController | null>(null);
  const pageCount = Math.max(1, Math.ceil(totalEvents / COMMENTS_PER_PAGE));
  const firstComment = (inboxPage - 1) * COMMENTS_PER_PAGE;

  const loadSettings = useCallback(async (signal?: AbortSignal) => {
    setIsLoading(true);
    try { window.localStorage.setItem("smapi_user_id", effectiveUserId); } catch {}

    try {
      const url = "/api/smapi/FacebookWebhooks/settings/" + encodeURIComponent(effectiveUserId) + "/" + encodeURIComponent(routePageId);
      const response = await fetch(url, { signal, cache: "no-store" });
      if (signal?.aborted) return;
      if (!response.ok) {
        setMessage("Could not load settings. Backend status " + response.status + ".");
        return;
      }

      const loaded = await response.json() as AutoReplySettings;
      if (!signal?.aborted) setSettings({
        ...DEFAULT_SETTINGS,
        ...loaded,
        userId: effectiveUserId,
        pageId: routePageId,
      });
    } catch {
      if (!signal?.aborted) setMessage("Could not connect to the backend server.");
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, [effectiveUserId, routePageId]);

  const loadInbox = useCallback(async (nextPage: number) => {
    inboxRequest.current?.abort();
    const request = new AbortController();
    inboxRequest.current = request;
    setIsInboxLoading(true);
    setInboxError("");

    try {
      async function fetchPage(pageNumber: number) {
        const query = new URLSearchParams({
          userId: effectiveUserId,
          pageId: routePageId,
          take: String(COMMENTS_PER_PAGE),
          hidePageReplies: "true",
          skip: String((pageNumber - 1) * COMMENTS_PER_PAGE),
        });
        const response = await fetch("/api/smapi/FacebookWebhooks/events?" + query, { signal: request.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Backend status " + response.status + ".");
        const total = Number(response.headers.get("X-Total-Count") ?? NaN);
        if (!Number.isSafeInteger(total) || total < 0) throw new Error("The server has not enabled inbox pagination yet.");
        const items = await response.json();
        if (!Array.isArray(items) || items.length > COMMENTS_PER_PAGE) throw new Error("Could not read the comments.");
        return { items: items as CommentEvent[], total };
      }

      let result = await fetchPage(nextPage);
      if (request.signal.aborted) return;
      const lastPage = Math.max(1, Math.ceil(result.total / COMMENTS_PER_PAGE));
      if (nextPage > lastPage) {
        nextPage = lastPage;
        result = await fetchPage(nextPage);
      }
      if (request.signal.aborted) return;
      setEvents(result.items);
      setTotalEvents(result.total);
      setInboxPage(nextPage);
    } catch (error) {
      if (!request.signal.aborted) setInboxError("Could not load comments. " + (error instanceof Error ? error.message : ""));
    } finally {
      if (!request.signal.aborted) setIsInboxLoading(false);
    }
  }, [effectiveUserId, routePageId]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadSettings(controller.signal);
      void loadInbox(1);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      inboxRequest.current?.abort();
    };
  }, [loadInbox, loadSettings]);

  const saveSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage("");

    if (!effectiveUserId || !routePageId) {
      setMessage("User ID and Page ID are required.");
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch("/api/smapi/FacebookWebhooks/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...settings,
          userId: effectiveUserId,
          pageId: routePageId,
        }),
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        setMessage(data.message || `Failed to save settings. Backend status ${response.status}.`);
        return;
      }

      setSettings(data.settings as AutoReplySettings);
      setMessage("Auto-reply settings saved.");
      await loadSettings();
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setIsSaving(false);
    }
  };

  const approveEvent = async (commentEvent: CommentEvent) => {
    const reply = window.prompt("Edit reply before publishing:", commentEvent.generatedReply || "");
    if (reply === null) {
      return;
    }

    await runEventAction(commentEvent.id, "approve", { reply });
  };

  const runEventAction = async (id: number, action: "approve" | "retry" | "skip", body?: Record<string, string>) => {
    setMessage("");
    try {
      const response = await fetch(`/api/smapi/FacebookWebhooks/events/${id}/${action}`, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });

      const data = await response.json();
      if (!response.ok) {
        setMessage(data.message || `Action failed. Backend status ${response.status}.`);
        return;
      }

      setEvents((previousEvents) => previousEvents.map((item) => item.id === id ? data as CommentEvent : item));
      setMessage(`${action} completed.`);
    } catch {
      setMessage("Could not connect to the backend server.");
    }
  };

  return (
    <>
      {message && <p className="sm-ar-message" role="status">{message}</p>}

      <div className="sm-ar-workbench">
        <section className="sm-ar-card sm-ar-settings" aria-label="Automation settings">
          <form onSubmit={saveSettings} className="sm-ar-form">
            <div className="sm-ar-form-heading">
              <h2>Automation Settings</h2>
              <label className="sm-ar-enabled">
                <input type="checkbox" checked={settings.enabled} onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })} />
                <span>Enabled</span>
              </label>
            </div>

            <label className="sm-ar-field">
              <span>Publish mode</span>
              <select value={settings.mode} onChange={(event) => setSettings({ ...settings, mode: event.target.value as AutoReplySettings["mode"] })}>
                <option value="ManualApproval">Manual approval</option>
                <option value="Auto">Full auto publish</option>
              </select>
            </label>

            <div className="sm-ar-fields-row">
              <label className="sm-ar-field">
                <span>Language</span>
                <input value={settings.language} onChange={(event) => setSettings({ ...settings, language: event.target.value })} />
              </label>
              <label className="sm-ar-field">
                <span>Tone</span>
                <input value={settings.tone} onChange={(event) => setSettings({ ...settings, tone: event.target.value })} />
              </label>
              <label className="sm-ar-field">
                <span>Daily replies / post</span>
                <input className="sm-ar-mono" type="number" min={0} step={1} max={2147483647}
                  placeholder="Unlimited" value={settings.maxRepliesPerPostPerDay || ""}
                  onChange={(event) => setSettings({ ...settings, maxRepliesPerPostPerDay: Math.max(0, Math.min(2147483647, Math.floor(Number(event.target.value)) || 0)) })} />
                <small>Leave blank for unlimited. Facebook limits still apply.</small>
              </label>
            </div>

            <label className="sm-ar-field">
              <span>AI Reply Prompt</span>
              <textarea rows={3} value={settings.prompt} onChange={(event) => setSettings({ ...settings, prompt: event.target.value })} />
            </label>
            <label className="sm-ar-field">
              <span>Ignore keywords</span>
              <input value={settings.ignoreKeywords || ""} onChange={(event) => setSettings({ ...settings, ignoreKeywords: event.target.value })} placeholder="spam, price, refund" />
            </label>
            <label className="sm-ar-field">
              <span>Manual approval keywords</span>
              <input value={settings.escalationKeywords || ""} onChange={(event) => setSettings({ ...settings, escalationKeywords: event.target.value })} placeholder="complaint, angry, refund" />
            </label>

            <label className="sm-ar-reply-like">
              <input type="checkbox" checked={settings.autoLikeAfterReply ?? false}
                onChange={(event) => setSettings({ ...settings, autoLikeAfterReply: event.target.checked })}
                aria-describedby="auto-like-description" />
              <span>
                <strong>Like comments after replying</strong>
                <span id="auto-like-description">Like a comment only after a successful reply, on this Page only.</span>
              </span>
            </label>

            <div className="sm-ar-save">
              <button type="submit" disabled={isSaving || isLoading || !settings.userId} className="sm-ar-button sm-ar-primary">
                {isSaving ? "Saving…" : "Save settings"}
              </button>
            </div>
          </form>
        </section>

        <section className="sm-ar-card sm-ar-inbox" aria-label="Comment inbox" aria-busy={isInboxLoading}>
          <div className="sm-ar-inbox-heading">
            <h2>Comment Inbox</h2>
            <div className="sm-ar-inbox-tools">
              <span>{totalEvents} recent {totalEvents === 1 ? "comment" : "comments"}</span>
              <button type="button" className="sm-ar-refresh" onClick={() => loadInbox(inboxPage)} disabled={isInboxLoading} aria-label="Refresh comment inbox" title="Refresh comment inbox">
                <span className="material-symbols-outlined" aria-hidden="true">refresh</span>
              </button>
            </div>
          </div>

          <div className="sm-ar-events">
            {events.map((commentEvent) => (
              <article key={commentEvent.id} className="sm-ar-event">
                <div className="sm-ar-event-top">
                  <div className="sm-ar-event-byline">
                    <strong>{commentEvent.commentAuthorName || "Unknown commenter"}</strong>
                    <time dateTime={commentEvent.receivedAt}>{new Date(commentEvent.receivedAt).toLocaleString()}</time>
                  </div>
                  <span className="sm-ar-status" data-status={commentEvent.status}>
                    <span className="material-symbols-outlined" aria-hidden="true">{statusIcon(commentEvent.status)}</span>
                    {commentEvent.status === "PendingApproval" ? "Pending approval" : commentEvent.status}
                  </span>
                </div>

                <div className="sm-ar-comment-content">
                  {commentEvent.commentText?.trim() && (
                    <p className="sm-ar-comment">“{commentEvent.commentText}”</p>
                  )}
                  {commentEvent.mediaKind === "sticker" || commentEvent.mediaKind === "attachment" ? (
                    <span className="sm-ar-media-marker">
                      <span className="material-symbols-outlined" aria-hidden="true">
                        {commentEvent.mediaKind === "sticker" ? "sentiment_satisfied" : "attach_file"}
                      </span>
                      {commentEvent.mediaKind === "sticker" ? "Sticker" : "Attachment"}
                    </span>
                  ) : !commentEvent.commentText?.trim() && <p className="sm-ar-comment">—</p>}
                </div>

                {commentEvent.generatedReply?.trim() && (
                  <div className="sm-ar-reply" data-published={commentEvent.status === "Replied"}>
                    <p className="sm-ar-reply-label">
                      <span className="material-symbols-outlined" aria-hidden="true">
                        {commentEvent.status === "Replied" ? "check_circle" : "edit_note"}
                      </span>
                      {commentEvent.status === "Replied" ? "Published reply" : "Drafted reply"}
                    </p>
                    <p className="sm-ar-reply-text">{commentEvent.generatedReply}</p>
                  </div>
                )}

                {(commentEvent.skipReason || commentEvent.errorMessage) && (
                  <p className="sm-ar-note">{commentEvent.skipReason || commentEvent.errorMessage}</p>
                )}

                {(commentEvent.status === "PendingApproval" || commentEvent.status === "Failed") && (
                  <div className="sm-ar-event-actions">
                    <button type="button" className="sm-ar-button" onClick={() => runEventAction(commentEvent.id, "skip")}>Ignore</button>
                    {commentEvent.status === "Failed" && (
                      <button type="button" className="sm-ar-button" onClick={() => runEventAction(commentEvent.id, "retry")}>Retry</button>
                    )}
                    {(commentEvent.status === "PendingApproval" || commentEvent.generatedReply?.trim()) && (
                      <button type="button" className="sm-ar-button sm-ar-primary" onClick={() => approveEvent(commentEvent)}>Approve &amp; Reply</button>
                    )}
                  </div>
                )}
              </article>
            ))}

            {inboxError ? <p className="sm-ar-empty" role="status">{inboxError}</p> : events.length === 0 && (
              <p className="sm-ar-empty">{isInboxLoading ? "Loading comments…" : "No Facebook comment webhook events yet."}</p>
            )}
          </div>
          {totalEvents > 0 && (
            <nav className="sm-ar-pagination" aria-label="Comment inbox pagination">
              <span aria-live="polite">{firstComment + 1}–{firstComment + events.length} of {totalEvents}</span>
              <div>
                <button className="sm-ar-page-arrow" type="button" aria-label="Previous comments" disabled={isInboxLoading || inboxPage <= 1}
                  onClick={() => loadInbox(inboxPage - 1)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
                </button>
                <button className="sm-ar-page-arrow" type="button" aria-label="Next comments" disabled={isInboxLoading || inboxPage >= pageCount}
                  onClick={() => loadInbox(inboxPage + 1)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
                </button>
              </div>
            </nav>
          )}
        </section>
      </div>
    </>
  );
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function statusIcon(status: string) {
  switch (status) {
    case "Replied": return "check_circle";
    case "PendingApproval": return "schedule";
    case "Failed": return "error";
    case "Skipped": return "block";
    default: return "info";
  }
}

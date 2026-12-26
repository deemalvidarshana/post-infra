"use client";

import './queue-editorial.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";

interface FacebookPageApi {
  id: number;
  userId?: string;
  pageId: string;
  pageName: string;
  category?: string;
  accessToken: string;
  avatarUrl?: string;
}

interface ScrapedPost {
  id: number;
  platform?: string;
  permalinkUrl: string;
  videoUrl?: string;
  postCreatedAt?: string;
  caption?: string;
  s3UploadStatus?: string;
  s3Key?: string;
  s3UploadedAt?: string;
  scrapedAt: string;
}

interface UploadJob {
  id: number;
  pageId: string;
  pageName?: string;
  facebookPostUrlId?: number;
  videoSourceUrl: string;
  caption?: string;
  status: string;
  s3Bucket?: string;
  s3Region?: string;
  s3Key?: string;
  graphApiVersion: string;
  facebookVideoId?: string;
  facebookPostId?: string;
  publishAsStory?: boolean;
  facebookStoryId?: string;
  storyPublishedAt?: string;
  storyErrorMessage?: string;
  errorMessage?: string;
  scheduledFor?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  retainUntil?: string;
}

type SourcePlatform = "Facebook" | "TikTok" | "RedNote";
const DEFAULT_DAILY_POST_COUNT = 6;
const JOB_POLL_INTERVAL_MS = 30000;

export default function QueuePage() {
  const params = useParams<{ pageId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const routePageId = useMemo(() => safeDecode(params.pageId), [params.pageId]);
  const routeUserId = searchParams.get("userId") || "";
  const [userId, setUserId] = useState("");
  const [pages, setPages] = useState<FacebookPageApi[]>([]);
  const [posts, setPosts] = useState<ScrapedPost[]>([]);
  const [jobs, setJobs] = useState<UploadJob[]>([]);
  const [sourcePlatform, setSourcePlatform] = useState<SourcePlatform>("Facebook");
  const [pageForm, setPageForm] = useState({ pageId: routePageId, accessToken: "" });
  const [scheduleForm, setScheduleForm] = useState(() => ({ dailyPostCount: String(DEFAULT_DAILY_POST_COUNT), startAt: getDefaultStartAt() }));
  const [dailyTimes, setDailyTimes] = useState(() => getDefaultDailyTimes(DEFAULT_DAILY_POST_COUNT, getDefaultStartAt()));
  const [includeQueued, setIncludeQueued] = useState(false);
  const [scheduleTimezoneOffset, setScheduleTimezoneOffset] = useState<number | null>(null);
  const [loadedScheduleKey, setLoadedScheduleKey] = useState("");
  const [scheduleLoadNotice, setScheduleLoadNotice] = useState("");
  const [message, setMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingPage, setIsSavingPage] = useState(false);
  const [deletingJobId, setDeletingJobId] = useState<number | null>(null);
  const [isDeletingAllVideos, setIsDeletingAllVideos] = useState(false);
  const [pausingJobId, setPausingJobId] = useState<number | null>(null);
  const [startingJobId, setStartingJobId] = useState<number | null>(null);
  const [storySavingJobId, setStorySavingJobId] = useState<number | null>(null);
  const [isSavingAllStories, setIsSavingAllStories] = useState(false);
  const [jobTimeEdits, setJobTimeEdits] = useState<Record<number, string>>({});
  const [publishForm, setPublishForm] = useState({
    graphApiVersion: "v24.0"
  });
  const hasLoadedStoredUser = useRef(false);
  const appliedRouteUserId = useRef("");
  const appliedStoredUserId = useRef(false);
  const previousSourcePlatform = useRef<SourcePlatform>("Facebook");
  const selectedPage = useMemo(
    () => pages.find((page) => page.pageId === routePageId) ?? null,
    [pages, routePageId]
  );

  const visibleJobs = useMemo(() => {
    const pageJobs = routePageId ? jobs.filter((job) => job.pageId === routePageId) : jobs;
    return [...pageJobs].sort((first, second) => compareSchedule(first, second));
  }, [jobs, routePageId]);
  const [ledgerFilter, setLedgerFilter] = useState<QueueFilter>("All");
  const ledgerCounts = { All: visibleJobs.length, Queued: 0, Processing: 0, Published: 0, Failed: 0, Paused: 0, Other: 0 };
  visibleJobs.forEach((job) => { ledgerCounts[queueStatusGroup(job.status)] += 1; });
  const ledgerJobs = ledgerFilter === "All" ? visibleJobs : visibleJobs.filter((job) => queueStatusGroup(job.status) === ledgerFilter);

  const storyToggleableJobs = useMemo(
    () => visibleJobs.filter(canChangeStoryPublishing),
    [visibleJobs]
  );
  const areAllStoryToggleableJobsEnabled = storyToggleableJobs.length > 0
    && storyToggleableJobs.every((job) => Boolean(job.publishAsStory));
  const activeJobPostIds = useMemo(
    () => new Set(visibleJobs
      .filter((job) => job.facebookPostUrlId && job.status !== "Failed")
      .map((job) => job.facebookPostUrlId as number)),
    [visibleJobs]
  );
  const queueablePosts = useMemo(
    () => posts.filter((post) => !activeJobPostIds.has(post.id)),
    [activeJobPostIds, posts]
  );
  const downloadedPostIds = useMemo(() => new Set(posts.map((post) => post.id)), [posts]);
  const publishedPostIds = useMemo(
    () => new Set(visibleJobs
      .filter((job) => job.facebookPostUrlId && job.status === "Published")
      .map((job) => job.facebookPostUrlId as number)),
    [visibleJobs]
  );
  const reschedulableQueuedJobs = useMemo(
    () => visibleJobs.filter((job) => job.status === "Queued"
      && job.facebookPostUrlId
      && downloadedPostIds.has(job.facebookPostUrlId)
      && !publishedPostIds.has(job.facebookPostUrlId)),
    [downloadedPostIds, publishedPostIds, visibleJobs]
  );
  const queueActionCount = queueablePosts.length + (includeQueued ? reschedulableQueuedJobs.length : 0);

  const loadData = useCallback(async (nextUserId = userId) => {
    if (!nextUserId.trim()) {
      setMessage("Enter a User ID before loading queue data.");
      return;
    }

    setIsLoading(true);
    setMessage("");
    let effectiveUserId = nextUserId.trim();
    let effectivePageId = routePageId;
    window.localStorage.setItem("smapi_user_id", effectiveUserId);

    try {
      const pagesResponse = await fetch(`/api/smapi/Pages/facebook/${encodeURIComponent(effectiveUserId)}`);
      const pagesData = await pagesResponse.json();
      const loadedPages = Array.isArray(pagesData) ? pagesData : [];
      let currentPage = loadedPages.find((page: FacebookPageApi) => page.pageId === routePageId);
      if (!currentPage && loadedPages.length === 1) {
        currentPage = loadedPages[0];
        effectivePageId = currentPage.pageId;
        router.replace(`/accounts/facebook/${encodeURIComponent(effectivePageId)}/queue`);
      }

      if (!currentPage) {
        const pageResponse = await fetch(`/api/smapi/Pages/facebook/by-page/${encodeURIComponent(effectivePageId)}`);
        if (pageResponse.ok) {
          const pageData = await pageResponse.json();
          if (pageData?.pageId === effectivePageId) {
            currentPage = pageData as FacebookPageApi;
            effectivePageId = currentPage.pageId;
            if (currentPage.userId && currentPage.userId !== effectiveUserId) {
              effectiveUserId = currentPage.userId;
              setUserId(effectiveUserId);
              window.localStorage.setItem("smapi_user_id", effectiveUserId);
            }
          }
        }
      }

      const [postsResponse, jobsResponse] = await Promise.all([
        fetch(`/api/smapi/Pages/facebook/posts/${encodeURIComponent(effectiveUserId)}?pageId=${encodeURIComponent(effectivePageId)}&platform=${encodeURIComponent(sourcePlatform)}&downloadedOnly=true`),
        fetch(`/api/smapi/FacebookReelUploads/${encodeURIComponent(effectiveUserId)}?pageId=${encodeURIComponent(effectivePageId)}&platform=${encodeURIComponent(sourcePlatform)}`)
      ]);
      const [postsData, jobsData] = await Promise.all([postsResponse.json(), jobsResponse.json()]);

      setPages(currentPage && !loadedPages.some((page: FacebookPageApi) => page.id === currentPage.id) ? [currentPage, ...loadedPages] : loadedPages);
      setPageForm({
        pageId: currentPage?.pageId || routePageId,
        accessToken: currentPage?.accessToken || ""
      });
      setPosts(Array.isArray(postsData) ? (postsData as ScrapedPost[]).filter((post) => isDownloadedPlatformVideo(post, sourcePlatform)) : []);
      setJobs(Array.isArray(jobsData) ? uniqueJobsById(jobsData) : []);
    } catch {
      setMessage("Could not load queue data from the backend.");
    } finally {
      setIsLoading(false);
    }
  }, [routePageId, router, sourcePlatform, userId]);

  const loadJobs = useCallback(async (nextUserId = userId) => {
    try {
      const response = await fetch(`/api/smapi/FacebookReelUploads/${encodeURIComponent(nextUserId.trim())}?pageId=${encodeURIComponent(routePageId)}&platform=${encodeURIComponent(sourcePlatform)}`);
      const data = await response.json();
      if (Array.isArray(data)) {
        setJobs(uniqueJobsById(data));
      }
    } catch {
      // Polling failures are ignored so the active form stays usable.
    }
  }, [routePageId, sourcePlatform, userId]);

  useEffect(() => {
    if (!userId) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") {
        return;
      }

      void loadJobs(userId);
    }, JOB_POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [loadJobs, userId]);

  useEffect(() => {
    if (routeUserId && appliedRouteUserId.current !== routeUserId) {
      appliedRouteUserId.current = routeUserId;
      window.setTimeout(() => setUserId(routeUserId), 0);
      window.localStorage.setItem("smapi_user_id", routeUserId);
      hasLoadedStoredUser.current = false;
      return;
    }

    if (!routeUserId && !appliedStoredUserId.current) {
      appliedStoredUserId.current = true;
      const storedUserId = getStoredUserId();
      if (storedUserId && storedUserId !== userId) {
        window.setTimeout(() => setUserId(storedUserId), 0);
        return;
      }
    }

    if (hasLoadedStoredUser.current || !userId.trim()) {
      return;
    }

    hasLoadedStoredUser.current = true;
    void loadData(userId);
  }, [loadData, routeUserId, userId]);

  useEffect(() => {
    if (!hasLoadedStoredUser.current || !userId.trim()) {
      return;
    }

    if (previousSourcePlatform.current === sourcePlatform) {
      return;
    }

    previousSourcePlatform.current = sourcePlatform;
    void loadData(userId);
  }, [loadData, sourcePlatform, userId]);

  const scheduleOwner = userId.trim();
  const scheduleStorageKey = routePageId && scheduleOwner
    ? lastScheduleKey(scheduleOwner, routePageId, sourcePlatform)
    : "";
  const schedulePageToken = selectedPage?.userId === scheduleOwner ? selectedPage.accessToken : undefined;
  const isScheduleReady = Boolean(scheduleStorageKey && loadedScheduleKey === scheduleStorageKey);

  useEffect(() => {
    if (!scheduleStorageKey || !schedulePageToken) return;

    const abort = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => abort.abort(), 8000);
    const endpoint = "/api/smapi/FacebookReelUploads/last-schedule/"
      + [scheduleOwner, routePageId, sourcePlatform].map(encodeURIComponent).join("/");
    const headers = { Authorization: `Bearer ${schedulePageToken}` };
    const local = readLastSchedule(scheduleStorageKey);

    async function restoreSchedule() {
      let saved: LastQueueSchedule | null = null;
      let notice = "";
      try {
        const response = await fetch(endpoint, { headers, signal: abort.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Schedule request failed");
        const data = await response.json() as { schedule: unknown };
        saved = parseLastSchedule(data.schedule);
        if (data.schedule !== null && !saved) throw new Error("Invalid schedule response");
        if (!saved && local && active) {
          const imported = await fetch(endpoint, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ ...local, timezoneOffsetMinutes: new Date().getTimezoneOffset() }),
            signal: abort.signal,
          });
          if (!imported.ok) throw new Error("Schedule import failed");
          saved = parseLastSchedule((await imported.json()).schedule);
          if (!saved) throw new Error("Schedule not returned after import");
        }
        if (saved && local && active) {
          try { window.localStorage.removeItem(scheduleStorageKey); } catch { /* Optional cleanup. */ }
        }
      } catch {
        saved = local;
        notice = local
          ? "Showing this browser’s previous schedule. Database sync wasn’t available."
          : "Couldn’t load the last saved schedule. Double-check the times before queueing.";
      } finally {
        window.clearTimeout(timeout);
      }
      if (!active) return;
      const startAt = saved?.startAt ?? getDefaultStartAt();
      const count = saved?.dailyPostCount ?? DEFAULT_DAILY_POST_COUNT;
      setScheduleForm({ dailyPostCount: String(count), startAt });
      setDailyTimes(saved?.dailyTimes ?? getDefaultDailyTimes(count, startAt));
      setScheduleTimezoneOffset(saved?.timezoneOffsetMinutes ?? null);
      setScheduleLoadNotice(notice);
      setLoadedScheduleKey(scheduleStorageKey);
    }

    void restoreSchedule();
    return () => { active = false; abort.abort(); window.clearTimeout(timeout); };
  }, [routePageId, scheduleOwner, schedulePageToken, scheduleStorageKey, sourcePlatform]);

  const scheduleControlsDisabled = !isScheduleReady || isSubmitting;

  const getSchedulePayload = () => {
    const dailyPostCount = Number(scheduleForm.dailyPostCount);
    if (!Number.isInteger(dailyPostCount) || dailyPostCount < 1 || dailyPostCount > 48) {
      setMessage("Enter a daily post count between 1 and 48.");
      return null;
    }

    if (dailyTimes.length !== dailyPostCount || dailyTimes.some((time) => !isValidDailyTime(time))) {
      setMessage(`Set exactly ${dailyPostCount} valid daily publish time(s).`);
      return null;
    }

    const timezoneOffsetMinutes = scheduleTimezoneOffset ?? new Date().getTimezoneOffset();
    const startAt = scheduleTimezoneOffset === null
      ? new Date(scheduleForm.startAt)
      : new Date(Date.parse(scheduleForm.startAt + ":00Z") + timezoneOffsetMinutes * 60_000);
    if (Number.isNaN(startAt.getTime())) {
      setMessage("Select a valid schedule start date/time.");
      return null;
    }

    return {
      dailyPostCount,
      startAt: startAt.toISOString(),
      dailyTimes,
      timezoneOffsetMinutes
    };
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage("");

    if (!userId.trim() || !routePageId) {
      setMessage("Enter a User ID and open this queue from a connected Facebook Page.");
      return;
    }

    if (!isScheduleReady) return;

    const schedulePayload = getSchedulePayload();
    if (!schedulePayload) {
      return;
    }

    if (queueActionCount === 0) {
      setMessage(includeQueued
        ? `No new or queued ${sourcePlatform} videos are available for this schedule.`
        : `No new locally downloaded ${sourcePlatform} videos are available to queue. Enable reschedule to update existing queued jobs.`);
      return;
    }

    setIsSubmitting(true);

    try {
      const response = await fetch("/api/smapi/FacebookReelUploads/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: userId.trim(),
          pageId: routePageId,
          platform: sourcePlatform,
          ...schedulePayload,
          includeQueued,
          graphApiVersion: publishForm.graphApiVersion.trim() || "v24.0"
        })
      });

      const responseText = await response.text();
      let data: { success?: boolean; message?: string; jobs?: UploadJob[]; queuedCount?: number; skippedCount?: number; matchedCount?: number; intervalHours?: number } | null = null;

      try {
        data = JSON.parse(responseText);
      } catch {
        data = null;
      }

      if (!response.ok || !data?.success) {
        setMessage(data?.message || responseText || `Upload job request failed with status ${response.status}.`);
        return;
      }

      setJobs((previousJobs) => mergeJobsById(previousJobs, data.jobs || []));
      setMessage(data.message || `Queued ${data.queuedCount ?? 0} ${sourcePlatform} video(s).`);
      await loadJobs(userId);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSavePageCredentials = async () => {
    setMessage("");

    if (!selectedPage) {
      setMessage("Load the connected Facebook Page before saving changes.");
      return;
    }

    if (!userId.trim() || !pageForm.pageId.trim() || !pageForm.accessToken.trim()) {
      setMessage("User ID, Page ID and Page Access Token are required.");
      return;
    }

    setIsSavingPage(true);

    try {
      const nextPageId = pageForm.pageId.trim();
      const response = await fetch(`/api/smapi/Pages/facebook/${selectedPage.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: userId.trim(),
          pageId: nextPageId,
          pageName: selectedPage.pageName,
          accessToken: pageForm.accessToken,
          category: selectedPage.category || null,
          avatarUrl: selectedPage.avatarUrl || null
        })
      });

      const responseText = await response.text();
      let data: { success?: boolean; message?: string } | null = null;

      try {
        data = JSON.parse(responseText);
      } catch {
        data = null;
      }

      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Failed to update Facebook Page. Backend status ${response.status}.`);
        return;
      }

      setMessage("Facebook Page ID and token updated.");
      await loadData(userId);

      if (nextPageId !== routePageId) {
        router.replace(`/accounts/facebook/${encodeURIComponent(nextPageId)}/queue`);
      }
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setIsSavingPage(false);
    }
  };
  
  const handleRetryJob = async (jobId: number) => {
    setMessage("");
    setIsSubmitting(true);

    try {
      const response = await fetch(`/api/smapi/FacebookReelUploads/${jobId}/retry`, {
        method: "POST"
      });

      const data = await response.json();
      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Retry failed with status ${response.status}.`);
        return;
      }

      setMessage(data.message || "Job queued for re-upload.");
      await loadJobs(userId);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteJob = async (jobId: number) => {
    const targetJob = jobs.find((job) => job.id === jobId);
    const shouldDelete = window.confirm(`Permanently delete upload job #${jobId}, its database source record, and local video file? This cannot be undone.`);
    if (!shouldDelete) {
      return;
    }

    setMessage("");
    setDeletingJobId(jobId);

    try {
      const response = await fetch(`/api/smapi/FacebookReelUploads/${jobId}`, {
        method: "DELETE"
      });

      const data = await response.json();
      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Delete failed with status ${response.status}.`);
        return;
      }

      setJobs((previousJobs) => previousJobs.filter((job) => {
        if (job.id === jobId) {
          return false;
        }

        return !targetJob?.facebookPostUrlId || job.facebookPostUrlId !== targetJob.facebookPostUrlId;
      }));
      if (targetJob?.facebookPostUrlId) {
        setPosts((previousPosts) => previousPosts.filter((post) => post.id !== targetJob.facebookPostUrlId));
      }
      setMessage(data.message || `Deleted upload job #${jobId}.`);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setDeletingJobId(null);
    }
  };

  const handleDeleteAllVideos = async () => {
    if (!userId.trim() || !routePageId) {
      setMessage("Enter a User ID and open this queue from a connected Facebook Page.");
      return;
    }

    const shouldDelete = window.confirm(`Permanently delete ALL ${sourcePlatform} videos for this page, including database records, local video files, and queued jobs? This cannot be undone.`);
    if (!shouldDelete) {
      return;
    }

    setMessage("");
    setIsDeletingAllVideos(true);

    try {
      const response = await fetch(
        `/api/smapi/FacebookReelUploads/page/${encodeURIComponent(userId.trim())}/${encodeURIComponent(routePageId)}?platform=${encodeURIComponent(sourcePlatform)}`,
        { method: "DELETE" }
      );

      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Delete all failed with status ${response.status}.`);
        return;
      }

      setPosts([]);
      setJobs((previousJobs) => previousJobs.filter((job) => job.pageId !== routePageId));
      await loadData(userId);
      setMessage(data.message || `Deleted all ${sourcePlatform} videos for this page.`);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setIsDeletingAllVideos(false);
    }
  };

  const handlePauseJob = async (jobId: number) => {
    setMessage("");
    setPausingJobId(jobId);

    try {
      const response = await fetch(`/api/smapi/FacebookReelUploads/${jobId}/pause`, {
        method: "POST"
      });

      const data = await response.json();
      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Pause failed with status ${response.status}.`);
        return;
      }

      if (data.job) {
        setJobs((previousJobs) => previousJobs.map((job) => job.id === jobId ? data.job : job));
        setJobTimeEdits((previous) => ({
          ...previous,
          [jobId]: toDateTimeLocalValue(data.job.scheduledFor)
        }));
      }

      setMessage(data.message || `Paused upload job #${jobId}.`);
      await loadJobs(userId);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setPausingJobId(null);
    }
  };

  const handleStartJob = async (jobId: number, fallbackScheduledFor?: string) => {
    setMessage("");

    const scheduledForValue = jobTimeEdits[jobId] || toDateTimeLocalValue(fallbackScheduledFor);
    const scheduledFor = new Date(scheduledForValue);
    if (Number.isNaN(scheduledFor.getTime())) {
      setMessage("Select a valid publish time before starting this job.");
      return;
    }

    setStartingJobId(jobId);

    try {
      const response = await fetch(`/api/smapi/FacebookReelUploads/${jobId}/resume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduledFor: scheduledFor.toISOString(),
          graphApiVersion: publishForm.graphApiVersion.trim() || "v24.0"
        })
      });

      const data = await response.json();
      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Start failed with status ${response.status}.`);
        return;
      }

      if (data.job) {
        setJobs((previousJobs) => previousJobs.map((job) => job.id === jobId ? data.job : job));
      }

      setMessage(data.message || `Started upload job #${jobId}.`);
      await loadJobs(userId);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setStartingJobId(null);
    }
  };

  const handleStoryToggleJob = async (job: UploadJob, publishAsStory: boolean) => {
    if (!canChangeStoryPublishing(job)) {
      setMessage("Story publishing can only be changed before the job is published.");
      return;
    }

    setMessage("");
    setStorySavingJobId(job.id);

    try {
      const response = await fetch(`/api/smapi/FacebookReelUploads/${job.id}/story`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publishAsStory })
      });

      const data = await response.json();
      if (!response.ok || !data?.success) {
        setMessage(data?.message || `Story update failed with status ${response.status}.`);
        return;
      }

      if (data.job) {
        setJobs((previousJobs) => previousJobs.map((item) => item.id === job.id ? data.job : item));
      }

      setMessage(data.message || `Story publishing ${publishAsStory ? "enabled" : "disabled"} for job #${job.id}.`);
    } catch {
      setMessage("Could not connect to the backend server.");
    } finally {
      setStorySavingJobId(null);
    }
  };

  const handleStoryToggleAll = async () => {
    if (storyToggleableJobs.length === 0) {
      setMessage("No queued or paused jobs can be changed for Story publishing.");
      return;
    }

    const publishAsStory = !areAllStoryToggleableJobsEnabled;
    const jobsToUpdate = storyToggleableJobs.filter((job) => Boolean(job.publishAsStory) !== publishAsStory);

    if (jobsToUpdate.length === 0) {
      setMessage(`Story publishing is already ${publishAsStory ? "enabled" : "disabled"} for every queued job.`);
      return;
    }

    setMessage("");
    setIsSavingAllStories(true);

    const updatedJobs: UploadJob[] = [];

    try {
      for (const job of jobsToUpdate) {
        setStorySavingJobId(job.id);

        const response = await fetch(`/api/smapi/FacebookReelUploads/${job.id}/story`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publishAsStory })
        });

        const data = await response.json();
        if (!response.ok || !data?.success) {
          throw new Error(data?.message || `Story update failed for job #${job.id} with status ${response.status}.`);
        }

        if (data.job) {
          updatedJobs.push(data.job);
        }
      }

      if (updatedJobs.length > 0) {
        const updatedJobsById = new Map(updatedJobs.map((job) => [job.id, job]));
        setJobs((previousJobs) => previousJobs.map((job) => updatedJobsById.get(job.id) ?? job));
      }

      setMessage(
        `Story publishing ${publishAsStory ? "enabled" : "disabled"} for ${jobsToUpdate.length} queued job${jobsToUpdate.length === 1 ? "" : "s"}.`
      );
    } catch (error) {
      if (updatedJobs.length > 0) {
        const updatedJobsById = new Map(updatedJobs.map((job) => [job.id, job]));
        setJobs((previousJobs) => previousJobs.map((job) => updatedJobsById.get(job.id) ?? job));
      }

      setMessage(error instanceof Error ? error.message : "Could not update Story publishing for all queued jobs.");
    } finally {
      setIsSavingAllStories(false);
      setStorySavingJobId(null);
    }
  };

  const handleDailyPostCountChange = (value: string) => {
    setScheduleForm((current) => ({ ...current, dailyPostCount: value }));

    const nextCount = Number(value);
    if (Number.isInteger(nextCount) && nextCount >= 1 && nextCount <= 48) {
      setDailyTimes((currentTimes) => resizeDailyTimes(currentTimes, nextCount, scheduleForm.startAt));
    }
  };

  const handleDailyTimeChange = (index: number, value: string) => {
    setDailyTimes((currentTimes) => currentTimes.map((time, currentIndex) => currentIndex === index ? value : time));
  };

  function pageToolLink(tool: "comments" | "apify" | "rednote") {
    const href = "/accounts/facebook/" + encodeURIComponent(routePageId) + "/" + tool;
    return userId.trim() ? href + "?userId=" + encodeURIComponent(userId.trim()) : href;
  }

  return (
    <div className="sm-editorial-queue space-y-8 animate-in fade-in duration-700">
      <div className="sm-q-setup">
        <header className="sm-q-heading sm-stitch-heading">
          <nav aria-label="Breadcrumb" className="sm-q-breadcrumb">
            <Link href="/accounts/facebook">Facebook</Link><span aria-hidden="true">/</span>
            <span>{selectedPage?.pageName || "Facebook Page"}</span><span aria-hidden="true">/</span>
            <span aria-current="page">Video Upload Queue</span>
          </nav>
          <div className="sm-q-heading-row">
            <div>
              <h1>Video Upload Queue</h1>
              <p>{selectedPage?.pageName || routePageId} · Sync video sources, manage Page access, and set publishing times.</p>
            </div>
            <div className="sm-q-actions">
              <Link className="sm-q-button" href={pageToolLink("comments")}>Auto Replies</Link>
              <Link className="sm-q-button" href={pageToolLink("apify")}>Reels Scraper</Link>
              <Link className="sm-q-button" href={pageToolLink("rednote")}>RedNote</Link>
            </div>
          </div>
        </header>

        <form onSubmit={handleSubmit} className="sm-queue-config" aria-label="Queue configuration">
          <section aria-labelledby="sm-q-access">
            <h2 id="sm-q-access">Source &amp; Page Access</h2>
            <div className="sm-q-fields sm-q-source">
              <label><span>User ID</span>
                <input value={userId} onChange={(event) => setUserId(event.target.value)} placeholder="User ID" />
              </label>
              <label><span>Source Platform</span>
                <select id="queue-source-platform" value={sourcePlatform} onChange={(event) => setSourcePlatform(event.target.value as SourcePlatform)}>
                  <option value="Facebook">Facebook</option><option value="TikTok">TikTok</option><option value="RedNote">RedNote</option>
                </select>
              </label>
              <button type="button" onClick={() => loadData()} disabled={isLoading} className="sm-q-button sm-q-sync">
                {isLoading ? "Syncing…" : "Sync"}
              </button>
            </div>
            <div className="sm-q-fields sm-q-credentials">
              <label><span>Facebook Page ID</span>
                <input value={pageForm.pageId} onChange={(event) => setPageForm({ ...pageForm, pageId: event.target.value })} />
              </label>
              <label><span>Graph API Version</span>
                <input value={publishForm.graphApiVersion} onChange={(event) => setPublishForm({ ...publishForm, graphApiVersion: event.target.value })} placeholder="v24.0" />
              </label>
              <label><span>Page Access Token</span>
                <textarea rows={1} className="sm-q-token" autoComplete="off" spellCheck={false} autoCapitalize="none" value={pageForm.accessToken} onChange={(event) => setPageForm({ ...pageForm, accessToken: event.target.value })} placeholder="EAAB…" />
              </label>
            </div>
            {userId.trim() && !isLoading && pages.length === 0 && <p className="sm-q-notice">No connected pages found for this User ID.</p>}
            <div className="sm-q-panel-action">
              <button type="button" onClick={handleSavePageCredentials} disabled={isSavingPage || !selectedPage} className="sm-q-button sm-q-primary">
                {isSavingPage ? "Saving…" : "Save Page Details"}
              </button>
            </div>
          </section>

          <section aria-labelledby="sm-q-schedule">
            <h2 id="sm-q-schedule">Daily Schedule</h2>
            {scheduleStorageKey && !isScheduleReady && <p role="status">Loading this Page’s schedule…</p>}
            {isScheduleReady && scheduleLoadNotice && <p role="status">{scheduleLoadNotice}</p>}
            <div className="sm-q-fields sm-q-scheduling">
              <label><span>Daily Post Count</span>
                <input disabled={scheduleControlsDisabled} required min="1" max="48" type="number" value={scheduleForm.dailyPostCount} onChange={(event) => handleDailyPostCountChange(event.target.value)} />
              </label>
              <label><span>Start At</span>
                <input required type="datetime-local" disabled={scheduleControlsDisabled} value={scheduleForm.startAt} onChange={(event) => setScheduleForm({ ...scheduleForm, startAt: event.target.value })} />
              </label>
            </div>
            <fieldset disabled={scheduleControlsDisabled} className="sm-q-time-group">
              <legend>Time Slots <span>{dailyTimes.length}</span></legend>
              <div className="sm-q-times">
                {dailyTimes.map((time, index) => (
                  <input key={index + "-" + dailyTimes.length} required type="time" aria-label={"Time " + (index + 1)} value={time} onChange={(event) => handleDailyTimeChange(index, event.target.value)} />
                ))}
              </div>
            </fieldset>
            <label className="sm-q-check"><input type="checkbox" disabled={scheduleControlsDisabled} checked={includeQueued} onChange={(event) => setIncludeQueued(event.target.checked)} /><span>Reschedule existing queued jobs from Start At</span></label>
            <div className="sm-q-panel-action">
              <button type="submit" disabled={scheduleControlsDisabled || queueActionCount === 0} className="sm-q-button sm-q-primary">
                {isSubmitting ? "Queueing…" : (includeQueued ? "Reschedule" : "Queue") + " " + queueActionCount + " " + sourcePlatform + " Video" + (queueActionCount === 1 ? "" : "s")}
              </button>
            </div>
          </section>
          {message && <p className="sm-q-message" role="status">{message}</p>}
        </form>
      </div>

      <section className="sm-queue-ledger sm-queue-stitch-ledger" aria-labelledby="queue-ledger-title">
        <header className="sm-ql-heading">
          <div><h2 id="queue-ledger-title">Queued Videos</h2><p>Scheduled publish time, status, captions, and local downloaded {sourcePlatform} source details for this Facebook Page.</p></div>
          <button type="button" onClick={handleDeleteAllVideos} disabled={isDeletingAllVideos || (posts.length === 0 && visibleJobs.length === 0)} className="sm-q-button sm-ql-danger">
            {isDeletingAllVideos ? "Deleting" : "Delete All " + sourcePlatform}
          </button>
        </header>

        <div className="sm-ql-toolbar">
          <div className="sm-ql-filters" role="group" aria-label="Filter queued videos by status">
            {queueFilters.filter((item) => item !== "Other" && item !== "Paused" || ledgerFilter === item || ledgerCounts[item] > 0).map((item) => (
              <button key={item} type="button" aria-pressed={ledgerFilter === item} onClick={() => setLedgerFilter(item)}>
                {item} <span>({ledgerCounts[item]})</span>
              </button>
            ))}
          </div>
          <label className="sm-ql-bulk">
            <input type="checkbox" className="sm-ql-check" checked={areAllStoryToggleableJobsEnabled}
              onChange={() => void handleStoryToggleAll()} disabled={storyToggleableJobs.length === 0 || isSavingAllStories} />
            <span>{isSavingAllStories ? "Saving…" : "Story for all eligible jobs"}</span>
          </label>
        </div>

        <div role="table" aria-label="Queued Videos" className="sm-ql-table">
          <div role="row" className="sm-ql-row sm-ql-columns">
            <span role="columnheader">Video</span><span role="columnheader">Status</span><span role="columnheader">Scheduled / Completed</span>
            <span role="columnheader">Story</span><span role="columnheader">Caption</span><span role="columnheader">Actions</span>
          </div>
          {ledgerJobs.map((job) => (
            <div key={job.id} role="row" className="sm-ql-row sm-ql-data">
              <div role="cell" data-label="Video" className="sm-ql-video">
                <span className="sm-ql-video-icon"><QueueLedgerIcon kind="video" /></span>
                <strong>#{job.id}</strong>
              </div>
              <div role="cell" data-label="Status"><span className="sm-ql-badge" data-status={queueStatusGroup(job.status)}>{job.status}</span></div>
              <div role="cell" data-label="Time" className="sm-ql-date">
                {job.status === "Published" ? (
                  <><small>Completed</small>{job.completedAt ? <time dateTime={job.completedAt}>{formatDateTime(job.completedAt)}</time> : <span>—</span>}</>
                ) : (
                  <><small>Scheduled</small>{job.scheduledFor ? <time dateTime={job.scheduledFor}>{formatDateTime(job.scheduledFor)}</time> : <span>Pending</span>}</>
                )}
              </div>
              <div role="cell" data-label="Story">
                <input type="checkbox" className="sm-ql-check"
                  checked={Boolean(job.publishAsStory)}
                  aria-label={"Publish job #" + job.id + " as Facebook Story"}
                  onChange={(event) => void handleStoryToggleJob(job, event.target.checked)}
                  disabled={!canChangeStoryPublishing(job) || storySavingJobId === job.id || isSavingAllStories}
                />
                {storySavingJobId === job.id && <span className="sm-ql-story-note">Saving…</span>}
                {job.storyErrorMessage && (
                  <span className="sm-ql-story-note sm-ql-story-error" title={job.storyErrorMessage}>
                    Story failed
                  </span>
                )}
              </div>
              <div role="cell" data-label="Caption" className="sm-ql-caption">
                <p>{formatCaption(job.caption, sourcePlatform)}</p>
                {job.status === "StoredLocally" && <small>Public URL required for Facebook upload</small>}
                {job.errorMessage && <small title={job.errorMessage}>{job.errorMessage}</small>}
              </div>
              <div role="cell" data-label="Actions" className="sm-ql-actions">
                {job.status === "Queued" && (
                  <button
                    type="button"
                    onClick={() => handlePauseJob(job.id)}
                    disabled={pausingJobId === job.id}
                    className="sm-q-button sm-ql-icon-button" aria-label={(pausingJobId === job.id ? "Pausing job #" : "Pause job #") + job.id} title="Pause video"
                  >
                    <QueueLedgerIcon kind="pause" />
                  </button>
                )}
                {job.status === "Paused" && (
                  <>
                    <input
                      type="datetime-local"
                      aria-label={"Start time for job #" + job.id}
                      value={jobTimeEdits[job.id] ?? toDateTimeLocalValue(job.scheduledFor)}
                      onChange={(event) => setJobTimeEdits((previous) => ({ ...previous, [job.id]: event.target.value }))}
                      className="mt-1 w-full rounded border border-white/10 bg-black/50 px-2 py-1 text-[10px] text-white focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleStartJob(job.id, job.scheduledFor)}
                      disabled={startingJobId === job.id}
                      className="sm-q-button sm-ql-icon-button" aria-label={(startingJobId === job.id ? "Starting job #" : "Start job #") + job.id} title="Start video"
                    >
                      <QueueLedgerIcon kind="play" />
                    </button>
                  </>
                )}
                {job.status !== "Published" && job.status !== "Paused" && (
                  <button
                    onClick={() => handleRetryJob(job.id)}
                    disabled={isSubmitting}
                    className="sm-q-button sm-ql-icon-button" type="button" aria-label={"Retry job #" + job.id} title="Retry video"
                  >
                    <QueueLedgerIcon kind="retry" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleDeleteJob(job.id)}
                  disabled={deletingJobId === job.id}
                  className="sm-q-button sm-ql-icon-button sm-ql-danger"
                  aria-label={(deletingJobId === job.id ? "Deleting job #" : "Delete job #") + job.id}
                  title="Delete video"
                >
                  <QueueLedgerIcon kind="delete" />
                </button>
                {job.videoSourceUrl ? <a href={job.videoSourceUrl} target="_blank" rel="noopener noreferrer" aria-label={"Open " + sourcePlatform + " source video for job #" + job.id} title="Open source video" className="sm-q-button sm-ql-icon-button sm-ql-source-icon"><QueueLedgerIcon kind="link" /></a> : <span>—</span>}
              </div>
            </div>
          ))}
          {ledgerJobs.length === 0 && <div role="row"><div role="cell" className="sm-ql-empty">{visibleJobs.length === 0 ? "No jobs yet." : "No jobs match this filter."}</div></div>}
        </div>
      </section>
    </div>
  );
}

function compareSchedule(first: UploadJob, second: UploadJob) {
  const firstTime = getSortTime(first.scheduledFor) ?? getSortTime(first.createdAt) ?? 0;
  const secondTime = getSortTime(second.scheduledFor) ?? getSortTime(second.createdAt) ?? 0;
  return firstTime - secondTime;
}

function mergeJobsById(existingJobs: UploadJob[], incomingJobs: UploadJob[]) {
  const jobsById = new Map<number, UploadJob>();
  for (const job of existingJobs) {
    jobsById.set(job.id, job);
  }

  for (const job of incomingJobs) {
    jobsById.set(job.id, job);
  }

  return Array.from(jobsById.values());
}

function uniqueJobsById(jobs: UploadJob[]) {
  return mergeJobsById([], jobs);
}

function canChangeStoryPublishing(job: UploadJob) {
  return job.status === "Queued" || job.status === "Paused";
}

function getSortTime(value?: string) {
  if (!value) {
    return null;
  }

  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

const queueFilters = ["All", "Queued", "Processing", "Published", "Failed", "Paused", "Other"] as const;
type QueueFilter = typeof queueFilters[number];

function queueStatusGroup(status: string): Exclude<QueueFilter, "All"> {
  switch (status) {
    case "Queued":
    case "Published":
    case "Failed":
    case "Paused": return status;
    case "Downloading":
    case "Downloaded":
    case "StoredLocally":
    case "StoredInS3":
    case "Publishing":
    case "Processing":
    case "Uploading": return "Processing";
    default: return "Other";
  }
}

function QueueLedgerIcon({ kind }: { kind: "video" | "link" | "delete" | "pause" | "play" | "retry" }) {
  return <svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.65" viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round">
    <path d={kind === "pause" ? "M9 5v14m6-14v14" : kind === "play" ? "M8 5l12 7-12 7z" : kind === "retry" ? "M4 11a8 8 0 1 1 2.3 6M4 6v5h5" : kind === "delete" ? "M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" : kind === "video" ? "M3 5h18v14H3z M10 9l5 3-5 3z" : "M13 5h6v6m0-6-9 9m7-2v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h6"} />
  </svg>;
}

function formatDateTime(value?: string) {
  if (!value) {
    return "Pending";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "Pending";
  }

  return date.toLocaleString();
}

function toDateTimeLocalValue(value?: string) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) {
    return getDefaultStartAt();
  }

  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function resizeDailyTimes(currentTimes: string[], nextCount: number, startAt: string) {
  const fallbackTimes = getDefaultDailyTimes(nextCount, startAt);

  return Array.from({ length: nextCount }, (_, index) => currentTimes[index] || fallbackTimes[index] || "00:00");
}

function getDefaultDailyTimes(count: number, startAt: string) {
  const safeCount = Math.max(1, Math.min(48, count));
  const startMinutes = getStartMinutes(startAt);
  const intervalMinutes = Math.floor((24 * 60) / safeCount);
  const times = Array.from({ length: safeCount }, (_, index) => {
    const minutes = (startMinutes + intervalMinutes * index) % (24 * 60);
    return minutesToTimeValue(minutes);
  });

  return [...times].sort();
}

function getStartMinutes(startAt: string) {
  const date = new Date(startAt);
  if (Number.isNaN(date.getTime())) {
    return 0;
  }

  return date.getHours() * 60 + date.getMinutes();
}

function minutesToTimeValue(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const minutePart = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutePart).padStart(2, "0")}`;
}

function isValidDailyTime(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function isDownloadedPlatformVideo(post: ScrapedPost, sourcePlatform: SourcePlatform) {
  const platform = (post.platform || "Facebook").toLowerCase();
  return platform === sourcePlatform.toLowerCase()
    && (post.s3UploadStatus === "Downloaded" || post.s3UploadStatus === "Uploaded")
    && Boolean(post.s3Key);
}

function formatCaption(caption: string | undefined, sourcePlatform: SourcePlatform) {
  if (caption) {
    return caption;
  }

  return sourcePlatform === "RedNote" ? "" : "No caption";
}

interface LastQueueSchedule {
  dailyPostCount: number;
  startAt: string;
  dailyTimes: string[];
  timezoneOffsetMinutes?: number;
}

function lastScheduleKey(owner: string, page: string, platform: SourcePlatform) {
  return "smapi-last-queue-schedule-v1:" + JSON.stringify([owner, page, platform]);
}

function readLastSchedule(key: string): LastQueueSchedule | null {
  try {
    return parseLastSchedule(JSON.parse(window.localStorage.getItem(key) ?? "null"));
  } catch {
    return null;
  }
}

function parseLastSchedule(value: unknown): LastQueueSchedule | null {
  const saved = value as Partial<LastQueueSchedule> | null;
  if (!saved || typeof saved.dailyPostCount !== "number" || !Number.isInteger(saved.dailyPostCount)
    || saved.dailyPostCount < 1 || saved.dailyPostCount > 48
    || typeof saved.startAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(saved.startAt)
    || !Number.isFinite(Date.parse(saved.startAt + ":00Z"))
    || !Array.isArray(saved.dailyTimes) || saved.dailyTimes.length !== saved.dailyPostCount
    || !saved.dailyTimes.every((time) => typeof time === "string" && isValidDailyTime(time))) return null;
  const offset = saved.timezoneOffsetMinutes;
  if (offset !== undefined && (!Number.isInteger(offset) || offset < -840 || offset > 840)) return null;
  return { dailyPostCount: saved.dailyPostCount, startAt: saved.startAt, dailyTimes: saved.dailyTimes,
    timezoneOffsetMinutes: offset };
}

function getDefaultStartAt() {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function safeDecode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getStoredUserId() {
  if (typeof window === "undefined") {
    return "";
  }

  return window.localStorage.getItem("smapi_user_id") || "";
}

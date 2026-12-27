using System.Diagnostics;
using System.Globalization;
using Smapi.API.Data;
using Smapi.API.Models;
using Microsoft.EntityFrameworkCore;

namespace Smapi.API.Services
{
    public class FacebookReelUploadWorker : BackgroundService
    {
        private static readonly TimeSpan DueJobPollInterval = TimeSpan.FromSeconds(10);
        private static readonly TimeSpan PublishedVideoRetention = TimeSpan.FromMinutes(5);
        private const double StorySegmentSeconds = 30d;
        private readonly IFacebookReelUploadQueue _queue;
        private readonly IServiceScopeFactory _scopeFactory;
        private readonly bool _nativeWorkerEnabled;
        private readonly ILogger<FacebookReelUploadWorker> _logger;

        public FacebookReelUploadWorker(
            IFacebookReelUploadQueue queue,
            IServiceScopeFactory scopeFactory,
            ILogger<FacebookReelUploadWorker> logger,
            IConfiguration configuration)
        {
            _queue = queue;
            _scopeFactory = scopeFactory;
            _logger = logger;
            _nativeWorkerEnabled = configuration.GetValue("FacebookNativeScheduling:WorkerEnabled", true);
        }

        protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
            Task.WhenAll(RunLocalAsync(stoppingToken),
                _nativeWorkerEnabled ? RunFacebookNativeAsync(stoppingToken) : Task.CompletedTask);

        private async Task RunLocalAsync(CancellationToken stoppingToken)
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    var dequeueTask = _queue.DequeueAsync(stoppingToken).AsTask();
                    var delayTask = Task.Delay(DueJobPollInterval, stoppingToken);
                    var completedTask = await Task.WhenAny(dequeueTask, delayTask);

                    if (completedTask == dequeueTask)
                    {
                        var workItem = await dequeueTask;
                        await ProcessAsync(workItem, stoppingToken);
                        continue;
                    }

                    var dueJobId = await GetNextDueQueuedJobIdAsync(stoppingToken);
                    if (dueJobId.HasValue)
                    {
                        await ProcessAsync(new FacebookReelUploadWorkItem(dueJobId.Value, new()), stoppingToken);
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Unexpected Facebook Reel upload worker loop error.");
                }
            }
        }

        private async Task ProcessAsync(FacebookReelUploadWorkItem workItem, CancellationToken cancellationToken)
        {
            var tempDirectory = Path.Combine(Path.GetTempPath(), "smapi-reel-uploads", workItem.JobId.ToString());

            try
            {
                using var scope = _scopeFactory.CreateScope();
                var dbContext = scope.ServiceProvider.GetRequiredService<SmapiDbContext>();
                var downloader = scope.ServiceProvider.GetRequiredService<IYtDlpVideoDownloader>();
                var storage = scope.ServiceProvider.GetRequiredService<ILocalVideoStorageService>();
                var publisher = scope.ServiceProvider.GetRequiredService<IFacebookReelsPublisher>();

                var job = await dbContext.FacebookReelUploadJobs
                    .FirstAsync(item => item.Id == workItem.JobId, cancellationToken);

                if (job.Status != FacebookReelUploadJobStatus.Queued)
                {
                    return;
                }

                if (job.ScheduledFor.HasValue && job.ScheduledFor.Value > DateTime.UtcNow)
                {
                    return;
                }

                var page = await dbContext.FacebookPages
                    .FirstOrDefaultAsync(item => item.UserId == job.UserId && item.PageId == job.PageId, cancellationToken);

                if (page is null)
                {
                    throw new InvalidOperationException("Connected Facebook page was not found for this user.");
                }

                var claimedAt = DateTime.UtcNow;
                var claimedStatus = string.IsNullOrWhiteSpace(job.S3Key)
                    ? FacebookReelUploadJobStatus.Downloading
                    : FacebookReelUploadJobStatus.Publishing;
                var claimed = await dbContext.FacebookReelUploadJobs.Where(item =>
                    item.Id == job.Id && item.Status == FacebookReelUploadJobStatus.Queued
                    && item.FacebookScheduleStatus == null && item.UpdatedAt == job.UpdatedAt
                    && (item.ScheduledFor == null || item.ScheduledFor <= claimedAt))
                    .ExecuteUpdateAsync(updates => updates
                        .SetProperty(item => item.Status, claimedStatus)
                        .SetProperty(item => item.StartedAt, item => item.StartedAt ?? claimedAt)
                        .SetProperty(item => item.Attempts, item => item.Attempts + 1)
                        .SetProperty(item => item.UpdatedAt, claimedAt), cancellationToken);
                if (claimed != 1) return;
                await dbContext.Entry(job).ReloadAsync(cancellationToken);

                string uploadVideoPath;
                if (!string.IsNullOrWhiteSpace(job.S3Key))
                {
                    uploadVideoPath = storage.GetAbsolutePath(job.S3Key);
                    if (!File.Exists(uploadVideoPath))
                    {
                        _logger.LogWarning(
                            "Reel upload job {JobId} could not find scraper download at {VideoPath}. Downloading the source again before publishing.",
                            job.Id,
                            uploadVideoPath);

                        job.Status = FacebookReelUploadJobStatus.Downloading;
                        job.S3Key = null;
                        job.S3Bucket = null;
                        job.S3Region = null;
                        job.S3EndpointUrl = null;
                        job.UpdatedAt = DateTime.UtcNow;
                        await dbContext.SaveChangesAsync(cancellationToken);

                        var recoveredVideoPath = await downloader.DownloadAsync(
                            job.VideoSourceUrl,
                            tempDirectory,
                            cancellationToken);
                        var recoveredStorageKey = TenantStorage.KeyFor(job.UserId, storage.BuildStorageKey(
                            page.PageName,
                            job.PageId,
                            "publishing-queue",
                            job.Id));
                        var recoveredStorageResult = await storage.StoreAsync(
                            recoveredVideoPath,
                            recoveredStorageKey,
                            cancellationToken);

                        job.S3Key = recoveredStorageResult.Key;
                        job.Status = FacebookReelUploadJobStatus.Publishing;
                        job.UpdatedAt = DateTime.UtcNow;
                        await dbContext.SaveChangesAsync(cancellationToken);

                        uploadVideoPath = recoveredStorageResult.AbsolutePath;
                        _logger.LogInformation(
                            "Reel upload job {JobId} recovered its missing download at {VideoPath}.",
                            job.Id,
                            uploadVideoPath);
                    }
                    else
                    {
                        _logger.LogInformation("Reel upload job {JobId} using existing scraper download at {VideoPath}.", job.Id, uploadVideoPath);
                    }
                }
                else
                {
                    var localVideoPath = await downloader.DownloadAsync(job.VideoSourceUrl, tempDirectory, cancellationToken);
                    job.Status = FacebookReelUploadJobStatus.Downloaded;
                    job.UpdatedAt = DateTime.UtcNow;
                    await dbContext.SaveChangesAsync(cancellationToken);

                    var storageKey = TenantStorage.KeyFor(job.UserId, storage.BuildStorageKey(page.PageName, job.PageId, "publishing-queue", job.Id));
                    var storageResult = await storage.StoreAsync(
                        localVideoPath,
                        storageKey,
                        cancellationToken);

                    job.S3Key = storageResult.Key;
                    job.S3Bucket = null;
                    job.S3Region = null;
                    job.S3EndpointUrl = null;
                    job.UpdatedAt = DateTime.UtcNow;
                    await dbContext.SaveChangesAsync(cancellationToken);

                    uploadVideoPath = storageResult.AbsolutePath;
                    _logger.LogInformation("Reel upload job {JobId} stored locally at {VideoPath}. Starting direct binary upload to Facebook.", job.Id, uploadVideoPath);

                    job.Status = FacebookReelUploadJobStatus.Publishing;
                    job.UpdatedAt = DateTime.UtcNow;
                    await dbContext.SaveChangesAsync(cancellationToken);
                }

                var publishResult = await publisher.PublishAsync(
                    job.PageId,
                    page.AccessToken,
                    uploadVideoPath,
                    job.Caption,
                    job.GraphApiVersion,
                    cancellationToken);

                job.FacebookVideoId = publishResult.VideoId;
                job.FacebookPostId = publishResult.PostId;

                await PublishStoryIfNeededAsync(job, publisher, page.AccessToken, uploadVideoPath,
                    tempDirectory, cancellationToken);

                job.Status = FacebookReelUploadJobStatus.Published;
                job.CompletedAt = DateTime.UtcNow;
                job.UpdatedAt = DateTime.UtcNow;
                job.RetainUntil = DateTime.UtcNow.Add(PublishedVideoRetention);
                await dbContext.SaveChangesAsync(cancellationToken);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Facebook Reel upload job {JobId} failed.", workItem.JobId);
                await MarkFailedAsync(workItem.JobId, ex.Message, cancellationToken);
            }
            finally
            {
                TryDeleteDirectory(tempDirectory);
            }
        }

        private async Task PublishStoryIfNeededAsync(
            FacebookReelUploadJob job, IFacebookReelsPublisher publisher, string pageAccessToken,
            string uploadVideoPath, string tempDirectory, CancellationToken cancellationToken, bool strict = false)
        {
            if (job.PublishAsStory)
            {
                try
                {
                    var storyVideoPaths = await PrepareStoryVideoPathsAsync(uploadVideoPath, tempDirectory, cancellationToken);
                    var storyIds = new List<string>();

                    for (var storyIndex = 0; storyIndex < storyVideoPaths.Count; storyIndex++)
                    {
                        var storyVideoPath = storyVideoPaths[storyIndex];
                        _logger.LogInformation(
                            "Facebook Reel upload job {JobId} publishing Page Story segment {Segment}/{Total}. Path: {Path}",
                            job.Id,
                            storyIndex + 1,
                            storyVideoPaths.Count,
                            storyVideoPath);

                        var storyResult = strict
                            ? await publisher.PublishNativeStoryAsync(job.PageId, pageAccessToken, storyVideoPath,
                                job.GraphApiVersion, cancellationToken)
                            : await publisher.PublishStoryAsync(job.PageId, pageAccessToken, storyVideoPath,
                                job.GraphApiVersion, cancellationToken);

                        if (!string.IsNullOrWhiteSpace(storyResult.StoryId))
                        {
                            storyIds.Add(storyResult.StoryId);
                        }
                    }

                    job.FacebookStoryId = storyIds.LastOrDefault();
                    job.StoryPublishedAt = DateTime.UtcNow;
                    job.StoryErrorMessage = null;

                    _logger.LogInformation(
                        "Facebook Reel upload job {JobId} published {StoryCount} Page Story segment(s).",
                        job.Id,
                        storyVideoPaths.Count);
                }
                catch (Exception storyEx)
                {
                    if (strict)
                        _logger.LogWarning("Facebook-managed Reel {JobId} Story outcome was not confirmed ({ErrorType}).", job.Id, storyEx.GetType().Name);
                    else
                        _logger.LogError(storyEx, "Facebook Reel upload job {JobId} published the video but failed to publish the Page Story.", job.Id);
                    job.FacebookStoryId = null;
                    job.StoryPublishedAt = null;
                    job.StoryErrorMessage = strict
                        ? "Facebook Story outcome was not confirmed. Check Meta before retrying."
                        : TrimForLog(storyEx.Message);
                }
            }
        }

        private async Task RunFacebookNativeAsync(CancellationToken stoppingToken)
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    if (!await ProcessFacebookNativeAsync(stoppingToken))
                        await Task.Delay(DueJobPollInterval, stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning("Facebook schedule worker will retry the check ({ErrorType}).", ex.GetType().Name);
                    await Task.Delay(DueJobPollInterval, stoppingToken);
                }
            }
        }

        private async Task<bool> ProcessFacebookNativeAsync(CancellationToken cancellationToken)
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<SmapiDbContext>();
            var publisher = scope.ServiceProvider.GetRequiredService<IFacebookReelsPublisher>();
            var storage = scope.ServiceProvider.GetRequiredService<ILocalVideoStorageService>();
            var now = DateTime.UtcNow;
            var job = await db.FacebookReelUploadJobs
                .Where(item => item.Status == FacebookReelUploadJobStatus.FacebookManaged
                    && item.FacebookScheduleCheckAt <= now)
                .OrderBy(item => item.FacebookScheduleCheckAt)
                .ThenBy(item => item.ScheduledFor)
                .FirstOrDefaultAsync(cancellationToken);
            if (job is null) return false;

            var previous = job.FacebookScheduleStatus;
            var previousCheck = job.FacebookScheduleCheckAt;
            // A lease protects processing in the event of two running workers. Remote finish is never retried.
            var leasedUntil = now.AddMinutes(35);
            var nextState = previous == FacebookNativeSchedule.Pending ? FacebookNativeSchedule.Sending : previous;
            var claimed = await db.FacebookReelUploadJobs.Where(item =>
                    item.Id == job.Id && item.Status == FacebookReelUploadJobStatus.FacebookManaged
                    && item.FacebookScheduleStatus == previous && item.FacebookScheduleCheckAt == previousCheck)
                .ExecuteUpdateAsync(set => set
                    .SetProperty(item => item.FacebookScheduleStatus, nextState)
                    .SetProperty(item => item.FacebookScheduleCheckAt, leasedUntil), cancellationToken);
            if (claimed != 1) return true;
            await db.Entry(job).ReloadAsync(cancellationToken);

            var page = await db.FacebookPages.AsNoTracking().FirstOrDefaultAsync(item =>
                item.PageId == job.PageId && item.UserId == job.UserId, cancellationToken);
            if (job.ScheduledFor is not { } due || page is null || string.IsNullOrWhiteSpace(page.AccessToken))
            {
                await SetNativeReviewAsync(db, job, "Facebook Page or scheduled time is no longer available.", cancellationToken);
                return true;
            }

            if (previous == FacebookNativeSchedule.StorySending)
            {
                // We may have submitted one or more Story segments before the process stopped.
                // Never repeat them automatically.
                job.Status = FacebookReelUploadJobStatus.Published;
                job.FacebookScheduleStatus = FacebookNativeSchedule.Scheduled;
                job.FacebookScheduleMessage = "Reel published. Check the interrupted Story in Facebook.";
                job.StoryErrorMessage = "Story outcome not confirmed; not retried to prevent duplicate Stories.";
                NativeReelCopyCleanup.Retain(job, "Local copy retained because Facebook Story was not confirmed.");
                job.CompletedAt = DateTime.UtcNow;
                job.FacebookScheduleCheckAt = null;
                await db.SaveChangesAsync(cancellationToken);
                return true;
            }

            if (previous == FacebookNativeSchedule.Pending)
            {
                if (!FacebookNativeSchedule.IsInWindow(due, DateTime.UtcNow))
                {
                    await RestoreLocalQueueAsync(db, job, "Scheduling window closed. The original local schedule still applies.", cancellationToken);
                    return true;
                }

                try
                {
                    var file = job.S3Key is not null ? storage.GetAbsolutePath(job.S3Key) : null;
                    if (file is null || !File.Exists(file))
                    {
                        await RestoreLocalQueueAsync(db, job, "Local video missing. The original local schedule still applies.", cancellationToken);
                        return true;
                    }

                    var original = job.AutoDeleteLocalCopy
                        ? NativeReelLocalCopy.Capture(storage.RootDirectory, job.S3Key) : null;

                    var result = await publisher.ScheduleAsync(job.PageId, page.AccessToken, file, job.Caption,
                        job.GraphApiVersion, due, async id =>
                        {
                            job.FacebookVideoId = id;
                            job.StartedAt = DateTime.UtcNow;
                            if (job.AutoDeleteLocalCopy)
                            {
                                if (original is null || original != NativeReelLocalCopy.Capture(storage.RootDirectory, job.S3Key))
                                    NativeReelCopyCleanup.Retain(job, "Local copy retained because its original file could not be verified.");
                                else
                                    job.LocalCopyCleanupFingerprint = original;
                            }
                            await db.SaveChangesAsync(cancellationToken);
                        }, cancellationToken);
                    job.FacebookPostId = result.PostId;
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning("Facebook schedule handoff for job {JobId} was not confirmed ({ErrorType}).",
                        job.Id, ex.GetType().Name);
                    if (job.FacebookVideoId is null)
                    {
                        await RestoreLocalQueueAsync(db, job, "Facebook scheduling was not submitted. The original local schedule still applies.", cancellationToken);
                        return true;
                    }
                }

                job.FacebookScheduleStatus = FacebookNativeSchedule.Verifying;
                job.FacebookScheduleMessage = "Waiting for Facebook to confirm the scheduled time.";
                job.FacebookScheduleCheckAt = DateTime.UtcNow;
                job.UpdatedAt = DateTime.UtcNow;
                await db.SaveChangesAsync(cancellationToken);
                return true;
            }

            if (job.FacebookVideoId is null)
            {
                await RestoreLocalQueueAsync(db, job, "Facebook scheduling was not submitted. The original local schedule still applies.", cancellationToken);
                return true;
            }

            FacebookNativeReelStatus? resultStatus = null;
            using (var statusTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
            {
                statusTimeout.CancelAfter(TimeSpan.FromSeconds(20));
                try
                {
                    resultStatus = await publisher.GetNativeStatusAsync(
                        job.FacebookVideoId, page.AccessToken, job.GraphApiVersion, statusTimeout.Token);
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning("Facebook schedule status check failed for job {JobId} ({ErrorType}).",
                        job.Id, ex.GetType().Name);
                }
            }

            now = DateTime.UtcNow;
            if (resultStatus?.HasError == true)
            {
                await SetNativeReviewAsync(db, job, "Facebook reports a Reel processing or publishing error. Check Meta before retrying.", cancellationToken);
                return true;
            }
            if (resultStatus?.PublishStatus == "scheduled")
            {
                if (resultStatus.PublishTimeUnix != new DateTimeOffset(due).ToUnixTimeSeconds())
                {
                    if (resultStatus.PublishTimeUnix.HasValue)
                    {
                        await SetNativeReviewAsync(db, job, "Facebook returned a different scheduled time. Check the Reel in Meta.", cancellationToken);
                        return true;
                    }
                }
                else if (now > due.AddHours(1))
                {
                    await SetNativeReviewAsync(db, job, "Facebook still lists the Reel as scheduled after the due time. Check Meta.", cancellationToken);
                    return true;
                }
                else
                {
                    job.FacebookScheduleStatus = FacebookNativeSchedule.Scheduled;
                    job.FacebookScheduleMessage = "Scheduled time confirmed by Facebook.";
                    var checkAt = due > now ? due : now.AddMinutes(1);
                    if (job.AutoDeleteLocalCopy && job.LocalCopyCleanupStatus is
                        NativeReelCopyCleanup.Pending or NativeReelCopyCleanup.Deferred)
                    {
                        if (job.PublishAsStory)
                        {
                            job.LocalCopyCleanupStatus = NativeReelCopyCleanup.Deferred;
                            job.LocalCopyCleanupMessage = "Keeping the local copy until the Story publishes.";
                            job.LocalCopyCleanupCheckAt = null;
                        }
                        else if (resultStatus.MediaReady)
                        {
                            // Meta must report both processing complete and the exact schedule.
                            if (job.LocalCopyCleanupStatus != NativeReelCopyCleanup.ScheduleMediaReady)
                            {
                                job.LocalCopyCleanupStatus = NativeReelCopyCleanup.ScheduleMediaReady;
                                job.LocalCopyCleanupMessage = "Facebook confirmed the schedule and processed the video. Local cleanup is queued.";
                                job.LocalCopyCleanupCheckAt = now;
                            }
                        }
                        else
                        {
                            job.LocalCopyCleanupStatus = NativeReelCopyCleanup.Deferred;
                            job.LocalCopyCleanupMessage = "Waiting for Facebook to finish processing the video.";
                            job.LocalCopyCleanupCheckAt = null;
                            if (now.AddMinutes(1) < checkAt) checkAt = now.AddMinutes(1);
                        }
                    }
                    job.FacebookScheduleCheckAt = checkAt;
                    job.UpdatedAt = now;
                    await db.SaveChangesAsync(cancellationToken);
                    return true;
                }
            }
            if (resultStatus?.PublishStatus == "published")
            {
                if (now < due || (resultStatus.PublishTimeUnix is { } published
                    && published < new DateTimeOffset(due).ToUnixTimeSeconds()))
                {
                    await SetNativeReviewAsync(db, job, "Facebook reported an early publish. Check the Reel in Meta.", cancellationToken);
                    return true;
                }
                if (job.PublishAsStory)
                {
                    // Persist the manual-review checkpoint before any non-idempotent Story upload.
                    job.FacebookScheduleStatus = FacebookNativeSchedule.StorySending;
                    job.FacebookScheduleCheckAt = now.AddMinutes(35);
                    await db.SaveChangesAsync(cancellationToken);
                    var directory = Path.Combine(Path.GetTempPath(), "smapi-native-reels", job.Id.ToString());
                    try
                    {
                        if (job.S3Key is null || !File.Exists(storage.GetAbsolutePath(job.S3Key)))
                            job.StoryErrorMessage = "The local video required for this Story is missing.";
                        else
                            await PublishStoryIfNeededAsync(job, publisher, page.AccessToken,
                                storage.GetAbsolutePath(job.S3Key), directory, cancellationToken, strict: true);
                    }
                    finally
                    {
                        TryDeleteDirectory(directory);
                    }
                }
                job.Status = FacebookReelUploadJobStatus.Published;
                job.FacebookScheduleStatus = FacebookNativeSchedule.Scheduled;
                job.FacebookScheduleMessage = "Publication confirmed by Facebook.";
                if (job.AutoDeleteLocalCopy && job.LocalCopyCleanupStatus != NativeReelCopyCleanup.Deleted
                    && job.LocalCopyCleanupStatus != NativeReelCopyCleanup.Retained)
                {
                    if (job.PublishAsStory && (job.StoryPublishedAt is null || job.StoryErrorMessage is not null))
                        NativeReelCopyCleanup.Retain(job, "Local copy retained because Facebook Story was not confirmed.");
                    else
                    {
                        job.LocalCopyCleanupStatus = NativeReelCopyCleanup.Pending;
                        job.LocalCopyCleanupMessage = "Facebook publication confirmed. Local cleanup is queued.";
                        job.LocalCopyCleanupCheckAt = now;
                    }
                }
                job.FacebookScheduleCheckAt = null;
                job.CompletedAt = now;
                job.UpdatedAt = now;
                await db.SaveChangesAsync(cancellationToken);
                return true;
            }

            var expires = previous == FacebookNativeSchedule.Scheduled
                ? due.AddHours(1)
                : (job.StartedAt ?? now).AddMinutes(45);
            if (now >= expires)
            {
                await SetNativeReviewAsync(db, job, "Facebook did not confirm the outcome. Check Meta before retrying to avoid duplicate posts.", cancellationToken);
            }
            else
            {
                job.FacebookScheduleCheckAt = now.AddMinutes(1);
                await db.SaveChangesAsync(cancellationToken);
            }
            return true;
        }

        private static async Task RestoreLocalQueueAsync(SmapiDbContext db, FacebookReelUploadJob job,
            string message, CancellationToken cancellationToken)
        {
            if (job.FacebookVideoId is not null)
                throw new InvalidOperationException("Cannot release a job with a potentially submitted Meta Reel.");
            job.Status = FacebookReelUploadJobStatus.Queued;
            job.FacebookScheduleStatus = null;
            job.FacebookScheduleMessage = message;
            NativeReelCopyCleanup.Retain(job, "Local copy retained because Facebook scheduling was not confirmed.");
            job.FacebookScheduleCheckAt = null;
            job.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(cancellationToken);
        }

        private static async Task SetNativeReviewAsync(SmapiDbContext db, FacebookReelUploadJob job,
            string message, CancellationToken cancellationToken)
        {
            job.FacebookScheduleStatus = FacebookNativeSchedule.Review;
            job.FacebookScheduleMessage = message;
            NativeReelCopyCleanup.Retain(job, "Local copy retained because Facebook scheduling was not confirmed.");
            job.FacebookScheduleCheckAt = null;
            job.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(cancellationToken);
        }

        private async Task<int?> GetNextDueQueuedJobIdAsync(CancellationToken cancellationToken)
        {
            using var scope = _scopeFactory.CreateScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<SmapiDbContext>();
            var now = DateTime.UtcNow;

            return await dbContext.FacebookReelUploadJobs
                .AsNoTracking()
                .Where(job => job.Status == FacebookReelUploadJobStatus.Queued
                    && (!job.ScheduledFor.HasValue || job.ScheduledFor <= now))
                .OrderBy(job => job.ScheduledFor ?? job.CreatedAt)
                .Select(job => (int?)job.Id)
                .FirstOrDefaultAsync(cancellationToken);
        }

        private async Task MarkFailedAsync(int jobId, string errorMessage, CancellationToken cancellationToken)
        {
            using var scope = _scopeFactory.CreateScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<SmapiDbContext>();
            var job = await dbContext.FacebookReelUploadJobs.FirstOrDefaultAsync(item => item.Id == jobId, cancellationToken);

            if (job is null || job.Status == FacebookReelUploadJobStatus.FacebookManaged)
            {
                return;
            }

            job.Status = FacebookReelUploadJobStatus.Failed;
            job.ErrorMessage = TrimForLog(errorMessage);
            job.CompletedAt = DateTime.UtcNow;
            job.UpdatedAt = DateTime.UtcNow;

            await dbContext.SaveChangesAsync(cancellationToken);
        }

        private async Task<IReadOnlyList<string>> PrepareStoryVideoPathsAsync(
            string sourceVideoPath,
            string tempDirectory,
            CancellationToken cancellationToken)
        {
            var durationSeconds = await GetVideoDurationSecondsAsync(sourceVideoPath, cancellationToken);
            if (durationSeconds <= StorySegmentSeconds + 0.5d)
            {
                _logger.LogInformation(
                    "Story video is {Duration:N1}s; using the original file without splitting.",
                    durationSeconds);
                return new[] { sourceVideoPath };
            }

            var storyDirectory = Path.Combine(tempDirectory, "story-segments");
            Directory.CreateDirectory(storyDirectory);

            var segmentPaths = new List<string>();
            for (var startSeconds = 0d; startSeconds < durationSeconds; startSeconds += StorySegmentSeconds)
            {
                var remainingSeconds = durationSeconds - startSeconds;
                if (remainingSeconds < 1d)
                {
                    break;
                }

                var segmentSeconds = Math.Min(StorySegmentSeconds, remainingSeconds);
                var segmentPath = Path.Combine(storyDirectory, $"story-part-{segmentPaths.Count + 1:000}.mp4");
                await CreateStorySegmentAsync(
                    sourceVideoPath,
                    segmentPath,
                    startSeconds,
                    segmentSeconds,
                    cancellationToken);
                segmentPaths.Add(segmentPath);
            }

            if (segmentPaths.Count == 0)
            {
                throw new InvalidOperationException("No Facebook Page Story video segments could be created.");
            }

            _logger.LogInformation(
                "Prepared {SegmentCount} Facebook Page Story segment(s) from a {Duration:N1}s video.",
                segmentPaths.Count,
                durationSeconds);

            return segmentPaths;
        }

        private async Task<double> GetVideoDurationSecondsAsync(string sourceVideoPath, CancellationToken cancellationToken)
        {
            var result = await RunProcessAsync(
                "ffprobe",
                new[]
                {
                    "-v", "error",
                    "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1",
                    sourceVideoPath
                },
                cancellationToken);

            if (result.ExitCode != 0)
            {
                throw new InvalidOperationException($"ffprobe failed while reading Story video duration: {TrimForLog(result.Stderr)}");
            }

            if (!double.TryParse(result.Stdout.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var durationSeconds)
                || durationSeconds <= 0d)
            {
                throw new InvalidOperationException($"ffprobe returned an invalid Story video duration: {TrimForLog(result.Stdout)}");
            }

            return durationSeconds;
        }

        private async Task CreateStorySegmentAsync(
            string sourceVideoPath,
            string segmentPath,
            double startSeconds,
            double segmentSeconds,
            CancellationToken cancellationToken)
        {
            var result = await RunProcessAsync(
                "ffmpeg",
                new[]
                {
                    "-y",
                    "-hide_banner",
                    "-loglevel", "error",
                    "-ss", startSeconds.ToString("0.###", CultureInfo.InvariantCulture),
                    "-i", sourceVideoPath,
                    "-t", segmentSeconds.ToString("0.###", CultureInfo.InvariantCulture),
                    "-map", "0:v:0",
                    "-map", "0:a?",
                    "-sn",
                    "-dn",
                    "-vf", "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1",
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "23",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "128k",
                    "-ar", "44100",
                    "-ac", "2",
                    "-movflags", "+faststart",
                    segmentPath
                },
                cancellationToken);

            if (result.ExitCode != 0)
            {
                throw new InvalidOperationException($"ffmpeg failed while creating a Story segment: {TrimForLog(result.Stderr)}");
            }

            var segmentInfo = new FileInfo(segmentPath);
            if (!segmentInfo.Exists || segmentInfo.Length == 0)
            {
                throw new InvalidOperationException("ffmpeg created an empty Facebook Page Story segment.");
            }
        }

        private static async Task<(int ExitCode, string Stdout, string Stderr)> RunProcessAsync(
            string fileName,
            IReadOnlyList<string> arguments,
            CancellationToken cancellationToken)
        {
            using var process = new Process();
            process.StartInfo.FileName = fileName;
            process.StartInfo.RedirectStandardOutput = true;
            process.StartInfo.RedirectStandardError = true;
            process.StartInfo.UseShellExecute = false;
            process.StartInfo.CreateNoWindow = true;

            foreach (var argument in arguments)
            {
                process.StartInfo.ArgumentList.Add(argument);
            }

            try
            {
                process.Start();
            }
            catch (Exception ex)
            {
                throw new InvalidOperationException($"{fileName} could not be started.", ex);
            }

            var stdoutTask = process.StandardOutput.ReadToEndAsync(cancellationToken);
            var stderrTask = process.StandardError.ReadToEndAsync(cancellationToken);
            await process.WaitForExitAsync(cancellationToken);

            return (process.ExitCode, await stdoutTask, await stderrTask);
        }

        private static void TryDeleteDirectory(string tempDirectory)
        {
            try
            {
                if (Directory.Exists(tempDirectory))
                {
                    Directory.Delete(tempDirectory, recursive: true);
                }
            }
            catch
            {
                // Temporary files are cleaned best-effort; failed cleanup should not hide upload errors.
            }
        }

        private static string TrimForLog(string value)
        {
            value = value.Trim();
            return value.Length <= 2000 ? value : value[..2000];
        }
    }
}

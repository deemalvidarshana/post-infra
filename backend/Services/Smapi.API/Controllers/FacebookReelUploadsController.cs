using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Models.DTOs;
using Smapi.API.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Smapi.API.Controllers
{
    [Route("api/[controller]")]
    [ApiController]
    public class FacebookReelUploadsController : ControllerBase
    {
        private readonly SmapiDbContext _context;
        private readonly IFacebookReelUploadQueue _queue;
        private readonly ILocalVideoStorageService _storage;
        private readonly ILogger<FacebookReelUploadsController> _logger;

        public FacebookReelUploadsController(
            SmapiDbContext context, 
            IFacebookReelUploadQueue queue,
            ILocalVideoStorageService storage,
            ILogger<FacebookReelUploadsController> logger)
        {
            _context = context;
            _queue = queue;
            _storage = storage;
            _logger = logger;
        }

        [HttpGet("{userId}")]
        public async Task<ActionResult<IEnumerable<FacebookReelUploadJobResponse>>> GetJobs(
            string userId,
            [FromQuery] string? pageId,
            [FromQuery] string? platform,
            CancellationToken cancellationToken)
        {
            var query = _context.FacebookReelUploadJobs
                .AsNoTracking()
                .Where(job => job.UserId == userId);

            if (!string.IsNullOrWhiteSpace(pageId))
            {
                query = query.Where(job => job.PageId == pageId);
            }

            var normalizedPlatform = NormalizeSourcePlatform(platform);
            if (!string.IsNullOrWhiteSpace(normalizedPlatform))
            {
                query = query.Where(job => job.FacebookPostUrl != null
                    && job.FacebookPostUrl.Platform == normalizedPlatform);
            }

            var jobs = await query
                .OrderByDescending(job => job.CreatedAt)
                .Take(200)
                .Select(job => ToResponse(job))
                .ToListAsync(cancellationToken);

            return Ok(jobs);
        }

        [HttpPost("facebook-schedule")]
        [RequestSizeLimit(20_480)]
        public async Task<IActionResult> ScheduleOnFacebook(
            [FromBody] ScheduleFacebookReelsRequest request,
            [FromServices] FacebookNativeScheduleOperatorVerifier verifier,
            CancellationToken cancellationToken)
        {
            var page = await GetSchedulePageAsync(request.UserId, request.PageId, cancellationToken);
            if (page is null) return NotFound();
            Response.Headers.CacheControl = "no-store";
            var approval = await verifier.VerifyAsync(request.OperatorEmail, request.OperatorPassword,
                cancellationToken, TenantRequest.Get(HttpContext)?.AccountId);
            if (approval == FacebookOperatorVerification.Throttled)
            {
                Response.Headers.RetryAfter = "60";
                return StatusCode(429, new { message = "Too many scheduling verification attempts. Try again in a minute." });
            }
            if (approval == FacebookOperatorVerification.Unavailable)
                return StatusCode(503, new { message = "Account verification is temporarily unavailable. Please try again." });
            if (approval != FacebookOperatorVerification.Approved)
                return StatusCode(403, new { message = "This account could not be authorized for Facebook scheduling." });

            var ids = request.JobIds.Distinct().ToArray();
            await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);
            await _context.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT pg_advisory_xact_lock({FacebookNativeSchedule.StorageLock})", cancellationToken);
            var jobs = await _context.FacebookReelUploadJobs.AsNoTracking()
                .Where(job => ids.Contains(job.Id) && job.UserId == page.UserId && job.PageId == page.PageId)
                .ToDictionaryAsync(job => job.Id, cancellationToken);
            var results = new List<FacebookScheduleJobResult>();
            foreach (var id in ids)
            {
                if (!jobs.TryGetValue(id, out var job))
                {
                    results.Add(new(id, "rejected", "Queue job not found on this Facebook Page."));
                    continue;
                }
                if (job.Status == FacebookReelUploadJobStatus.FacebookManaged)
                {
                    var result = job.FacebookScheduleStatus switch
                    {
                        FacebookNativeSchedule.Scheduled => new FacebookScheduleJobResult(id, "scheduled", "Already scheduled on Facebook."),
                        FacebookNativeSchedule.Review => new FacebookScheduleJobResult(id, "rejected", "Check this job in Meta before retrying."),
                        _ => new FacebookScheduleJobResult(id, "pending", "Already being sent or checked.")
                    };
                    results.Add(result);
                    continue;
                }

                var now = DateTime.UtcNow;
                if (job.Status != FacebookReelUploadJobStatus.Queued || job.FacebookScheduleStatus is not null
                    || job.FacebookVideoId is not null || job.FacebookPostId is not null
                    || job.ScheduledFor is not { } due || !FacebookNativeSchedule.IsInWindow(due, now))
                {
                    results.Add(new(id, "rejected", "Only unsent queued Reels scheduled more than 10 minutes and up to 29 days ahead are eligible."));
                    continue;
                }
                if (!HasExistingLocalDownload(job.S3Key))
                {
                    results.Add(new(id, "rejected", "The local video is missing."));
                    continue;
                }
                // Count known scheduled/published app jobs conservatively across the Page.
                // External Page activity is not visible to this local admission check.
                var earliest = due.AddHours(-24);
                var latest = due.AddHours(24);
                var nearby = await _context.FacebookReelUploadJobs.AsNoTracking().CountAsync(item =>
                    item.PageId == page.PageId && item.Id != id
                    && ((item.Status != FacebookReelUploadJobStatus.Published
                         && item.Status != FacebookReelUploadJobStatus.Failed
                         && item.Status != FacebookReelUploadJobStatus.Paused
                         && item.ScheduledFor > earliest && item.ScheduledFor < latest)
                        || (item.Status == FacebookReelUploadJobStatus.Published
                            && item.CompletedAt > earliest && item.CompletedAt < latest)), cancellationToken);
                if (nearby >= 30)
                {
                    results.Add(new(id, "rejected", "Too many Page Reels are already planned around that time."));
                    continue;
                }

                // Pin before any network call so even an old worker will not publish this job locally.
                var claimed = await _context.FacebookReelUploadJobs.Where(item =>
                    item.Id == id && item.UserId == page.UserId && item.PageId == page.PageId
                    && item.Status == FacebookReelUploadJobStatus.Queued && item.FacebookScheduleStatus == null
                    && item.ScheduledFor == due && item.S3Key == job.S3Key && item.UpdatedAt == job.UpdatedAt
                    && item.FacebookVideoId == null && item.FacebookPostId == null)
                    .ExecuteUpdateAsync(set => set
                        .SetProperty(item => item.Status, FacebookReelUploadJobStatus.FacebookManaged)
                        .SetProperty(item => item.FacebookScheduleStatus, FacebookNativeSchedule.Pending)
                        .SetProperty(item => item.FacebookScheduleMessage, "Waiting to send to Facebook.")
                        .SetProperty(item => item.FacebookScheduleCheckAt, now)
                        .SetProperty(item => item.AutoDeleteLocalCopy, request.AutoDeleteLocalCopy)
                        .SetProperty(item => item.LocalCopyCleanupStatus, request.AutoDeleteLocalCopy
                            ? NativeReelCopyCleanup.Pending : null)
                        .SetProperty(item => item.LocalCopyCleanupMessage, request.AutoDeleteLocalCopy
                            ? "Waiting for Facebook schedule confirmation." : null)
                        .SetProperty(item => item.LocalCopyCleanupFingerprint, (string?)null)
                        .SetProperty(item => item.LocalCopyCleanupCheckAt, (DateTime?)null)
                        .SetProperty(item => item.UpdatedAt, now), cancellationToken);
                results.Add(claimed == 1 ? new(id, "pending", "Waiting to send to Facebook.")
                    : new(id, "rejected", "This job changed; refresh the queue and try again."));
            }
            await transaction.CommitAsync(cancellationToken);
            return Accepted(new { results });
        }

        [HttpPost("{id}/retry")]
        public async Task<IActionResult> RetryJob(int id, CancellationToken cancellationToken)
        {
            var job = await _context.FacebookReelUploadJobs.FindAsync(new object[] { id }, cancellationToken);
            if (job == null)
            {
                return NotFound(new { success = false, message = "Upload job not found." });
            }

            if (job.Status == FacebookReelUploadJobStatus.FacebookManaged)
                return Conflict(new { message = "This Reel is managed by Facebook. Check it on Meta first." });

            if (job.Status == FacebookReelUploadJobStatus.Published)
            {
                return BadRequest(new { success = false, message = "This job has already been published successfully." });
            }

            job.Status = FacebookReelUploadJobStatus.Queued;
            job.ErrorMessage = null;
            job.FacebookStoryId = null;
            job.StoryPublishedAt = null;
            job.StoryErrorMessage = null;
            job.Attempts = 0;
            job.ScheduledFor = DateTime.UtcNow; // Trigger immediately
            job.UpdatedAt = DateTime.UtcNow;

            await _context.SaveChangesAsync(cancellationToken);
            
            await _queue.QueueAsync(new FacebookReelUploadWorkItem(job.Id, new CreateFacebookReelUploadJobRequest()), cancellationToken);

            return Ok(new { success = true, message = "Job has been queued for re-upload." });
        }

        [HttpDelete("{id}")]
        public async Task<IActionResult> DeleteJob(int id, CancellationToken cancellationToken)
        {
            await using var storageTransaction = await _context.Database.BeginTransactionAsync(cancellationToken);
            await _context.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT pg_advisory_xact_lock({FacebookNativeSchedule.StorageLock})", cancellationToken);

            var job = await _context.FacebookReelUploadJobs
                .Include(item => item.FacebookPostUrl)
                .FirstOrDefaultAsync(item => item.Id == id, cancellationToken);

            if (job == null)
            {
                return NotFound(new { success = false, message = "Upload job not found." });
            }

            List<FacebookReelUploadJob> linkedJobs;
            if (job.FacebookPostUrlId.HasValue)
            {
                linkedJobs = await _context.FacebookReelUploadJobs
                    .Where(item => item.FacebookPostUrlId == job.FacebookPostUrlId.Value)
                    .ToListAsync(cancellationToken);

                _context.FacebookReelUploadJobs.RemoveRange(linkedJobs);

                if (job.FacebookPostUrl is not null)
                {
                    _context.FacebookPostUrls.Remove(job.FacebookPostUrl);
                }
            }
            else
            {
                linkedJobs = new List<FacebookReelUploadJob> { job };
                _context.FacebookReelUploadJobs.Remove(job);
            }

            if (linkedJobs.Any(item => item.Status == FacebookReelUploadJobStatus.FacebookManaged))
                return Conflict(new { message = "An affected Reel is still managed by Facebook." });

            var keys = linkedJobs.Select(item => item.S3Key).Concat(new[] { job.FacebookPostUrl?.S3Key }).ToArray();
            if (await _context.FacebookReelUploadJobs.AnyAsync(item =>
                item.Status == FacebookReelUploadJobStatus.FacebookManaged
                && item.S3Key != null && keys.Contains(item.S3Key), cancellationToken))
                return Conflict(new { message = "A local file is still needed by a Facebook-managed Reel." });

            await _context.SaveChangesAsync(cancellationToken);
            var deletedFileCount = DeleteLocalFiles(keys);
            await storageTransaction.CommitAsync(cancellationToken);

            return Ok(new
            {
                success = true,
                message = $"Permanently deleted upload job #{id}, its source database record, and {deletedFileCount} local video file(s)."
            });
        }

        [HttpDelete("page/{userId}/{pageId}")]
        public async Task<IActionResult> DeletePageVideos(
            string userId,
            string pageId,
            [FromQuery] string? platform,
            CancellationToken cancellationToken)
        {
            await using var storageTransaction = await _context.Database.BeginTransactionAsync(cancellationToken);
            await _context.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT pg_advisory_xact_lock({FacebookNativeSchedule.StorageLock})", cancellationToken);

            userId = userId.Trim();
            pageId = pageId.Trim();
            var normalizedPlatform = NormalizeSourcePlatform(platform);

            if (string.IsNullOrWhiteSpace(userId) || string.IsNullOrWhiteSpace(pageId))
            {
                return BadRequest(new { success = false, message = "User ID and Facebook Page are required." });
            }

            if (string.IsNullOrWhiteSpace(normalizedPlatform))
            {
                return BadRequest(new { success = false, message = "Select a valid source platform before deleting videos." });
            }

            var posts = await _context.FacebookPostUrls
                .Where(post => post.UserId == userId
                    && post.PageId == pageId
                    && post.Platform == normalizedPlatform)
                .ToListAsync(cancellationToken);

            var postIds = posts.Select(post => post.Id).ToList();
            var linkedJobs = postIds.Count == 0
                ? new List<FacebookReelUploadJob>()
                : await _context.FacebookReelUploadJobs
                    .Where(job => job.UserId == userId
                        && job.PageId == pageId
                        && job.FacebookPostUrlId.HasValue
                        && postIds.Contains(job.FacebookPostUrlId.Value))
                    .ToListAsync(cancellationToken);

            if (posts.Count == 0 && linkedJobs.Count == 0)
            {
                return Ok(new
                {
                    success = true,
                    message = $"No {normalizedPlatform} videos were found to delete.",
                    deletedPostCount = 0,
                    deletedJobCount = 0,
                    deletedFileCount = 0
                });
            }

            if (linkedJobs.Any(item => item.Status == FacebookReelUploadJobStatus.FacebookManaged))
                return Conflict(new { message = "An affected Reel is still managed by Facebook." });

            var keys = posts.Select(post => post.S3Key).Concat(linkedJobs.Select(job => job.S3Key)).ToArray();
            _context.FacebookReelUploadJobs.RemoveRange(linkedJobs);
            _context.FacebookPostUrls.RemoveRange(posts);
            if (await _context.FacebookReelUploadJobs.AnyAsync(item =>
                item.Status == FacebookReelUploadJobStatus.FacebookManaged
                && item.S3Key != null && keys.Contains(item.S3Key), cancellationToken))
                return Conflict(new { message = "A local file is still needed by a Facebook-managed Reel." });

            await _context.SaveChangesAsync(cancellationToken);
            var deletedFileCount = DeleteLocalFiles(keys);
            await storageTransaction.CommitAsync(cancellationToken);

            return Ok(new
            {
                success = true,
                message = $"Deleted {posts.Count} {normalizedPlatform} video(s), {linkedJobs.Count} queued job(s), and {deletedFileCount} local file(s).",
                deletedPostCount = posts.Count,
                deletedJobCount = linkedJobs.Count,
                deletedFileCount
            });
        }

        [HttpPost("{id}/pause")]
        public async Task<IActionResult> PauseJob(int id, CancellationToken cancellationToken)
        {
            var job = await _context.FacebookReelUploadJobs.FindAsync(new object[] { id }, cancellationToken);
            if (job == null)
            {
                return NotFound(new { success = false, message = "Upload job not found." });
            }

            if (job.Status == FacebookReelUploadJobStatus.FacebookManaged)
                return Conflict(new { message = "This Reel is managed by Facebook. Check it on Meta first." });

            if (job.Status != FacebookReelUploadJobStatus.Queued)
            {
                return BadRequest(new { success = false, message = "Only queued jobs can be paused." });
            }

            job.Status = FacebookReelUploadJobStatus.Paused;
            job.UpdatedAt = DateTime.UtcNow;

            await _context.SaveChangesAsync(cancellationToken);

            return Ok(new
            {
                success = true,
                message = $"Paused upload job #{job.Id}.",
                job = ToResponse(job)
            });
        }

        [HttpPost("{id}/resume")]
        public async Task<IActionResult> ResumeJob(
            int id,
            [FromBody] ResumeFacebookReelUploadJobRequest request,
            CancellationToken cancellationToken)
        {
            var job = await _context.FacebookReelUploadJobs.FindAsync(new object[] { id }, cancellationToken);
            if (job == null)
            {
                return NotFound(new { success = false, message = "Upload job not found." });
            }

            if (job.Status == FacebookReelUploadJobStatus.FacebookManaged)
                return Conflict(new { message = "This Reel is managed by Facebook. Check it on Meta first." });

            if (job.Status != FacebookReelUploadJobStatus.Paused)
            {
                return BadRequest(new { success = false, message = "Only paused jobs can be started again." });
            }

            var scheduledFor = NormalizeUtc(request.ScheduledFor);
            if (scheduledFor < DateTime.UtcNow.AddMinutes(-1))
            {
                return BadRequest(new { success = false, message = "Select a future publish time before starting this job." });
            }

            job.Status = FacebookReelUploadJobStatus.Queued;
            job.ScheduledFor = scheduledFor;
            job.GraphApiVersion = NormalizeGraphApiVersion(request.GraphApiVersion);
            job.ErrorMessage = null;
            job.UpdatedAt = DateTime.UtcNow;

            await _context.SaveChangesAsync(cancellationToken);

            return Ok(new
            {
                success = true,
                message = $"Started upload job #{job.Id} for {job.ScheduledFor.Value.ToLocalTime():g}.",
                job = ToResponse(job)
            });
        }

        [HttpPatch("{id}/story")]
        public async Task<IActionResult> UpdateStoryPublishing(
            int id,
            [FromBody] UpdateFacebookReelUploadStoryRequest request,
            CancellationToken cancellationToken)
        {
            var job = await _context.FacebookReelUploadJobs.FindAsync(new object[] { id }, cancellationToken);
            if (job == null)
            {
                return NotFound(new { success = false, message = "Upload job not found." });
            }

            if (job.Status == FacebookReelUploadJobStatus.FacebookManaged)
                return Conflict(new { message = "This Reel is managed by Facebook. Check it on Meta first." });

            if (job.Status is not (FacebookReelUploadJobStatus.Queued or FacebookReelUploadJobStatus.Paused))
            {
                return BadRequest(new { success = false, message = "Story publishing can only be changed before the job is published." });
            }

            job.PublishAsStory = request.PublishAsStory;
            job.FacebookStoryId = null;
            job.StoryPublishedAt = null;
            job.StoryErrorMessage = null;
            job.UpdatedAt = DateTime.UtcNow;

            await _context.SaveChangesAsync(cancellationToken);

            return Ok(new
            {
                success = true,
                message = job.PublishAsStory
                    ? $"Upload job #{job.Id} will also publish as a Facebook Story."
                    : $"Facebook Story publishing disabled for upload job #{job.Id}.",
                job = ToResponse(job)
            });
        }

        [HttpPost]
        public async Task<ActionResult<FacebookReelUploadJobResponse>> CreateJob(
            [FromBody] CreateFacebookReelUploadJobRequest request,
            CancellationToken cancellationToken)
        {
            request.UserId = request.UserId.Trim();
            request.PageId = request.PageId.Trim();
            request.GraphApiVersion = NormalizeGraphApiVersion(request.GraphApiVersion);
            request.Platform = NormalizeSourcePlatform(request.Platform) ?? SocialPostPlatform.Facebook;

            if (string.IsNullOrWhiteSpace(request.UserId)
                || string.IsNullOrWhiteSpace(request.PageId))
            {
                return BadRequest(new { success = false, message = "User ID and Facebook Page are required." });
            }

            var page = await _context.FacebookPages
                .AsNoTracking()
                .FirstOrDefaultAsync(item => item.UserId == request.UserId && item.PageId == request.PageId, cancellationToken);

            if (page is null)
            {
                return BadRequest(new { success = false, message = "Connect this Facebook Page before creating Reel upload jobs." });
            }

            await using var storageTransaction = request.FacebookPostUrlId.HasValue
                ? await _context.Database.BeginTransactionAsync(cancellationToken) : null;
            if (storageTransaction is not null)
                await _context.Database.ExecuteSqlInterpolatedAsync(
                    $"SELECT pg_advisory_xact_lock({FacebookNativeSchedule.StorageLock})", cancellationToken);

            FacebookPostUrl? scrapedPost = null;
            if (request.FacebookPostUrlId.HasValue)
            {
                scrapedPost = await _context.FacebookPostUrls
                    .FirstOrDefaultAsync(
                        post => post.UserId == request.UserId
                            && post.Id == request.FacebookPostUrlId.Value
                            && post.PageId == request.PageId,
                        cancellationToken);

                if (scrapedPost is null)
                {
                    return BadRequest(new { success = false, message = "Selected scraped reel was not found for this user." });
                }

                if (scrapedPost.Platform != request.Platform
                    || scrapedPost.S3UploadStatus is not (FacebookPostS3UploadStatus.Downloaded or FacebookPostS3UploadStatus.Uploaded)
                    || string.IsNullOrWhiteSpace(scrapedPost.S3Key)
                    || !HasExistingLocalDownload(scrapedPost))
                {
                    if (scrapedPost.Platform == request.Platform)
                    {
                        MarkLocalDownloadMissing(scrapedPost);
                        await _context.SaveChangesAsync(cancellationToken);
                        if (storageTransaction is not null) await storageTransaction.CommitAsync(cancellationToken);
                    }

                    return BadRequest(new { success = false, message = $"Only locally downloaded {request.Platform} videos can be queued for publishing." });
                }

                var existingJob = await _context.FacebookReelUploadJobs
                    .AsNoTracking()
                    .Where(job => job.UserId == request.UserId
                        && job.PageId == request.PageId
                        && job.FacebookPostUrlId == scrapedPost.Id
                        && job.Status != FacebookReelUploadJobStatus.Failed)
                    .OrderByDescending(job => job.UpdatedAt)
                    .FirstOrDefaultAsync(cancellationToken);

                if (existingJob is not null)
                {
                    return Conflict(new
                    {
                        success = false,
                        message = $"This {request.Platform} video already has upload job #{existingJob.Id}. Delete it first before queueing the same video again.",
                        job = ToResponse(existingJob)
                    });
                }
            }

            var videoSourceUrl = FirstNonEmpty(
                request.VideoUrl,
                scrapedPost?.VideoUrl,
                scrapedPost?.PermalinkUrl);

            if (string.IsNullOrWhiteSpace(videoSourceUrl)
                || !Uri.TryCreate(videoSourceUrl, UriKind.Absolute, out var parsedVideoUrl)
                || (parsedVideoUrl.Scheme != Uri.UriSchemeHttp && parsedVideoUrl.Scheme != Uri.UriSchemeHttps))
            {
                return BadRequest(new { success = false, message = "A valid direct video URL or scraped reel URL is required." });
            }

            var caption = FirstNonEmpty(request.Caption, scrapedPost?.Caption);
            var job = new FacebookReelUploadJob
            {
                UserId = request.UserId,
                PageId = request.PageId,
                PageName = page.PageName,
                FacebookPostUrlId = scrapedPost?.Id,
                VideoSourceUrl = videoSourceUrl,
                Caption = caption,
                S3Key = scrapedPost?.S3Key,
                S3Bucket = scrapedPost?.S3Bucket,
                S3Region = scrapedPost?.S3Region,
                Status = FacebookReelUploadJobStatus.Queued,
                GraphApiVersion = request.GraphApiVersion,
                PublishAsStory = request.PublishAsStory,
                ScheduledFor = DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
                RetainUntil = DateTime.UtcNow.AddDays(7)
            };

            _context.FacebookReelUploadJobs.Add(job);
            await _context.SaveChangesAsync(cancellationToken);

            if (storageTransaction is not null) await storageTransaction.CommitAsync(cancellationToken);

            await _queue.QueueAsync(new FacebookReelUploadWorkItem(job.Id, request), cancellationToken);

            return Accepted(ToResponse(job));
        }

        [HttpGet("last-schedule/{userId}/{pageId}/{platform}")]
        public async Task<IActionResult> GetLastSchedule(string userId, string pageId, string platform,
            CancellationToken cancellationToken)
        {
            var normalized = NormalizeSourcePlatform(platform);
            if (normalized is null) return BadRequest();
            var connection = await GetSchedulePageAsync(userId, pageId, cancellationToken);
            if (connection is null) return NotFound();
            Response.Headers.CacheControl = "no-store";
            return Ok(new { schedule = await ReadScheduleAsync(connection.Id, normalized, cancellationToken) });
        }

        [HttpPut("last-schedule/{userId}/{pageId}/{platform}")]
        public async Task<IActionResult> ImportLastSchedule(string userId, string pageId, string platform,
            FacebookQueueScheduleForm form, CancellationToken cancellationToken)
        {
            var normalized = NormalizeSourcePlatform(platform);
            if (normalized is null || form.DailyPostCount is < 1 or > 48
                || form.TimezoneOffsetMinutes is < -840 or > 840
                || !DateTime.TryParseExact(form.StartAt, "yyyy-MM-dd'T'HH:mm", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out _)
                || form.DailyTimes is null || form.DailyTimes.Length != form.DailyPostCount
                || form.DailyTimes.Any(value => !TimeOnly.TryParseExact(value, "HH:mm",
                    CultureInfo.InvariantCulture, DateTimeStyles.None, out _))
                || form.DailyTimes.Distinct().Count() != form.DailyPostCount)
                return BadRequest();

            var connection = await GetSchedulePageAsync(userId, pageId, cancellationToken);
            if (connection is null) return NotFound();
            await WriteScheduleAsync(connection.Id, normalized, form, overwrite: false, cancellationToken);
            Response.Headers.CacheControl = "no-store";
            return Ok(new { schedule = await ReadScheduleAsync(connection.Id, normalized, cancellationToken) });
        }

        private async Task<FacebookPage?> GetSchedulePageAsync(string userId, string pageId,
            CancellationToken cancellationToken)
        {
            const string prefix = "Bearer ";
            var authorization = Request.Headers.Authorization.ToString();
            if (!authorization.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
                || authorization.Length <= prefix.Length || authorization.Length > 8192) return null;

            var connection = await _context.FacebookPages.AsNoTracking().FirstOrDefaultAsync(
                page => page.UserId == userId && page.PageId == pageId, cancellationToken);
            return connection is not null && !string.IsNullOrEmpty(connection.AccessToken)
                && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(connection.AccessToken),
                    Encoding.UTF8.GetBytes(authorization[prefix.Length..])) ? connection : null;
        }

        private Task<FacebookQueueScheduleForm?> ReadScheduleAsync(int facebookPageId, string platform,
            CancellationToken cancellationToken) =>
            _context.FacebookQueueSchedules.AsNoTracking()
                .Where(item => item.FacebookPageId == facebookPageId && item.Platform == platform)
                .Select(item => new FacebookQueueScheduleForm(item.DailyPostCount, item.StartAt, item.DailyTimes,
                    item.TimezoneOffsetMinutes))
                .SingleOrDefaultAsync(cancellationToken);

        private Task<int> WriteScheduleAsync(int facebookPageId, string platform, FacebookQueueScheduleForm form,
            bool overwrite, CancellationToken cancellationToken) =>
            overwrite ? _context.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "FacebookQueueSchedules"
                    ("FacebookPageId", "Platform", "DailyPostCount", "StartAt", "DailyTimes", "TimezoneOffsetMinutes")
                VALUES ({facebookPageId}, {platform}, {form.DailyPostCount}, {form.StartAt}, {form.DailyTimes}, {form.TimezoneOffsetMinutes})
                ON CONFLICT ("FacebookPageId", "Platform") DO UPDATE SET
                    "DailyPostCount" = EXCLUDED."DailyPostCount", "StartAt" = EXCLUDED."StartAt",
                    "DailyTimes" = EXCLUDED."DailyTimes", "TimezoneOffsetMinutes" = EXCLUDED."TimezoneOffsetMinutes"
                """, cancellationToken)
            : _context.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "FacebookQueueSchedules"
                    ("FacebookPageId", "Platform", "DailyPostCount", "StartAt", "DailyTimes", "TimezoneOffsetMinutes")
                VALUES ({facebookPageId}, {platform}, {form.DailyPostCount}, {form.StartAt}, {form.DailyTimes}, {form.TimezoneOffsetMinutes})
                ON CONFLICT ("FacebookPageId", "Platform") DO NOTHING
                """, cancellationToken);

        [HttpPost("batch")]
        public async Task<ActionResult<FacebookReelUploadBatchResponse>> CreateBatch(
            [FromBody] CreateFacebookReelUploadBatchRequest request,
            CancellationToken cancellationToken)
        {
            request.UserId = request.UserId.Trim();
            request.PageId = request.PageId.Trim();
            request.GraphApiVersion = NormalizeGraphApiVersion(request.GraphApiVersion);
            request.Platform = NormalizeSourcePlatform(request.Platform) ?? SocialPostPlatform.Facebook;

            _logger.LogInformation("CreateBatch request received. UserId: {UserId}, PageId: {PageId}, Platform: {Platform}, DailyPostCount: {DailyPostCount}, StartAt: {StartAt}, IncludeQueued: {IncludeQueued}",
                request.UserId, request.PageId, request.Platform, request.DailyPostCount, request.StartAt, request.IncludeQueued);

            if (string.IsNullOrWhiteSpace(request.UserId)
                || string.IsNullOrWhiteSpace(request.PageId))
            {
                _logger.LogWarning("CreateBatch: User ID or Page ID is missing.");
                return BadRequest(new { success = false, message = "User ID and Facebook Page are required." });
            }

            request.DailyPostCount = Math.Clamp(request.DailyPostCount, 1, 48);
            var startAt = NormalizeUtc(request.StartAt ?? DateTime.UtcNow);
            var interval = TimeSpan.FromHours(24d / request.DailyPostCount);
            var dailyTimes = ParseDailyTimes(request.DailyTimes);

            if (interval < TimeSpan.FromMinutes(5))
            {
                _logger.LogWarning("CreateBatch: Interval {Interval} is too short.", interval);
                return BadRequest(new { success = false, message = "Daily post count is too high for a safe publishing interval." });
            }

            if (dailyTimes.Count > 0 && dailyTimes.Count != request.DailyPostCount)
            {
                return BadRequest(new { success = false, message = $"Enter exactly {request.DailyPostCount} daily publish time(s)." });
            }

            var page = await _context.FacebookPages
                .AsNoTracking()
                .FirstOrDefaultAsync(item => item.UserId == request.UserId && item.PageId == request.PageId, cancellationToken);

            if (page is null)
            {
                _logger.LogWarning("CreateBatch: FacebookPage not found for UserId: {UserId} and PageId: {PageId}", request.UserId, request.PageId);
                return BadRequest(new { success = false, message = "Connect this Facebook Page before creating Reel upload jobs." });
            }
            
            _logger.LogInformation("CreateBatch: Found page {PageName}. Starting job creation.", page.PageName);

            // Hold the same storage lock from source selection through creation. A newly
            // queued job cannot start referencing a file during confirmed native cleanup.
            await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);
            await _context.Database.ExecuteSqlInterpolatedAsync(
                $"SELECT pg_advisory_xact_lock({FacebookNativeSchedule.StorageLock})", cancellationToken);

            var matchedPosts = await _context.FacebookPostUrls
                .Where(post => post.UserId == request.UserId)
                .Where(post => post.PageId == request.PageId)
                .Where(post => post.Platform == request.Platform)
                .Where(post => (post.S3UploadStatus == FacebookPostS3UploadStatus.Downloaded
                        || post.S3UploadStatus == FacebookPostS3UploadStatus.Uploaded)
                    && post.S3Key != null
                    && post.S3Key != "")
                .OrderByDescending(post => post.PostCreatedAt ?? post.ScrapedAt)
                .Take(500)
                .ToListAsync(cancellationToken);

            var missingLocalFileCount = 0;
            var availablePosts = new List<FacebookPostUrl>();
            foreach (var post in matchedPosts)
            {
                if (HasExistingLocalDownload(post))
                {
                    availablePosts.Add(post);
                    continue;
                }

                MarkLocalDownloadMissing(post);
                missingLocalFileCount++;
            }

            if (missingLocalFileCount > 0)
            {
                await _context.SaveChangesAsync(cancellationToken);
            }

            matchedPosts = availablePosts;

            var matchedPostIds = matchedPosts.Select(post => post.Id).ToList();
            var existingJobs = matchedPostIds.Count == 0
                ? new List<FacebookReelUploadJob>()
                : await _context.FacebookReelUploadJobs
                    .Where(job => job.UserId == request.UserId
                        && job.PageId == request.PageId
                        && job.FacebookPostUrlId.HasValue
                        && matchedPostIds.Contains(job.FacebookPostUrlId.Value)
                        && job.Status != FacebookReelUploadJobStatus.Failed)
                    .OrderByDescending(job => job.CreatedAt)
                    .ToListAsync(cancellationToken);

            var duplicateExistingJobs = new List<FacebookReelUploadJob>();
            var existingJobsByPostId = existingJobs
                .GroupBy(job => job.FacebookPostUrlId!.Value)
                .ToDictionary(
                    group => group.Key,
                    group =>
                    {
                        var primaryJob = group
                            .OrderByDescending(job => job.Status == FacebookReelUploadJobStatus.FacebookManaged)
                            .ThenByDescending(job => job.Status == FacebookReelUploadJobStatus.Published)
                            .ThenByDescending(job => job.Status == FacebookReelUploadJobStatus.Queued)
                            .ThenByDescending(job => job.UpdatedAt)
                            .First();

                        duplicateExistingJobs.AddRange(group.Where(job => job.Id != primaryJob.Id && job.Status != FacebookReelUploadJobStatus.FacebookManaged));
                        return primaryJob;
                    });

            var jobs = new List<FacebookReelUploadJob>();
            var rescheduledJobs = new List<FacebookReelUploadJob>();
            var skippedCount = 0;
            var scheduleIndex = 0;
            foreach (var post in matchedPosts)
            {
                if (existingJobsByPostId.TryGetValue(post.Id, out var existingJob))
                {
                    if (request.IncludeQueued && existingJob.Status == FacebookReelUploadJobStatus.Queued)
                    {
                        existingJob.ScheduledFor = BuildScheduledFor(
                            startAt,
                            interval,
                            scheduleIndex,
                            dailyTimes,
                            request.TimezoneOffsetMinutes);
                        existingJob.GraphApiVersion = request.GraphApiVersion;
                        existingJob.ErrorMessage = null;
                        existingJob.UpdatedAt = DateTime.UtcNow;
                        rescheduledJobs.Add(existingJob);
                        scheduleIndex++;
                        continue;
                    }

                    skippedCount++;
                    continue;
                }

                var videoSourceUrl = FirstNonEmpty(post.VideoUrl, post.PermalinkUrl);
                if (string.IsNullOrWhiteSpace(videoSourceUrl)
                    || !Uri.TryCreate(videoSourceUrl, UriKind.Absolute, out var parsedVideoUrl)
                    || (parsedVideoUrl.Scheme != Uri.UriSchemeHttp && parsedVideoUrl.Scheme != Uri.UriSchemeHttps))
                {
                    skippedCount++;
                    continue;
                }

                var scheduledFor = BuildScheduledFor(
                    startAt,
                    interval,
                    scheduleIndex,
                    dailyTimes,
                    request.TimezoneOffsetMinutes);
                scheduleIndex++;

                jobs.Add(new FacebookReelUploadJob
                {
                    UserId = request.UserId,
                    PageId = request.PageId,
                    PageName = page.PageName,
                    FacebookPostUrlId = post.Id,
                    VideoSourceUrl = videoSourceUrl,
                    Caption = post.Caption,
                    S3Key = post.S3Key,
                    S3Bucket = post.S3Bucket,
                    S3Region = post.S3Region,
                    Status = FacebookReelUploadJobStatus.Queued,
                    GraphApiVersion = request.GraphApiVersion,
                    PublishAsStory = request.PublishAsStory,
                    ScheduledFor = scheduledFor,
                    CreatedAt = DateTime.UtcNow,
                    UpdatedAt = DateTime.UtcNow,
                    RetainUntil = DateTime.UtcNow.AddDays(7)
                });
            }

            if (duplicateExistingJobs.Count > 0)
            {
                _context.FacebookReelUploadJobs.RemoveRange(duplicateExistingJobs);
            }

            if (jobs.Count > 0)
            {
                _context.FacebookReelUploadJobs.AddRange(jobs);
            }

            if (jobs.Count > 0 || rescheduledJobs.Count > 0 || duplicateExistingJobs.Count > 0)
            {
                // Store the settings in the same transaction as the accepted queue changes.
                if ((jobs.Count > 0 || rescheduledJobs.Count > 0)
                    && dailyTimes.Count == request.DailyPostCount
                    && request.TimezoneOffsetMinutes is >= -840 and <= 840)
                {
                    var localStart = startAt.AddMinutes(-request.TimezoneOffsetMinutes);
                    var form = new FacebookQueueScheduleForm(request.DailyPostCount,
                        localStart.ToString("yyyy-MM-dd'T'HH:mm", CultureInfo.InvariantCulture),
                        dailyTimes.Select(time => time.ToString(@"hh\:mm", CultureInfo.InvariantCulture)).ToArray(),
                        request.TimezoneOffsetMinutes);
                    await WriteScheduleAsync(page.Id, request.Platform, form, overwrite: true, cancellationToken);
                }
                await _context.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);

                foreach (var job in jobs)
                {
                    await _queue.QueueAsync(
                        new FacebookReelUploadWorkItem(job.Id, new CreateFacebookReelUploadJobRequest
                        {
                            UserId = request.UserId,
                            PageId = request.PageId,
                            FacebookPostUrlId = job.FacebookPostUrlId,
                            GraphApiVersion = request.GraphApiVersion,
                            Platform = request.Platform
                        }),
                        cancellationToken);
                }
            }

            if (jobs.Count == 0 && rescheduledJobs.Count == 0 && duplicateExistingJobs.Count == 0)
                await transaction.CommitAsync(cancellationToken);

            var affectedJobs = jobs.Concat(rescheduledJobs).ToList();

            return Accepted(new FacebookReelUploadBatchResponse
            {
                Success = true,
                MatchedCount = matchedPosts.Count,
                QueuedCount = affectedJobs.Count,
                SkippedCount = skippedCount + missingLocalFileCount + duplicateExistingJobs.Count,
                IntervalHours = interval.TotalHours,
                Jobs = affectedJobs
                    .OrderBy(job => job.ScheduledFor ?? job.CreatedAt)
                    .Select(ToResponse)
                    .ToList(),
                Message = affectedJobs.Count == 0
                    ? $"No new {request.Platform} videos were queued. Matched {matchedPosts.Count}, skipped {skippedCount + missingLocalFileCount}; cleaned {duplicateExistingJobs.Count} duplicate job(s)."
                    : $"{(request.IncludeQueued ? "Queued/rescheduled" : "Queued")} {affectedJobs.Count} {request.Platform} video(s) using {request.DailyPostCount} daily time slot(s). Skipped {skippedCount + missingLocalFileCount}; cleaned {duplicateExistingJobs.Count} duplicate job(s)."
            });
        }

        private static FacebookReelUploadJobResponse ToResponse(FacebookReelUploadJob job)
        {
            return new FacebookReelUploadJobResponse
            {
                Id = job.Id,
                UserId = job.UserId,
                PageId = job.PageId,
                PageName = job.PageName,
                FacebookPostUrlId = job.FacebookPostUrlId,
                VideoSourceUrl = job.VideoSourceUrl,
                Caption = job.Caption,
                Status = job.Status == FacebookReelUploadJobStatus.FacebookManaged
                    ? FacebookReelUploadJobStatus.Queued : job.Status,
                FacebookScheduleStatus = job.FacebookScheduleStatus switch
                {
                    FacebookNativeSchedule.Sending or FacebookNativeSchedule.Verifying => FacebookNativeSchedule.Pending,
                    FacebookNativeSchedule.StorySending => FacebookNativeSchedule.Scheduled,
                    _ => job.FacebookScheduleStatus
                },
                FacebookScheduleMessage = job.FacebookScheduleMessage,
                AutoDeleteLocalCopy = job.AutoDeleteLocalCopy,
                LocalCopyCleanupStatus = job.LocalCopyCleanupStatus == NativeReelCopyCleanup.ScheduleMediaReady
                    ? NativeReelCopyCleanup.Pending : job.LocalCopyCleanupStatus,
                LocalCopyCleanupMessage = job.LocalCopyCleanupMessage,
                S3Bucket = job.S3Bucket,
                S3Region = job.S3Region,
                S3EndpointUrl = job.S3EndpointUrl,
                S3Key = job.S3Key,
                GraphApiVersion = job.GraphApiVersion,
                FacebookVideoId = job.FacebookVideoId,
                FacebookPostId = job.FacebookPostId,
                PublishAsStory = job.PublishAsStory,
                FacebookStoryId = job.FacebookStoryId,
                StoryPublishedAt = job.StoryPublishedAt,
                StoryErrorMessage = job.StoryErrorMessage,
                ErrorMessage = job.ErrorMessage,
                Attempts = job.Attempts,
                ScheduledFor = job.ScheduledFor,
                CreatedAt = job.CreatedAt,
                UpdatedAt = job.UpdatedAt,
                StartedAt = job.StartedAt,
                CompletedAt = job.CompletedAt,
                RetainUntil = job.RetainUntil
            };
        }

        private static string NormalizeGraphApiVersion(string? graphApiVersion)
        {
            graphApiVersion = graphApiVersion?.Trim();
            if (string.IsNullOrWhiteSpace(graphApiVersion))
            {
                return "v24.0";
            }

            return graphApiVersion.StartsWith('v') ? graphApiVersion : $"v{graphApiVersion}";
        }

        private static string? NormalizeSourcePlatform(string? platform)
        {
            platform = platform?.Trim();
            if (string.IsNullOrWhiteSpace(platform))
            {
                return null;
            }

            if (platform.Equals(SocialPostPlatform.Facebook, StringComparison.OrdinalIgnoreCase))
            {
                return SocialPostPlatform.Facebook;
            }

            if (platform.Equals(SocialPostPlatform.TikTok, StringComparison.OrdinalIgnoreCase))
            {
                return SocialPostPlatform.TikTok;
            }

            if (platform.Equals(SocialPostPlatform.RedNote, StringComparison.OrdinalIgnoreCase))
            {
                return SocialPostPlatform.RedNote;
            }

            return null;
        }

        private static DateTime BuildScheduledFor(
            DateTime startAtUtc,
            TimeSpan fallbackInterval,
            int scheduleIndex,
            IReadOnlyList<TimeSpan> dailyTimes,
            int timezoneOffsetMinutes)
        {
            if (dailyTimes.Count == 0)
            {
                return startAtUtc.AddTicks(fallbackInterval.Ticks * scheduleIndex);
            }

            var localStartAt = startAtUtc.AddMinutes(-timezoneOffsetMinutes);
            var scheduledLocal = GetDailySlot(localStartAt, dailyTimes, scheduleIndex);

            return DateTime.SpecifyKind(scheduledLocal.AddMinutes(timezoneOffsetMinutes), DateTimeKind.Utc);
        }

        private static DateTime GetDailySlot(DateTime localStartAt, IReadOnlyList<TimeSpan> dailyTimes, int scheduleIndex)
        {
            var remaining = scheduleIndex;
            var currentDate = localStartAt.Date;

            while (true)
            {
                foreach (var dailyTime in dailyTimes)
                {
                    var candidate = currentDate.Add(dailyTime);
                    if (candidate < localStartAt)
                    {
                        continue;
                    }

                    if (remaining == 0)
                    {
                        return candidate;
                    }

                    remaining--;
                }

                currentDate = currentDate.AddDays(1);
            }
        }

        private static List<TimeSpan> ParseDailyTimes(IEnumerable<string>? values)
        {
            if (values is null)
            {
                return new List<TimeSpan>();
            }

            var parsedTimes = new List<TimeSpan>();
            foreach (var value in values)
            {
                if (string.IsNullOrWhiteSpace(value))
                {
                    continue;
                }

                if (!TimeSpan.TryParse(value.Trim(), out var parsedTime)
                    || parsedTime < TimeSpan.Zero
                    || parsedTime >= TimeSpan.FromDays(1))
                {
                    continue;
                }

                parsedTimes.Add(new TimeSpan(parsedTime.Hours, parsedTime.Minutes, 0));
            }

            return parsedTimes
                .Distinct()
                .OrderBy(time => time)
                .ToList();
        }

        private bool HasExistingLocalDownload(string? key)
        {
            if (string.IsNullOrWhiteSpace(key)) return false;
            try { return System.IO.File.Exists(_storage.GetAbsolutePath(key)); }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        private bool HasExistingLocalDownload(FacebookPostUrl post)
        {
            if (post.S3UploadStatus is not (FacebookPostS3UploadStatus.Downloaded or FacebookPostS3UploadStatus.Uploaded)
                || string.IsNullOrWhiteSpace(post.S3Key))
            {
                return false;
            }

            try
            {
                return System.IO.File.Exists(_storage.GetAbsolutePath(post.S3Key));
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Invalid local storage key for post {PostId}.", post.Id);
                return false;
            }
        }

        private static void MarkLocalDownloadMissing(FacebookPostUrl post)
        {
            post.S3UploadStatus = FacebookPostS3UploadStatus.NotUploaded;
            post.S3Bucket = null;
            post.S3Region = null;
            post.S3Key = null;
            post.S3UploadedAt = null;
            post.S3UploadError = "Local video file is missing. Download it again.";
        }

        private int DeleteLocalFiles(IEnumerable<string?> storageKeys)
        {
            var deletedCount = 0;
            foreach (var storageKey in storageKeys
                .Where(key => !string.IsNullOrWhiteSpace(key))
                .Select(key => key!.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase))
            {
                try
                {
                    var localPath = _storage.GetAbsolutePath(storageKey);
                    if (!System.IO.File.Exists(localPath))
                    {
                        _logger.LogWarning("Local video file was not found for storage key {StorageKey} at {LocalPath}.", storageKey, localPath);
                        continue;
                    }

                    System.IO.File.Delete(localPath);
                    deletedCount++;
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Failed to delete local video file for storage key {StorageKey}.", storageKey);
                }
            }

            return deletedCount;
        }

        private static DateTime NormalizeUtc(DateTime value)
        {
            return value.Kind == DateTimeKind.Unspecified
                ? DateTime.SpecifyKind(value, DateTimeKind.Local).ToUniversalTime()
                : value.ToUniversalTime();
        }

        private static string? FirstNonEmpty(params string?[] values)
        {
            return values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim();
        }
    }
}

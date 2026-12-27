using Microsoft.EntityFrameworkCore;
using Smapi.API.Data;
using Smapi.API.Models;

namespace Smapi.API.Services;

/// <summary>Separates source download state from durable publication history.</summary>
public static class ScrapedPostDownloadEligibility
{
    public const string Published = "Published";
    public const string FacebookManaged = "FacebookManaged";
    public const string LegacyCleanupMessage = "Local video file was deleted 5 minutes after Facebook publishing to save server storage.";

    public static async Task<Dictionary<int, string?>> LoadAsync(
        SmapiDbContext db, IReadOnlyCollection<int> ids, CancellationToken cancellationToken)
    {
        if (ids.Count == 0) return [];
        var sourceIds = ids.ToArray();
        return await Project(db, db.FacebookPostUrls.AsNoTracking().Where(post => sourceIds.Contains(post.Id)))
            .ToDictionaryAsync(row => row.Id, row => row.Block, cancellationToken);
    }

    public static IQueryable<DownloadEligibility> Project(SmapiDbContext db, IQueryable<FacebookPostUrl> posts)
    {
        return posts.Select(post => new DownloadEligibility(post.Id,
            db.FacebookReelUploadJobs.Any(job =>
                job.UserId == post.UserId && job.PageId == post.PageId &&
                (job.FacebookPostUrlId == post.Id ||
                 (job.FacebookPostUrlId == null && job.VideoSourceUrl == post.PermalinkUrl) ||
                 (post.Platform == SocialPostPlatform.TikTok && post.PostId != null && post.PostId != "" &&
                  db.FacebookPostUrls.Any(sibling =>
                      sibling.Id == job.FacebookPostUrlId && sibling.UserId == post.UserId &&
                      sibling.PageId == post.PageId && sibling.Platform == SocialPostPlatform.TikTok &&
                      sibling.PostId == post.PostId))) &&
                (job.Status == FacebookReelUploadJobStatus.Published ||
                 job.LocalCopyCleanupStatus == NativeReelCopyCleanup.Deleted))
                // Keep recognition for historical rows whose job could have been
                // deleted before this guard existed.
                || post.S3UploadError == LegacyCleanupMessage
            ? Published
            : db.FacebookReelUploadJobs.Any(job =>
                job.UserId == post.UserId && job.PageId == post.PageId &&
                (job.FacebookPostUrlId == post.Id ||
                 (job.FacebookPostUrlId == null && job.VideoSourceUrl == post.PermalinkUrl) ||
                 (post.Platform == SocialPostPlatform.TikTok && post.PostId != null && post.PostId != "" &&
                  db.FacebookPostUrls.Any(sibling =>
                      sibling.Id == job.FacebookPostUrlId && sibling.UserId == post.UserId &&
                      sibling.PageId == post.PageId && sibling.Platform == SocialPostPlatform.TikTok &&
                      sibling.PostId == post.PostId))) &&
                (job.Status == FacebookReelUploadJobStatus.FacebookManaged ||
                 (job.FacebookScheduleStatus != null && job.FacebookScheduleStatus != "") ||
                 (job.FacebookVideoId != null && job.FacebookVideoId != "") ||
                 (job.FacebookPostId != null && job.FacebookPostId != "")))
            ? FacebookManaged : null));
    }

    public sealed record DownloadEligibility(int Id, string? Block);
}

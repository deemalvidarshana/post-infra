using Microsoft.EntityFrameworkCore;
using Smapi.API.Data;
using Smapi.API.Models;

namespace Smapi.API.Services;

public record FacebookPageUpcomingJobCount(string UserId, string PageId, int Count);

public static class FacebookPageUpcomingJobs
{
    public static IQueryable<FacebookPageUpcomingJobCount> Counts(SmapiDbContext db, string? ownerId, DateTime now) =>
        db.FacebookReelUploadJobs
            .AsNoTracking()
            .Where(job => job.ScheduledFor > now
                && (ownerId == null || job.UserId == ownerId)
                && db.FacebookPages.Any(page => page.UserId == job.UserId && page.PageId == job.PageId)
                && ((job.Status == FacebookReelUploadJobStatus.Queued && job.FacebookScheduleStatus == null)
                    || (job.Status == FacebookReelUploadJobStatus.FacebookManaged
                        && job.FacebookScheduleStatus == FacebookNativeSchedule.Scheduled)))
            .Select(job => new
            {
                job.UserId,
                job.PageId,
                job.FacebookPostUrlId,
                SourceUrl = job.FacebookPostUrlId == null ? job.VideoSourceUrl.Trim() : ""
            })
            .Distinct()
            .GroupBy(job => new { job.UserId, job.PageId })
            .Select(group => new FacebookPageUpcomingJobCount(group.Key.UserId, group.Key.PageId, group.Count()));
}

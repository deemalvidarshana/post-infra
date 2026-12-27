using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Smapi.API.Controllers;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Services;

internal static class FacebookPageUpcomingHarness
{
    public static async Task RunAsync()
    {
        var now = DateTime.UtcNow;
        using var db = new SmapiDbContext(new DbContextOptionsBuilder<SmapiDbContext>()
            .UseInMemoryDatabase("upcoming-" + Guid.NewGuid()).Options);
        using var postgresModel = new SmapiDbContext(new DbContextOptionsBuilder<SmapiDbContext>()
            .UseNpgsql("Host=127.0.0.1;Database=not_used").Options);
        var sql = FacebookPageUpcomingJobs.Counts(postgresModel, "owner", now).ToQueryString();
        Need(sql.Contains("DISTINCT") && sql.Contains("GROUP BY") && sql.Contains("EXISTS"),
            "PostgreSQL translates the scoped distinct aggregate");

        var queued = FacebookReelUploadJobStatus.Queued;
        var native = FacebookReelUploadJobStatus.FacebookManaged;
        var future = now.AddDays(5);
        db.FacebookPages.AddRange(
            Page("owner", "page"), Page("owner", "other"), Page("other-owner", "page"));
        var source = new FacebookPostUrl { UserId = "owner", PageId = "page", PermalinkUrl = "https://example.org/reel/one" };
        db.FacebookPostUrls.Add(source);
        await db.SaveChangesAsync();
        db.FacebookReelUploadJobs.AddRange(
            Job("owner", "page", queued, null, future, "one", source.Id),
            Job("owner", "page", native, FacebookNativeSchedule.Scheduled, future, "one-remote", source.Id),
            Job("owner", "page", native, FacebookNativeSchedule.Scheduled, future, "two"),
            Job("owner", "page", queued, null, future.AddDays(40), "three"),
            Job("owner", "page", queued, null, future, " three "),
            Job("owner", "page", queued, null, null, "no-date"),
            Job("owner", "page", queued, null, now.AddHours(-1), "overdue"),
            Job("owner", "page", native, FacebookNativeSchedule.Scheduled, now.AddHours(-1), "overdue-native"),
            Job("owner", "page", native, FacebookNativeSchedule.Pending, future, "pending"),
            Job("owner", "page", native, FacebookNativeSchedule.Verifying, future, "verifying"),
            Job("owner", "page", native, FacebookNativeSchedule.Review, future, "review"),
            Job("owner", "page", FacebookReelUploadJobStatus.Paused, null, future, "paused"),
            Job("owner", "page", FacebookReelUploadJobStatus.Failed, null, future, "failed"),
            Job("owner", "page", FacebookReelUploadJobStatus.Published, FacebookNativeSchedule.Scheduled, future, "published"),
            Job("owner", "disconnected", queued, null, future, "orphan"),
            Job("other-owner", "page", queued, null, future, "other-tenant"));
        await db.SaveChangesAsync();

        var scoped = await FacebookPageUpcomingJobs.Counts(db, "owner", now).SingleAsync();
        Need(scoped.UserId == "owner" && scoped.PageId == "page" && scoped.Count == 3,
            "Counts only unique future local queued and confirmed native sources for owned connected pages");
        Need((await FacebookPageUpcomingJobs.Counts(db, null, now).ToListAsync()).Count == 2,
            "Identical page IDs under different owner IDs do not merge");
        var controller = new PagesController(db, null!, null!, null!, null!, null!, NullLogger<PagesController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
        var stats = (IEnumerable<FacebookPageStorageStatsResponse>)((OkObjectResult)
            (await controller.GetFacebookPageStorageStats("owner", default)).Result!).Value!;
        Need(stats.Single().FutureScheduledCount == 3 && stats.Single().StorageBytes == 0,
            "Stats preserve upcoming jobs after local media is absent");
        Need(controller.Response.Headers["X-Facebook-Page-Upcoming-Counts"] == "1",
            "Backend signals support even when zero rows would be returned");
        Console.WriteLine("Upcoming aggregate: PostgreSQL translation, tenant/page isolation, deduplication, statuses and missing local copy passed.");
    }

    private static FacebookPage Page(string owner, string page) =>
        new() { UserId = owner, PageId = page, PageName = page, AccessToken = "fixture" };

    private static FacebookReelUploadJob Job(
        string owner, string page, string status, string? native, DateTime? due, string source, int? postId = null) =>
        new() { UserId = owner, PageId = page, Status = status, FacebookScheduleStatus = native,
            ScheduledFor = due, VideoSourceUrl = source, FacebookPostUrlId = postId };

    private static void Need(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}

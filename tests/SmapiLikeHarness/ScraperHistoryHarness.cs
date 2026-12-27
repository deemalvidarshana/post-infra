using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Smapi.API.Controllers;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Models.DTOs;
using Smapi.API.Services;

internal static class ScraperHistoryHarness
{
    private const string Owner = "owner";
    private const string Page = "page";
    private const string Video = "7300000000000000001";

    public static async Task RunAsync()
    {
        using var db = new SmapiDbContext(new DbContextOptionsBuilder<SmapiDbContext>()
            .UseInMemoryDatabase("scraper-history-" + Guid.NewGuid()).Options);
        using var postgresModel = new SmapiDbContext(new DbContextOptionsBuilder<SmapiDbContext>()
            .UseNpgsql("Host=127.0.0.1;Database=not_used").Options);
        var sql = ScrapedPostDownloadEligibility.Project(postgresModel, postgresModel.FacebookPostUrls).ToQueryString();
        Need(sql.Contains("FacebookReelUploadJobs") && sql.Contains("EXISTS"), "PostgreSQL projection translates");
        var scrapeClient = new FixtureScraper();
        var queue = new FixtureQueue();
        var pages = new PagesController(db, null!, scrapeClient, null!, queue, null!, NullLogger<PagesController>.Instance);
        var request = new TikTokScrapeRequest { UserId = Owner, PageId = Page, Profiles = ["https://www.tiktok.com/@fixture"] };
        var result = (FacebookScrapeResponse)((OkObjectResult)(await pages.ScrapeTikTokPosts(request, default)).Result!).Value!;
        Need(result.SavedCount == 1 && result.Posts.Count == 1, "One initial row for multiple link variants");
        var id = result.Posts[0].Id;
        db.FacebookReelUploadJobs.Add(new FacebookReelUploadJob
            { UserId = Owner, PageId = Page, FacebookPostUrlId = id, Status = FacebookReelUploadJobStatus.Published });
        var duplicate = new FacebookPostUrl { UserId = Owner, PageId = Page, Platform = SocialPostPlatform.TikTok,
            PostId = Video, PermalinkUrl = $"https://www.tiktok.com/@duplicate/video/{Video}?a=1" };
        var pending = new FacebookPostUrl { UserId = Owner, PageId = Page, Platform = SocialPostPlatform.TikTok,
            PostId = "7300000000000000002", PermalinkUrl = "https://www.tiktok.com/@fixture/video/7300000000000000002" };
        var failed = new FacebookPostUrl { UserId = Owner, PageId = Page, Platform = SocialPostPlatform.TikTok,
            PostId = "7300000000000000003", PermalinkUrl = "https://www.tiktok.com/@fixture/video/7300000000000000003",
            S3UploadStatus = FacebookPostS3UploadStatus.Failed };
        var legacy = new FacebookPostUrl { UserId = Owner, PageId = Page, Platform = SocialPostPlatform.TikTok,
            PermalinkUrl = "https://www.tiktok.com/@fixture/video/7300000000000000004",
            S3UploadError = ScrapedPostDownloadEligibility.LegacyCleanupMessage };
        db.FacebookPostUrls.AddRange(duplicate, pending, failed, legacy);
        await db.SaveChangesAsync();
        db.FacebookReelUploadJobs.AddRange(
            new FacebookReelUploadJob { UserId = Owner, PageId = Page, FacebookPostUrlId = pending.Id,
                Status = FacebookReelUploadJobStatus.FacebookManaged, FacebookScheduleStatus = FacebookNativeSchedule.Pending },
            new FacebookReelUploadJob { UserId = Owner, PageId = Page, FacebookPostUrlId = failed.Id,
                Status = FacebookReelUploadJobStatus.Failed },
            new FacebookReelUploadJob { UserId = Owner, PageId = "another-page", FacebookPostUrlId = failed.Id,
                Status = FacebookReelUploadJobStatus.Published });
        await db.SaveChangesAsync();

        result = (FacebookScrapeResponse)((OkObjectResult)(await pages.ScrapeTikTokPosts(request, default)).Result!).Value!;
        Need(result.SavedCount == 0 && result.UpdatedCount == 1, "Fresh URL variants do not insert a second row");
        Need(result.Posts.Single().Id == id && result.Posts.Single().DownloadBlock == ScrapedPostDownloadEligibility.Published,
            "Repeated scrape reuses the published source even when another variant exists");

        var controller = new FacebookS3UploadsController(db, queue, new FacebookPostS3DownloadCancellation(), null!);
        await controller.QueueFacebookReelUploads(new FacebookS3UploadRequest
            { UserId = Owner, PageId = Page, PostIds = [id, duplicate.Id, pending.Id, failed.Id, legacy.Id] }, default);
        Need(queue.Jobs.Select(job => job.PostId).SequenceEqual([failed.Id]),
            "Bulk admits the real failure only; does not admit published, duplicate, pending, legacy cleanup or another Page's jobs");
        await controller.QueueFacebookReelUploads(new FacebookS3UploadRequest
            { UserId = Owner, PageId = Page, PostIds = [id] }, default);
        Need(queue.Jobs.Count == 1, "Explicit single-row retry does not bypass the guard");
        Need(await db.FacebookPostUrls.CountAsync() == 5, "Existing rows remain as history");
        Console.WriteLine("Repeated TikTok scrape, historical duplicates, queued remote jobs, isolated Page and download retry checks passed.");
    }

    private static void Need(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
    }

    private sealed class FixtureScraper : IApifyTikTokPostsClient
    {
        private int _runs;
        public Task<IReadOnlyList<ApifyTikTokPostItem>> ScrapePostsAsync(TikTokScrapeRequest request, CancellationToken cancellationToken)
        {
            var account = ++_runs == 1 ? "fixture" : "renamed";
            return Task.FromResult<IReadOnlyList<ApifyTikTokPostItem>>([
                new() { WebVideoUrl = $"https://www.tiktok.com/@{account}/video/{Video}?is_from_webapp=1" },
                new() { WebVideoUrl = $"https://m.tiktok.com/@{account}/video/{Video}/?tracking=different" },
            ]);
        }
    }

    private sealed class FixtureQueue : IFacebookPostS3UploadQueue
    {
        public List<FacebookPostS3UploadWorkItem> Jobs { get; } = [];
        public ValueTask QueueAsync(FacebookPostS3UploadWorkItem workItem, CancellationToken cancellationToken)
        { Jobs.Add(workItem); return ValueTask.CompletedTask; }
        public ValueTask<FacebookPostS3UploadWorkItem> DequeueAsync(CancellationToken cancellationToken) => throw new NotSupportedException();
    }
}

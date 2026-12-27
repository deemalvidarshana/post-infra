using System.Runtime.InteropServices;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Services;

internal static class NativeLocalCopyHarness
{
    public static async Task RunAsync(string connection)
    {
        if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture != Architecture.X64) return;
        var root = Directory.CreateTempSubdirectory("native-copy-fixture-");
        try
        {
            var storage = new FixtureStorage(root.FullName);
            File.WriteAllText(storage.GetAbsolutePath("expected.mp4"), "original");
            var snapshot = NativeReelLocalCopy.Capture(root.FullName, "expected.mp4");
            Require(snapshot is not null, "safe regular-file capture");
            File.WriteAllText(storage.GetAbsolutePath("expected.mp4"), "replacement");
            Require(NativeReelLocalCopy.TryDeleteOriginal(root.FullName, "expected.mp4", snapshot)
                == NativeCopyDeleteResult.Retained, "changed file retained");
            File.CreateSymbolicLink(storage.GetAbsolutePath("alias.mp4"), "expected.mp4");
            Require(NativeReelLocalCopy.Capture(root.FullName, "alias.mp4") is null, "file symlink rejected");
            Require(NativeReelLocalCopy.Capture(root.FullName, "../outside.mp4") is null, "path traversal rejected");
            Directory.CreateDirectory(Path.Combine(root.FullName, "inside"));
            Directory.CreateSymbolicLink(Path.Combine(root.FullName, "alias-dir"), "inside");
            File.WriteAllText(storage.GetAbsolutePath("inside/file.mp4"), "media");
            Require(NativeReelLocalCopy.Capture(root.FullName, "alias-dir/file.mp4") is null, "parent symlink rejected");
            var inside = NativeReelLocalCopy.Capture(root.FullName, "inside/file.mp4");
            Require(inside is not null && NativeReelLocalCopy.TryDeleteOriginal(root.FullName, "inside/file.mp4", inside)
                == NativeCopyDeleteResult.Deleted, "unchanged regular local file removed");

            await using var sp = new ServiceCollection().AddDbContext<SmapiDbContext>(o => o.UseNpgsql(connection))
                .AddSingleton<ILocalVideoStorageService>(storage).BuildServiceProvider();
            await using var scope = sp.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<SmapiDbContext>();
            var worker = new NativeReelLocalCopyCleanupWorker(sp.GetRequiredService<IServiceScopeFactory>(),
                NullLogger<NativeReelLocalCopyCleanupWorker>.Instance);
            const string owner = "native-cleanup-harness";
            const string page = "native-cleanup-page";
            var confirmed = New("shared.mp4");
            var other = new FacebookReelUploadJob
            {
                UserId = owner, PageId = page, VideoSourceUrl = "https://example.invalid/other", S3Key = "shared.mp4",
                Status = FacebookReelUploadJobStatus.Paused, ScheduledFor = DateTime.UtcNow.AddDays(5)
            };
            var waitingReel = New("reel-pending.mp4");
            waitingReel.Status = FacebookReelUploadJobStatus.FacebookManaged;
            var scheduledReady = New("reel-ready.mp4");
            scheduledReady.Status = FacebookReelUploadJobStatus.FacebookManaged;
            scheduledReady.LocalCopyCleanupStatus = NativeReelCopyCleanup.ScheduleMediaReady;
            var waitingStory = New("story-pending.mp4");
            waitingStory.PublishAsStory = true;
            var publishedStory = New("story-confirmed.mp4");
            publishedStory.PublishAsStory = true;
            publishedStory.Status = FacebookReelUploadJobStatus.Published;
            publishedStory.StoryPublishedAt = DateTime.UtcNow;
            var uncertain = New("uncertain.mp4");
            uncertain.FacebookScheduleStatus = FacebookNativeSchedule.Verifying;
            var optedOut = New("opted-out.mp4");
            optedOut.AutoDeleteLocalCopy = false;
            var source = new FacebookPostUrl
            {
                UserId = owner, PageId = page, Platform = SocialPostPlatform.TikTok,
                PermalinkUrl = "https://example.invalid/native-copy-source", S3Key = "shared.mp4",
                S3UploadStatus = FacebookPostS3UploadStatus.Downloaded
            };
            confirmed.FacebookPostUrl = source;
            db.AddRange(confirmed, other, waitingStory, publishedStory, uncertain, optedOut, waitingReel, scheduledReady);
            await db.SaveChangesAsync();
            for (var i = 0; i < 6; i++)
                Require(await worker.ProcessNextAsync(default), "isolated cleanup operation selected");

            await db.Entry(confirmed).ReloadAsync();
            await db.Entry(waitingStory).ReloadAsync();
            await db.Entry(waitingReel).ReloadAsync();
            await db.Entry(publishedStory).ReloadAsync();
            await db.Entry(uncertain).ReloadAsync();
            Require(confirmed.LocalCopyCleanupStatus == NativeReelCopyCleanup.Deferred
                && File.Exists(storage.GetAbsolutePath("shared.mp4")), "shared file deferred without deletion");
            Require(waitingReel.LocalCopyCleanupStatus == NativeReelCopyCleanup.Retained
                && waitingReel.LocalCopyCleanupCheckAt is null
                && File.Exists(storage.GetAbsolutePath("reel-pending.mp4")), "schedule alone without verified processing does not delete");
            await db.Entry(scheduledReady).ReloadAsync();
            Require(scheduledReady.LocalCopyCleanupStatus == NativeReelCopyCleanup.Deleted
                && scheduledReady.Status == FacebookReelUploadJobStatus.FacebookManaged
                && scheduledReady.ScheduledFor.HasValue && scheduledReady.FacebookVideoId == "source-video"
                && !File.Exists(storage.GetAbsolutePath("reel-ready.mp4")),
                "confirmed schedule and processing remove only the local copy before publication");
            Require(waitingStory.LocalCopyCleanupStatus == NativeReelCopyCleanup.Retained
                && File.Exists(storage.GetAbsolutePath("story-pending.mp4")), "no deletion before Story confirms");
            Require(publishedStory.LocalCopyCleanupStatus == NativeReelCopyCleanup.Deleted
                && !File.Exists(storage.GetAbsolutePath("story-confirmed.mp4")), "confirmed Story allows opt-in cleanup");
            Require(uncertain.LocalCopyCleanupStatus == NativeReelCopyCleanup.Retained
                && File.Exists(storage.GetAbsolutePath("uncertain.mp4")), "unconfirmed schedule retains copy");
            Require(File.Exists(storage.GetAbsolutePath("opted-out.mp4")), "opt-out retains copy");

            await db.Entry(other).ReloadAsync();
            other.Status = FacebookReelUploadJobStatus.Published;
            confirmed.LocalCopyCleanupCheckAt = DateTime.UtcNow.AddSeconds(-1);
            await db.SaveChangesAsync();
            Require(await worker.ProcessNextAsync(default), "deferred copy rechecked");
            await db.Entry(confirmed).ReloadAsync();
            await db.Entry(source).ReloadAsync();
            Require(confirmed.LocalCopyCleanupStatus == NativeReelCopyCleanup.Deleted
                && !File.Exists(storage.GetAbsolutePath("shared.mp4")), "copy cleaned once no pending job needs it");
            Require(confirmed.FacebookVideoId == "source-video" && confirmed.Caption == "Fixture caption"
                && confirmed.FacebookPostUrlId.HasValue && confirmed.ScheduledFor.HasValue,
                "caption, timestamp, Facebook video ID, and history retained");
            Require(confirmed.S3Key is null && confirmed.LocalCopyCleanupFingerprint is null
                && source.S3Key is null && source.S3UploadStatus == FacebookPostS3UploadStatus.NotUploaded,
                "job and source records remain without stale local media references");
            waitingReel.Status = FacebookReelUploadJobStatus.Published;
            waitingReel.LocalCopyCleanupStatus = NativeReelCopyCleanup.Pending;
            waitingReel.LocalCopyCleanupCheckAt = DateTime.UtcNow.AddSeconds(-1);
            await db.SaveChangesAsync();
            Require(await worker.ProcessNextAsync(default), "published Reel cleanup selected");
            await db.Entry(waitingReel).ReloadAsync();
            Require(waitingReel.LocalCopyCleanupStatus == NativeReelCopyCleanup.Deleted
                && !File.Exists(storage.GetAbsolutePath("reel-pending.mp4")),
                "confirmed publication permits opted-in VPS cleanup");

            Console.WriteLine("Native cleanup fixture: changed, unsafe, opted-out, shared, Story-pending, ambiguous and confirmed cases passed.");

            FacebookReelUploadJob New(string key)
            {
                File.WriteAllText(storage.GetAbsolutePath(key), "fixture");
                return new FacebookReelUploadJob
                {
                    UserId = owner, PageId = page, VideoSourceUrl = "https://example.invalid/" + key,
                    S3Key = key, Caption = "Fixture caption", FacebookVideoId = "source-video",
                    Status = FacebookReelUploadJobStatus.Published,
                    FacebookScheduleStatus = FacebookNativeSchedule.Scheduled, ScheduledFor = DateTime.UtcNow.AddDays(5),
                    AutoDeleteLocalCopy = true, LocalCopyCleanupStatus = NativeReelCopyCleanup.Pending,
                    LocalCopyCleanupCheckAt = DateTime.UtcNow.AddMinutes(-1),
                    LocalCopyCleanupFingerprint = NativeReelLocalCopy.Capture(root.FullName, key)
                };
            }
        }
        finally { root.Delete(recursive: true); }
    }

    private static void Require(bool condition, string reason)
    {
        if (!condition) throw new InvalidOperationException("Native local copy fixture: " + reason);
    }
    private sealed class FixtureStorage(string root) : ILocalVideoStorageService
    {
        public string RootDirectory => root;
        public string? PublicBaseUrl => null;
        public string GetAbsolutePath(string key) => Path.Combine(root, key);
        public string BuildStorageKey(string pageName, string pageId, string category, int itemId) => throw new NotSupportedException();
        public Task<LocalVideoStorageResult> StoreAsync(string a, string b, CancellationToken c) => throw new NotSupportedException();
        public Task<string> CreateReadUrlAsync(string key, CancellationToken token) => throw new NotSupportedException();
    }
}

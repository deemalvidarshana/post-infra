using Microsoft.EntityFrameworkCore;
using Smapi.API.Data;
using Smapi.API.Models;

namespace Smapi.API.Services;

public sealed class NativeReelLocalCopyCleanupWorker(
    IServiceScopeFactory scopeFactory, ILogger<NativeReelLocalCopyCleanupWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                if (await ProcessNextAsync(stoppingToken)) continue;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex)
            {
                logger.LogWarning("Facebook local-copy cleanup will recheck ({ErrorType}).", ex.GetType().Name);
            }
            await Task.Delay(TimeSpan.FromSeconds(15), stoppingToken);
        }
    }

    public async Task<bool> ProcessNextAsync(CancellationToken cancellationToken)
    {
        using var scope = scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SmapiDbContext>();
        var storage = scope.ServiceProvider.GetRequiredService<ILocalVideoStorageService>();
        var now = DateTime.UtcNow;
        var id = await db.FacebookReelUploadJobs.AsNoTracking()
            .Where(job => job.AutoDeleteLocalCopy && job.LocalCopyCleanupCheckAt <= now)
            .OrderBy(job => job.LocalCopyCleanupCheckAt).ThenBy(job => job.Id)
            .Select(job => (int?)job.Id)
            .FirstOrDefaultAsync(cancellationToken);
        if (!id.HasValue) return false;

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT pg_advisory_xact_lock({FacebookNativeSchedule.StorageLock})", cancellationToken);
        var job = (await db.FacebookReelUploadJobs.FromSqlInterpolated($"""
            SELECT * FROM "FacebookReelUploadJobs" WHERE "Id" = {id.Value} FOR UPDATE
            """).ToListAsync(cancellationToken)).SingleOrDefault();
        if (job is not { AutoDeleteLocalCopy: true, LocalCopyCleanupCheckAt: { } checkAt } || checkAt > now)
            return true;

        // Previously scheduled cleanup entries must not unlink an unpublished Reel.
        if (job.Status == FacebookReelUploadJobStatus.FacebookManaged
            && job.FacebookScheduleStatus == FacebookNativeSchedule.Scheduled
            && job.LocalCopyCleanupStatus is NativeReelCopyCleanup.Pending or NativeReelCopyCleanup.Deferred)
        {
            job.LocalCopyCleanupStatus = NativeReelCopyCleanup.Deferred;
            job.LocalCopyCleanupMessage = "Waiting for Facebook publication.";
            job.LocalCopyCleanupCheckAt = null;
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return true;
        }

        if (job.FacebookScheduleStatus != FacebookNativeSchedule.Scheduled
            || job.Status != FacebookReelUploadJobStatus.Published
            || job.FacebookVideoId is null
            || job.LocalCopyCleanupStatus is not (NativeReelCopyCleanup.Pending or NativeReelCopyCleanup.Deferred)
            || (job.PublishAsStory && (job.StoryPublishedAt is null || job.StoryErrorMessage is not null)))
        {
            NativeReelCopyCleanup.Retain(job, "Local copy retained because the Facebook schedule or Story is not confirmed.");
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return true;
        }

        if (string.IsNullOrWhiteSpace(job.S3Key) || string.IsNullOrWhiteSpace(job.LocalCopyCleanupFingerprint))
        {
            NativeReelCopyCleanup.Retain(job, "Local copy retained because its original file could not be verified.");
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return true;
        }

        var key = NativeReelLocalCopy.ComparableKey(job.S3Key);
        var linked = job.FacebookPostUrlId;
        // Match aliases conservatively. The filesystem delete itself only accepts the original
        // canonical relative key and never traverses a symbolic link.
        var otherJobs = await db.FacebookReelUploadJobs.FromSqlInterpolated($"""
            SELECT * FROM "FacebookReelUploadJobs"
            WHERE "Id" <> {id.Value}
                AND ("FacebookPostUrlId" = {linked}
                    OR lower(btrim(replace("S3Key", chr(92), '/'), ' /')) = lower({key}))
                AND ("Status" <> 'Published'
                    OR ("PublishAsStory" = TRUE AND "FacebookScheduleStatus" IS NOT NULL AND "StoryPublishedAt" IS NULL))
            """).AsNoTracking().AnyAsync(cancellationToken);

        var sources = await db.FacebookPostUrls.FromSqlInterpolated($"""
            SELECT * FROM "FacebookPostUrls"
            WHERE "Id" = {linked}
                OR lower(btrim(replace("S3Key", chr(92), '/'), ' /')) = lower({key})
            FOR UPDATE
            """).ToListAsync(cancellationToken);
        if (otherJobs || sources.Any(source => source.S3UploadStatus is
            FacebookPostS3UploadStatus.Queued or FacebookPostS3UploadStatus.Downloading))
        {
            job.LocalCopyCleanupStatus = NativeReelCopyCleanup.Deferred;
            job.LocalCopyCleanupMessage = "Another queue or download job still needs this local file.";
            job.LocalCopyCleanupCheckAt = now.AddMinutes(2);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return true;
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (NativeReelLocalCopy.TryDeleteOriginal(storage.RootDirectory, job.S3Key, job.LocalCopyCleanupFingerprint)
            == NativeCopyDeleteResult.Deleted)
        {
            job.LocalCopyCleanupStatus = NativeReelCopyCleanup.Deleted;
            job.LocalCopyCleanupMessage = "VPS copy deleted. Reel history and Facebook IDs are kept.";
            job.LocalCopyCleanupCheckAt = null;
            job.S3Key = null;
            job.LocalCopyCleanupFingerprint = null;
            foreach (var source in sources.Where(source => source.S3Key is not null
                && StringComparer.Ordinal.Equals(NativeReelLocalCopy.ComparableKey(source.S3Key), key)))
            {
                source.S3UploadStatus = FacebookPostS3UploadStatus.NotUploaded;
                source.S3Key = null;
                source.S3Bucket = null;
                source.S3Region = null;
                source.S3UploadedAt = null;
                source.S3UploadError = null;
            }
        }
        else
        {
            NativeReelCopyCleanup.Retain(job, "No file was deleted: the original local copy was missing, changed or unsafe.");
        }

        // An unlink cannot be rolled back. Finish recording its result even if the service receives a stop signal.
        await db.SaveChangesAsync(CancellationToken.None);
        await transaction.CommitAsync(CancellationToken.None);
        return true;
    }
}

using Microsoft.EntityFrameworkCore;
using Smapi.API.Data;

internal static class TenantScopeHarness
{
    public static void Run()
    {
        const string accountA = "9d30228e-33b3-43cd-8ebc-03ce417189e1";
        const string accountB = "eced9914-0459-469d-a0cf-fef566caa2dc";
        const string legacy = "legacy-fixture-page";
        var options = new DbContextOptionsBuilder<SmapiDbContext>()
            .UseNpgsql("Host=127.0.0.1;Database=tenant_scope_no_connection").Options;
        using var worker = new SmapiDbContext(options);
        using var a = new SmapiDbContext(options);
        using var b = new SmapiDbContext(options);
        a.RestrictToAccount(accountA, [legacy]);
        b.RestrictToAccount(accountB);

        // Query translation exercises the shared EF model and verifies request-local
        // parameters, including when the model was first used by a worker.
        _ = worker.FacebookPages.ToQueryString();
        VerifyScope(a, accountA, accountB, legacy, expectLegacy: true);
        VerifyScope(b, accountB, accountA, legacy, expectLegacy: false);
        VerifyScope(a, accountA, accountB, legacy, expectLegacy: true);

        AssertThrows<InvalidOperationException>(() => a.RestrictToAccount(accountB));
        using var other = new SmapiDbContext(options);
        AssertThrows<ArgumentException>(() => other.RestrictToAccount(accountA, [$"acct:{accountB}"]));
        AssertThrows<ArgumentException>(() => other.RestrictToAccount(accountA, ["__global__"]));
        AssertThrows<ArgumentException>(() => other.RestrictToAccount("client-request-id"));
        Console.WriteLine("Tenant scope translation checks passed.");
    }

    private static void VerifyScope(SmapiDbContext db, string owner, string other, string legacy, bool expectLegacy)
    {
        IQueryable[] queries = [
            db.FacebookPages.Where(row => row.Id == 1),
            db.FacebookMetaApps, db.FacebookPostUrls, db.FacebookReelUploadJobs,
            db.FacebookQueueSchedules, db.FacebookAutoReplySettings, db.FacebookCommentEvents,
            db.S3StorageSettings, db.ApifySettings, db.GeminiSettings, db.RedNoteCaptionPrompts
        ];
        foreach (var query in queries)
        {
            var sql = query.ToQueryString();
            if (!sql.Contains($"acct:{owner}", StringComparison.Ordinal) ||
                sql.Contains($"acct:{other}", StringComparison.Ordinal) ||
                sql.Contains(legacy, StringComparison.Ordinal) != expectLegacy)
                throw new InvalidOperationException("Incorrect account parameters in a tenant-owned query.");
        }
    }

    private static void AssertThrows<T>(Action action) where T : Exception
    {
        try { action(); }
        catch (T) { return; }
        throw new InvalidOperationException($"Expected {typeof(T).Name}.");
    }
}

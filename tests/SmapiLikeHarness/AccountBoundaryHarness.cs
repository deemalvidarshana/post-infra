using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Services;

internal static class AccountBoundaryHarness
{
    private const string A = "9d30228e-33b3-43cd-8ebc-03ce417189e1";
    private const string B = "eced9914-0459-469d-a0cf-fef566caa2dc";
    private const string Legacy = "existing-page-owner";

    public static async Task RunAsync()
    {
        var options = new DbContextOptionsBuilder<SmapiDbContext>()
            .UseInMemoryDatabase($"tenant-test-{Guid.NewGuid():N}").Options;
        await using (var seed = new SmapiDbContext(options))
        {
            seed.FacebookPages.AddRange(
                new FacebookPage { Id = 100, UserId = Legacy, PageId = "legacy", PageName = "Private A", AccessToken = "fixture" },
                new FacebookPage { Id = 200, UserId = $"acct:{B}", PageId = "new", PageName = "Private B", AccessToken = "fixture" });
            seed.FacebookReelUploadJobs.AddRange(
                new FacebookReelUploadJob { Id = 100, UserId = Legacy, PageId = "legacy" },
                new FacebookReelUploadJob { Id = 200, UserId = $"acct:{B}", PageId = "new" });
            seed.ApifySettings.AddRange(
                new ApifySetting { UserId = "__global__", ApiToken = "a-fixture" },
                new ApifySetting { UserId = $"acct:{B}/__global__", ApiToken = "b-fixture" });
            await seed.SaveChangesAsync();
        }

        var called = 0;
        var rollout = new TenantRollout(new Uri("http://identity.test/api/auth/session"), Guid.Parse(A), [Legacy]);
        var factory = new FixtureFactory();
        foreach (var (token, expectedStatus, expectedId) in new (string?, int, int)[]
        {
            (null, 401, 0), ("no-account", 401, 0), ("service-error", 503, 0),
            ("good-a", 200, 100), ("good-b", 200, 200)
        })
        {
            await using var db = new SmapiDbContext(options);
            var http = new DefaultHttpContext();
            if (token is not null) http.Request.Headers.Authorization = $"Bearer {token}";
            var gate = new TenantRequestMiddleware(async request =>
            {
                called++;
                var account = TenantRequest.Get(request)!;
                var selected = await db.FacebookPages.SingleAsync();
                Need(selected.Id == expectedId, "Page ownership");
                Need(!await db.FacebookPages.AnyAsync(x => x.Id != expectedId), "Direct Page row lookup");
                Need((await db.FacebookReelUploadJobs.SingleAsync()).Id == expectedId, "Queue ownership");
                Need((await db.ApifySettings.SingleAsync()).ApiToken ==
                    (expectedId == 100 ? "a-fixture" : "b-fixture"), "Provider ownership");
                Need(account.ResolveOwner(expectedId == 100 ? $"acct:{B}" : Legacy) == account.Owner,
                    "Caller-provided owner is not trusted");
                Need(TenantStorage.Allows(account, "legacy/video.mp4") == (expectedId == 100), "Legacy media boundary");
                Need(TenantStorage.Allows(account, $"_accounts/{B}/video.mp4") == (expectedId == 200), "Account media boundary");
                selected.UserId = expectedId == 100 ? $"acct:{B}" : Legacy;
                try { await db.SaveChangesAsync(); }
                catch (InvalidOperationException error) when (error.Message.StartsWith("Account ownership", StringComparison.Ordinal))
                {
                    return;
                }
                throw new InvalidOperationException("Unexpectedly saved a change to the record's owner.");
            }, rollout);
            await gate.InvokeAsync(http, factory, db);
            Need(http.Response.StatusCode == expectedStatus, "Verified session status");
        }
        Need(called == 2, "Only the two verified accounts reached the application");
        Need(TenantStorage.KeyFor($"acct:{B}", "x/video.mp4") == $"_accounts/{B}/x/video.mp4", "Partitioned worker storage key");
        Need(TenantStorage.KeyFor(Legacy, "x/video.mp4") == "x/video.mp4", "No move of existing storage keys");
        Console.WriteLine("Two-account request, data, settings, media, and ownership-write checks passed.");
    }

    private static void Need(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
    }

    private sealed class FixtureFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(new FixtureIdentity());
    }

    private sealed class FixtureIdentity : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Need(request.RequestUri?.Host == "identity.test" && request.RequestUri.AbsolutePath == "/api/auth/session",
                "Internal Identity destination");
            var result = request.Headers.Authorization?.Parameter switch
            {
                "good-a" => new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new { AccountId = A }) },
                "good-b" => new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new { AccountId = B }) },
                "service-error" => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable),
                _ => new HttpResponseMessage(HttpStatusCode.Unauthorized)
            };
            return Task.FromResult(result);
        }
    }
}

using System.Net;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Services;

if (args.Contains("--page-favorites-only"))
{
    await FacebookPageFavoritesHarness.RunAsync();
    return;
}

if (args.Contains("--page-upcoming-only"))
{
    await FacebookPageUpcomingHarness.RunAsync();
    return;
}

if (args.Contains("--scraper-history-only"))
{
    await ScraperHistoryHarness.RunAsync();
    return;
}

TenantScopeHarness.Run();
await AccountBoundaryHarness.RunAsync();
if (args.Contains("--tenant-scope-only")) return;
await NativeReelProtocol.RunAsync();
await NativeOperatorAuth.RunAsync();
if (args.Contains("--native-reels-only")) return;

var connection = Environment.GetEnvironmentVariable("ConnectionStrings__DefaultConnection")
    ?? throw new InvalidOperationException("Isolated test DB is required.");
if (!connection.Contains("Database=schedule_test;") || !connection.StartsWith("Host=127.0.0.1;"))
    throw new InvalidOperationException("Refusing to run outside the isolated test DB.");
await NativeLocalCopyHarness.RunAsync(connection);
await using var db = new SmapiDbContext(new DbContextOptionsBuilder<SmapiDbContext>().UseNpgsql(connection).Options);
var fake = new FixtureFacebook();
using var http = new HttpClient(fake);
var publisher = new FacebookCommentsPublisher(http, NullLogger<FacebookCommentsPublisher>.Instance);
var processor = new FacebookCommentReplyProcessor(db, new FixtureGenerator(), publisher,
    NullLogger<FacebookCommentReplyProcessor>.Instance);
const string owner = "like-harness";
foreach (var (page, shouldLike) in new[] { ("like-on", true), ("like-off", false) })
{
    db.FacebookPages.Add(new FacebookPage { UserId = owner, PageId = page, PageName = page, AccessToken = "fake-page" });
    db.FacebookAutoReplySettings.Add(new FacebookAutoReplySetting
    { UserId = owner, PageId = page, Enabled = true, AutoLikeAfterReply = shouldLike });
}
await db.SaveChangesAsync();
var optedIn = await Seed("like-on", "allowed-1");
var optedOut = await Seed("like-off", "disabled");
var failLike = await Seed("like-on", "fail-like");
var failReply = await Seed("like-on", "fail-reply");
var own = await Seed("like-on", "own");
own.CommentAuthorId = "like-on";
await db.SaveChangesAsync();

Check((await processor.PublishApprovedAsync(optedIn.Id, null, default)).Status == "Replied", "successful reply");
Check((await processor.PublishApprovedAsync(optedIn.Id, null, default)).Status == "Replied", "already replied");
Check((await processor.PublishApprovedAsync(optedOut.Id, null, default)).Status == "Replied", "opted-out reply");
Check((await processor.PublishApprovedAsync(failLike.Id, null, default)).Status == "Replied", "Like failure does not fail reply");
try
{
    await processor.PublishApprovedAsync(failReply.Id, null, default);
    throw new Exception("Failed reply should fail the existing reply operation");
}
catch (InvalidOperationException) { }
await processor.PublishApprovedAsync(own.Id, null, default);
Check(fake.Likes.SequenceEqual(new[] { "allowed-1", "fail-like" }), "Like attempted only once and after a confirmed eligible reply");
Console.WriteLine("Opt-in, opt-out, duplicate, own-page, reply failure and Like failure checks passed.");

async Task<FacebookCommentEvent> Seed(string page, string comment)
{
    var row = new FacebookCommentEvent { UserId = owner, PageId = page, CommentId = comment,
        CommentAuthorId = "viewer", CommentText = "fixture", Status = FacebookCommentEventStatus.PendingApproval };
    db.Add(row);
    await db.SaveChangesAsync();
    return row;
}
static void Check(bool v, string message)
{
    if (!v) throw new InvalidOperationException($"Check failed: {message}");
}
sealed class FixtureGenerator : IFacebookCommentReplyGenerator
{
    public Task<string> GenerateReplyAsync(FacebookCommentReplyContext context, CancellationToken cancellationToken)
        => Task.FromResult("Fixture reply");
}
sealed class FixtureFacebook : HttpMessageHandler
{
    public List<string> Likes { get; } = [];
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage r, CancellationToken token)
    {
        var path = r.RequestUri!.AbsolutePath.Split('/');
        if (r.Method != HttpMethod.Post || r.RequestUri.Host != "graph.facebook.com") throw new Exception("Unexpected Graph request");
        if (path[^1] == "likes")
        {
            if (r.Headers.Authorization?.Parameter != "fake-page") throw new Exception("Missing Page bearer");
            Likes.Add(path[^2]);
            return Task.FromResult(path[^2] == "fail-like" ? Json(403, "{}") : Json(200, "{\"success\":true}"));
        }

        return Task.FromResult(path[^2] == "fail-reply" ? Json(400, "{}") : Json(200, "{\"id\":\"fixture-reply-id\"}"));
    }
    private static HttpResponseMessage Json(int code, string content)
        => new((HttpStatusCode)code) { Content = new StringContent(content, Encoding.UTF8, "application/json") };
}

using System.Net;
using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using Smapi.API.Models;
using Smapi.API.Services;

internal static class NativeReelProtocol
{
    public static async Task RunAsync()
    {
        var file = Path.GetTempFileName();
        try
        {
            await File.WriteAllBytesAsync(file, new byte[] { 1, 2, 3 });
            var now = DateTime.UtcNow;
            var due = now.AddDays(15);
            var timestamp = new DateTimeOffset(due).ToUnixTimeSeconds();
            var handler = new GraphHandler(timestamp);
            using var client = new HttpClient(handler);
            var publisher = new FacebookReelsPublisher(client, NullLogger<FacebookReelsPublisher>.Instance,
                new FakeFactory(client));
            Require(!FacebookNativeSchedule.IsInWindow(now.AddMinutes(10), now), "greater-than-ten-minutes");
            Require(FacebookNativeSchedule.IsInWindow(now.AddDays(29), now), "allows 29 days");
            Require(!FacebookNativeSchedule.IsInWindow(now.AddDays(29).AddSeconds(1), now), "rejects >29 days");
            try
            {
                await publisher.ScheduleAsync("test-page", "fixture-token", file, "Caption & hashtags #test",
                    "v24.0", due, id =>
                    {
                        Require(id == "fixture-video", "video ID was captured");
                        handler.RemoteIdPersisted = true;
                        return Task.CompletedTask;
                    }, default);
                throw new Exception("The mock Graph finish has a lost response.");
            }
            catch (HttpRequestException) { }
            var status = await publisher.GetNativeStatusAsync("fixture-video", "fixture-token", "v24.0", default);
            Require(status is { PublishStatus: "scheduled", HasError: false, MediaReady: true } && status.PublishTimeUnix == timestamp,
                "scheduled status and timestamp were both confirmed");
            Require(handler.Calls == 4 && handler.FinishCount == 1, "not re-finished when the response was lost");
            Console.WriteLine("Native Reel mock: schedule window, binary upload, exact epoch, persisted remote ID, and non-repeating reconciliation passed.");
        }
        finally { File.Delete(file); }
    }
    private static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException($"Native scheduling fixture failed: {message}");
    }
    private sealed class FakeFactory(HttpClient client) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name)
        {
            Require(name == "FacebookNativeScheduling", "separate provider client selected");
            return client;
        }
    }
    private sealed class GraphHandler(long timestamp) : HttpMessageHandler
    {
        public int Calls { get; private set; }
        public int FinishCount { get; private set; }
        public bool RemoteIdPersisted { get; set; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            var uri = request.RequestUri!;
            if (request.Method == HttpMethod.Get)
            {
                Require(uri.AbsoluteUri == "https://graph.facebook.com/v24.0/fixture-video?fields=status", "fetches the known Reel");
                Require(request.Headers.Authorization?.Parameter == "fixture-token", "uses bearer header for status");
                return Json("""{"status":{"video_status":"ready","publishing_phase":{"publish_status":"scheduled","publish_time":""" + timestamp + "}}}");
            }
            var body = await request.Content!.ReadAsStringAsync(token);
            if (uri.Host == "rupload.facebook.com")
            {
                Require(request.Headers.GetValues("file_size").Single() == "3", "uses exact binary file size");
                Require(request.Content.Headers.ContentType?.MediaType == "application/octet-stream", "uses binary transfer");
                return Json("""{"success":true}""");
            }
            Require(uri.AbsoluteUri == "https://graph.facebook.com/v24.0/test-page/video_reels", "uses the Page Reel edge");
            if (body.Contains("upload_phase=start", StringComparison.Ordinal))
                return Json("""{"video_id":"fixture-video","upload_url":"https://rupload.facebook.com/video-upload/v24.0/fixture-video"}""");
            FinishCount++;
            Require(RemoteIdPersisted, "persists remote ID before finish");
            Require(body.Contains("video_state=SCHEDULED", StringComparison.Ordinal)
                && !body.Contains("video_state=PUBLISHED", StringComparison.Ordinal), "never publishes now");
            Require(body.Contains("scheduled_publish_time=" + timestamp, StringComparison.Ordinal), "keeps the existing scheduled UTC epoch");
            Require(body.Contains("description=Caption+%26+hashtags+%23test", StringComparison.Ordinal), "preserves caption");
            throw new HttpRequestException("Fixture: finish response was lost");
        }
        private static HttpResponseMessage Json(string content) =>
            new(HttpStatusCode.OK) { Content = new StringContent(content, Encoding.UTF8, "application/json") };
    }
}

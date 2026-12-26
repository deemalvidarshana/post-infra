using System.Globalization;
using System.Net.Http.Headers;
using System.Text.Json;

namespace Smapi.API.Services
{
    public record FacebookReelPublishResult(string VideoId, string? PostId);
    public record FacebookNativeReelStatus(string? PublishStatus, long? PublishTimeUnix, bool HasError, bool MediaReady = false);
    public record FacebookStoryPublishResult(string? StoryId);

    public interface IFacebookReelsPublisher
    {
        Task<FacebookReelPublishResult> PublishAsync(
            string pageId,
            string pageAccessToken,
            string videoFilePath,
            string? caption,
            string graphApiVersion,
            CancellationToken cancellationToken);

        Task<FacebookReelPublishResult> ScheduleAsync(
            string pageId, string pageAccessToken, string videoFilePath, string? caption,
            string graphApiVersion, DateTime scheduledFor, Func<string, Task> persistVideoId,
            CancellationToken cancellationToken);

        Task<FacebookNativeReelStatus> GetNativeStatusAsync(
            string videoId, string pageAccessToken, string graphApiVersion, CancellationToken cancellationToken);

        Task<FacebookStoryPublishResult> PublishNativeStoryAsync(
            string pageId, string pageAccessToken, string videoFilePath, string graphApiVersion,
            CancellationToken cancellationToken);

        Task<FacebookStoryPublishResult> PublishStoryAsync(
            string pageId,
            string pageAccessToken,
            string videoFilePath,
            string graphApiVersion,
            CancellationToken cancellationToken);
    }

    public class FacebookReelsPublisher : IFacebookReelsPublisher
    {
        private readonly HttpClient _httpClient;
        private readonly HttpClient _nativeClient;
        private readonly ILogger<FacebookReelsPublisher> _logger;

        public FacebookReelsPublisher(HttpClient httpClient, ILogger<FacebookReelsPublisher> logger, IHttpClientFactory clientFactory)
        {
            _httpClient = httpClient;
            _nativeClient = clientFactory.CreateClient("FacebookNativeScheduling");
            _logger = logger;
        }

        public async Task<FacebookReelPublishResult> PublishAsync(
            string pageId,
            string pageAccessToken,
            string videoFilePath,
            string? caption,
            string graphApiVersion,
            CancellationToken cancellationToken)
        {
            return await SubmitReelAsync(pageId, pageAccessToken, videoFilePath, caption, graphApiVersion,
                null, null, cancellationToken);
        }

        public Task<FacebookReelPublishResult> ScheduleAsync(
            string pageId, string pageAccessToken, string videoFilePath, string? caption,
            string graphApiVersion, DateTime scheduledFor, Func<string, Task> persistVideoId,
            CancellationToken cancellationToken) =>
            SubmitReelAsync(pageId, pageAccessToken, videoFilePath, caption, graphApiVersion,
                scheduledFor, persistVideoId, cancellationToken);

        private async Task<FacebookReelPublishResult> SubmitReelAsync(
            string pageId, string pageAccessToken, string videoFilePath, string? caption,
            string graphApiVersion, DateTime? scheduledFor, Func<string, Task>? persistVideoId,
            CancellationToken cancellationToken)
        {
            if (!File.Exists(videoFilePath))
            {
                throw new FileNotFoundException("Video file for upload was not found.", videoFilePath);
            }

            var client = scheduledFor.HasValue ? _nativeClient : _httpClient;
            var version = scheduledFor.HasValue ? NormalizeNativeVersion(graphApiVersion) : NormalizeGraphApiVersion(graphApiVersion);
            var graphBaseUrl = $"https://graph.facebook.com/{version}";

            var startUrl = $"{graphBaseUrl}/{Uri.EscapeDataString(pageId)}/video_reels";
            _logger.LogInformation("Facebook Reel upload start. URL: {StartUrl}", startUrl);

            using var startContent = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["upload_phase"] = "start",
                ["access_token"] = pageAccessToken
            });

            using var startResponse = await client.PostAsync(startUrl, startContent, cancellationToken);
            var startJson = await ReadJsonAsync(startResponse, "Facebook Reel upload start", cancellationToken);

            var videoId = GetRequiredString(startJson, "video_id", "Facebook Reel upload start");
            var uploadUrl = GetRequiredString(startJson, "upload_url", "Facebook Reel upload start");
            if (persistVideoId is not null) ValidateNativeUploadUrl(uploadUrl);
            _logger.LogInformation("Facebook Reel upload started. VideoId: {VideoId}, UploadUrl: {UploadUrl}", videoId, uploadUrl);

            var fileInfo = new FileInfo(videoFilePath);
            var fileSize = fileInfo.Length;
            _logger.LogInformation("Uploading video binary. Path: {Path}, Size: {Size} bytes", videoFilePath, fileSize);

            using var fileStream = File.OpenRead(videoFilePath);
            using var transferRequest = new HttpRequestMessage(HttpMethod.Post, uploadUrl);
            transferRequest.Headers.TryAddWithoutValidation("Authorization", $"OAuth {pageAccessToken}");
            transferRequest.Headers.TryAddWithoutValidation("offset", "0");
            transferRequest.Headers.TryAddWithoutValidation("file_size", fileSize.ToString());
            
            // Send the file stream as the content
            transferRequest.Content = new StreamContent(fileStream);
            transferRequest.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/octet-stream");

            _logger.LogInformation("Sending binary transfer request to Facebook...");
            using var transferResponse = await client.SendAsync(transferRequest, cancellationToken);
            await EnsureSuccessAsync(transferResponse, "Facebook Reel file transfer", cancellationToken);
            _logger.LogInformation("Binary transfer completed successfully.");

            var finishFields = new Dictionary<string, string>
            {
                ["upload_phase"] = "finish",
                ["video_id"] = videoId,
                ["video_state"] = scheduledFor.HasValue ? "SCHEDULED" : "PUBLISHED",
                ["access_token"] = pageAccessToken
            };

            if (!string.IsNullOrWhiteSpace(caption))
            {
                finishFields["description"] = caption;
            }

            if (scheduledFor is { } time)
            {
                if (!Models.FacebookNativeSchedule.IsInWindow(time, DateTime.UtcNow))
                    throw new InvalidOperationException("The Facebook scheduling window closed before upload completed.");

                finishFields["scheduled_publish_time"] = new DateTimeOffset(time).ToUnixTimeSeconds()
                    .ToString(CultureInfo.InvariantCulture);
                // Identifiable for safe reconciliation even if Meta accepts finish but response is lost.
                await persistVideoId!(videoId);
            }

            using var finishContent = new FormUrlEncodedContent(finishFields);
            using var finishResponse = await client.PostAsync(startUrl, finishContent, cancellationToken);
            using var finishJson = await ReadJsonAsync(finishResponse, "Facebook Reel publish finish", cancellationToken);
            if (scheduledFor.HasValue && (!finishJson.RootElement.TryGetProperty("success", out var success)
                || success.ValueKind != JsonValueKind.True))
                throw new InvalidOperationException("Facebook did not acknowledge the schedule.");

            return new FacebookReelPublishResult(
                videoId,
                GetOptionalString(finishJson, "post_id")
                    ?? GetOptionalString(finishJson, "id"));
        }

        public async Task<FacebookNativeReelStatus> GetNativeStatusAsync(
            string videoId, string pageAccessToken, string graphApiVersion, CancellationToken cancellationToken)
        {
            var version = NormalizeNativeVersion(graphApiVersion);
            using var request = new HttpRequestMessage(HttpMethod.Get,
                $"https://graph.facebook.com/{version}/{Uri.EscapeDataString(videoId)}?fields=status");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", pageAccessToken);
            using var response = await _nativeClient.SendAsync(request, cancellationToken);
            using var document = await ReadJsonAsync(response, "Facebook Reel schedule status", cancellationToken);
            if (!document.RootElement.TryGetProperty("status", out var status) || status.ValueKind != JsonValueKind.Object)
                return new(null, null, false);

            var videoStatus = GetOptionalString(status, "video_status");
            var uploading = PhaseStatus(status, "uploading_phase");
            var processing = PhaseStatus(status, "processing_phase");
            var mediaReady = videoStatus == "ready"
                || ((uploading is "complete" or "completed") && (processing is "complete" or "completed"));
            var error = (videoStatus is "error" or "expired" or "upload_failed")
                || uploading == "error" || processing == "error";
            if (!status.TryGetProperty("publishing_phase", out var phase) || phase.ValueKind != JsonValueKind.Object)
                return new(null, null, error);
            var publishStatus = GetOptionalString(phase, "publish_status");
            var time = GetOptionalString(phase, "publish_time");
            return new(publishStatus, ParseNativePublishTime(time),
                error || publishStatus == "error" || GetOptionalString(phase, "status") == "error",
                mediaReady);
        }

        private static long? ParseNativePublishTime(string? value)
        {
            if (long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var unix))
                return unix;
            if (string.IsNullOrEmpty(value))
                return null;

            // Graph may return an ISO 8601 timestamp with an offset such as +0000.
            // Require an explicit zone; never infer the server's local time zone.
            if (value.Length >= 5 && (value[^5] is '+' or '-')
                && char.IsAsciiDigit(value[^4]) && char.IsAsciiDigit(value[^3])
                && char.IsAsciiDigit(value[^2]) && char.IsAsciiDigit(value[^1]))
                value = value.Insert(value.Length - 2, ":");

            var formats = new[] { "yyyy-MM-dd'T'HH:mm:sszzz", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFFzzz",
                "yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'" };
            if (!DateTimeOffset.TryParseExact(value, formats, CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal, out var parsed) || parsed.Ticks % TimeSpan.TicksPerSecond != 0)
                return null;
            return parsed.ToUnixTimeSeconds();
        }

        private static string? PhaseStatus(JsonElement status, string field) =>
            status.TryGetProperty(field, out var phase) && phase.ValueKind == JsonValueKind.Object
                ? GetOptionalString(phase, "status") : null;

        public Task<FacebookStoryPublishResult> PublishStoryAsync(
            string pageId, string pageAccessToken, string videoFilePath, string graphApiVersion,
            CancellationToken cancellationToken) =>
            PublishStoryCoreAsync(pageId, pageAccessToken, videoFilePath, graphApiVersion, false, cancellationToken);

        public Task<FacebookStoryPublishResult> PublishNativeStoryAsync(
            string pageId, string pageAccessToken, string videoFilePath, string graphApiVersion,
            CancellationToken cancellationToken) =>
            PublishStoryCoreAsync(pageId, pageAccessToken, videoFilePath, graphApiVersion, true, cancellationToken);

        private async Task<FacebookStoryPublishResult> PublishStoryCoreAsync(
            string pageId, string pageAccessToken, string videoFilePath, string graphApiVersion,
            bool strict, CancellationToken cancellationToken)
        {
            var client = strict ? _nativeClient : _httpClient;
            if (!File.Exists(videoFilePath))
            {
                throw new FileNotFoundException("Video file for Facebook Page Story upload was not found.", videoFilePath);
            }

            var version = strict ? NormalizeNativeVersion(graphApiVersion) : NormalizeGraphApiVersion(graphApiVersion);
            var graphBaseUrl = $"https://graph.facebook.com/{version}";
            var storyUrl = $"{graphBaseUrl}/{Uri.EscapeDataString(pageId)}/video_stories";
            _logger.LogInformation("Facebook Page Story upload start. URL: {StoryUrl}", storyUrl);

            using var startContent = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["upload_phase"] = "start",
                ["access_token"] = pageAccessToken
            });

            using var startResponse = await client.PostAsync(storyUrl, startContent, cancellationToken);
            var startJson = await ReadJsonAsync(startResponse, "Facebook Page Story upload start", cancellationToken);
            var videoId = GetRequiredString(startJson, "video_id", "Facebook Page Story upload start");
            var uploadUrl = GetRequiredString(startJson, "upload_url", "Facebook Page Story upload start");
            if (strict) ValidateNativeUploadUrl(uploadUrl);

            var fileInfo = new FileInfo(videoFilePath);
            await using var fileStream = File.OpenRead(videoFilePath);
            using var transferRequest = new HttpRequestMessage(HttpMethod.Post, uploadUrl);
            transferRequest.Headers.TryAddWithoutValidation("Authorization", $"OAuth {pageAccessToken}");
            transferRequest.Headers.TryAddWithoutValidation("offset", "0");
            transferRequest.Headers.TryAddWithoutValidation("file_size", fileInfo.Length.ToString());
            transferRequest.Content = new StreamContent(fileStream);
            transferRequest.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/octet-stream");

            using var transferResponse = await client.SendAsync(transferRequest, cancellationToken);
            await EnsureSuccessAsync(transferResponse, "Facebook Page Story file transfer", cancellationToken);

            using var finishContent = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["upload_phase"] = "finish",
                ["video_id"] = videoId,
                ["access_token"] = pageAccessToken
            });

            using var finishResponse = await client.PostAsync(storyUrl, finishContent, cancellationToken);
            using var finishJson = await ReadJsonAsync(finishResponse, "Facebook Page Story publish finish", cancellationToken);
            if (strict)
            {
                var payload = finishJson.RootElement;
                var storyId = payload.ValueKind == JsonValueKind.Object ? GetOptionalString(payload, "post_id") : null;
                if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty("success", out var success)
                    || success.ValueKind != JsonValueKind.True || string.IsNullOrWhiteSpace(storyId))
                    throw new InvalidOperationException("Facebook did not confirm Story publication.");
                return new FacebookStoryPublishResult(storyId);
            }

            return new FacebookStoryPublishResult(
                GetOptionalString(finishJson, "post_id")
                    ?? GetOptionalString(finishJson, "id")
                    ?? videoId);
        }

        private static string NormalizeNativeVersion(string graphApiVersion)
        {
            var version = NormalizeGraphApiVersion(graphApiVersion);
            if (!System.Text.RegularExpressions.Regex.IsMatch(version, @"^v[0-9]{1,3}\.[0-9]{1,3}$"))
                throw new InvalidOperationException("Invalid Facebook Graph API version.");
            return version;
        }

        private static void ValidateNativeUploadUrl(string uploadUrl)
        {
            if (!Uri.TryCreate(uploadUrl, UriKind.Absolute, out var destination)
                || destination.Scheme != Uri.UriSchemeHttps || destination.Host != "rupload.facebook.com"
                || !destination.IsDefaultPort || !string.IsNullOrEmpty(destination.UserInfo))
                throw new InvalidOperationException("Unexpected Facebook video upload destination.");
        }

        private static string NormalizeGraphApiVersion(string graphApiVersion)
        {
            graphApiVersion = graphApiVersion.Trim();
            if (string.IsNullOrWhiteSpace(graphApiVersion))
            {
                return "v24.0";
            }

            return graphApiVersion.StartsWith('v') ? graphApiVersion : $"v{graphApiVersion}";
        }

        private static async Task<JsonDocument> ReadJsonAsync(
            HttpResponseMessage response,
            string context,
            CancellationToken cancellationToken)
        {
            var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                throw new InvalidOperationException($"{context} failed with status {(int)response.StatusCode}: {FormatGraphError(responseBody)}");
            }

            try
            {
                return JsonDocument.Parse(responseBody);
            }
            catch (JsonException ex)
            {
                throw new InvalidOperationException($"{context} returned invalid JSON: {TrimForLog(responseBody)}", ex);
            }
        }

        private static async Task EnsureSuccessAsync(
            HttpResponseMessage response,
            string context,
            CancellationToken cancellationToken)
        {
            if (response.IsSuccessStatusCode)
            {
                return;
            }

            var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);
            throw new InvalidOperationException($"{context} failed with status {(int)response.StatusCode}: {FormatGraphError(responseBody)}");
        }

        private static string GetRequiredString(JsonDocument document, string propertyName, string context)
        {
            var value = GetOptionalString(document, propertyName);
            if (string.IsNullOrWhiteSpace(value))
            {
                throw new InvalidOperationException($"{context} response did not include {propertyName}.");
            }

            return value;
        }

        private static string? GetOptionalString(JsonDocument document, string propertyName)
        {
            return document.RootElement.TryGetProperty(propertyName, out var value) && value.ValueKind == JsonValueKind.String
                ? value.GetString()
                : null;
        }

        private static string TrimForLog(string value)
        {
            value = value.Trim();
            return value.Length <= 2000 ? value : value[..2000];
        }

        private static string FormatGraphError(string responseBody)
        {
            try
            {
                using var document = JsonDocument.Parse(responseBody);
                if (!document.RootElement.TryGetProperty("error", out var error)
                    || error.ValueKind != JsonValueKind.Object)
                {
                    return TrimForLog(responseBody);
                }

                var message = GetOptionalString(error, "message");
                var type = GetOptionalString(error, "type");
                var code = GetOptionalString(error, "code");
                var subcode = GetOptionalString(error, "error_subcode");
                var traceId = GetOptionalString(error, "fbtrace_id");

                var parts = new List<string>();
                if (!string.IsNullOrWhiteSpace(message))
                {
                    parts.Add(message);
                }

                if (!string.IsNullOrWhiteSpace(type))
                {
                    parts.Add($"type={type}");
                }

                if (!string.IsNullOrWhiteSpace(code))
                {
                    parts.Add($"code={code}");
                }

                if (!string.IsNullOrWhiteSpace(subcode))
                {
                    parts.Add($"subcode={subcode}");
                }

                if (!string.IsNullOrWhiteSpace(traceId))
                {
                    parts.Add($"fbtrace_id={traceId}");
                }

                return parts.Count == 0 ? TrimForLog(responseBody) : TrimForLog(string.Join("; ", parts));
            }
            catch (JsonException)
            {
                return TrimForLog(responseBody);
            }
        }

        private static string? GetOptionalString(JsonElement element, string propertyName)
        {
            if (!element.TryGetProperty(propertyName, out var value))
            {
                return null;
            }

            return value.ValueKind switch
            {
                JsonValueKind.String => value.GetString(),
                JsonValueKind.Number => value.GetRawText(),
                _ => null
            };
        }
    }
}

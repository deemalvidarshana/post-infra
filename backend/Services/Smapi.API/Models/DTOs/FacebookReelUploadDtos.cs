using System.ComponentModel.DataAnnotations;

namespace Smapi.API.Models.DTOs
{
    public class ScheduleFacebookReelsRequest
    {
        [Required, MaxLength(128)]
        public string UserId { get; set; } = string.Empty;

        [Required, MaxLength(128)]
        public string PageId { get; set; } = string.Empty;

        [Required, MaxLength(254), EmailAddress]
        public string OperatorEmail { get; set; } = string.Empty;

        [Required, MaxLength(256)]
        public string OperatorPassword { get; set; } = string.Empty;

        public bool AutoDeleteLocalCopy { get; set; } = true;

        [Required, MinLength(1), MaxLength(100)]
        public int[] JobIds { get; set; } = Array.Empty<int>();
    }

    public record FacebookScheduleJobResult(int Id, string Status, string Message);

    public class CreateFacebookReelUploadJobRequest
    {
        [Required]
        [MaxLength(128)]
        public string UserId { get; set; } = string.Empty;

        [Required]
        [MaxLength(128)]
        public string PageId { get; set; } = string.Empty;

        public int? FacebookPostUrlId { get; set; }

        [MaxLength(4096)]
        public string? VideoUrl { get; set; }

        public string? Caption { get; set; }

        [MaxLength(256)]
        public string? S3Bucket { get; set; }

        [MaxLength(64)]
        public string? S3Region { get; set; }

        [MaxLength(256)]
        public string? AwsAccessKeyId { get; set; }

        [MaxLength(256)]
        public string? AwsSecretAccessKey { get; set; }

        [MaxLength(2048)]
        public string? AwsSessionToken { get; set; }

        [MaxLength(4096)]
        public string? S3EndpointUrl { get; set; }

        [MaxLength(32)]
        public string? GraphApiVersion { get; set; } = "v24.0";

        [MaxLength(32)]
        public string Platform { get; set; } = "Facebook";

        public bool PublishAsStory { get; set; }
    }

    public class CreateFacebookReelUploadBatchRequest
    {
        [Required]
        [MaxLength(128)]
        public string UserId { get; set; } = string.Empty;

        [Required]
        [MaxLength(128)]
        public string PageId { get; set; } = string.Empty;

        [Range(1, 48)]
        public int DailyPostCount { get; set; } = 6;

        public DateTime? StartAt { get; set; }

        public List<string> DailyTimes { get; set; } = new();

        public int TimezoneOffsetMinutes { get; set; }

        public bool IncludeQueued { get; set; }

        [MaxLength(32)]
        public string? GraphApiVersion { get; set; } = "v24.0";

        [MaxLength(32)]
        public string Platform { get; set; } = "Facebook";

        public bool PublishAsStory { get; set; }
    }

    public class ResumeFacebookReelUploadJobRequest
    {
        public DateTime ScheduledFor { get; set; }

        [MaxLength(32)]
        public string? GraphApiVersion { get; set; } = "v24.0";
    }

    public class UpdateFacebookReelUploadStoryRequest
    {
        public bool PublishAsStory { get; set; }
    }

    public record FacebookQueueScheduleForm(
        int DailyPostCount, string StartAt, string[] DailyTimes, int TimezoneOffsetMinutes);

    public class FacebookReelUploadBatchResponse
    {
        public bool Success { get; set; }

        public int MatchedCount { get; set; }

        public int QueuedCount { get; set; }

        public int SkippedCount { get; set; }

        public double IntervalHours { get; set; }

        public List<FacebookReelUploadJobResponse> Jobs { get; set; } = new();

        public string Message { get; set; } = string.Empty;
    }

    public class FacebookReelUploadJobResponse
    {
        public int Id { get; set; }

        public string UserId { get; set; } = string.Empty;

        public string PageId { get; set; } = string.Empty;

        public string? PageName { get; set; }

        public int? FacebookPostUrlId { get; set; }

        public string VideoSourceUrl { get; set; } = string.Empty;

        public string? Caption { get; set; }

        public string Status { get; set; } = string.Empty;

        public string? S3Bucket { get; set; }

        public string? S3Region { get; set; }

        public string? S3EndpointUrl { get; set; }

        public string? S3Key { get; set; }

        public string GraphApiVersion { get; set; } = string.Empty;

        public string? FacebookScheduleStatus { get; set; }

        public string? FacebookScheduleMessage { get; set; }

        public bool AutoDeleteLocalCopy { get; set; }

        public string? LocalCopyCleanupStatus { get; set; }

        public string? LocalCopyCleanupMessage { get; set; }

        public string? FacebookVideoId { get; set; }

        public string? FacebookPostId { get; set; }

        public bool PublishAsStory { get; set; }

        public string? FacebookStoryId { get; set; }

        public DateTime? StoryPublishedAt { get; set; }

        public string? StoryErrorMessage { get; set; }

        public string? ErrorMessage { get; set; }

        public int Attempts { get; set; }

        public DateTime? ScheduledFor { get; set; }

        public DateTime CreatedAt { get; set; }

        public DateTime UpdatedAt { get; set; }

        public DateTime? StartedAt { get; set; }

        public DateTime? CompletedAt { get; set; }

        public DateTime? RetainUntil { get; set; }
    }
}

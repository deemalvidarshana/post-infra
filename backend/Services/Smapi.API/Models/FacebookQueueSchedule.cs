using System.ComponentModel.DataAnnotations;

namespace Smapi.API.Models
{
    public class FacebookQueueSchedule
    {
        public int FacebookPageId { get; set; }
        public FacebookPage FacebookPage { get; set; } = null!;
        [MaxLength(32)] public string Platform { get; set; } = string.Empty;
        public int DailyPostCount { get; set; }
        [MaxLength(16)] public string StartAt { get; set; } = string.Empty;
        public string[] DailyTimes { get; set; } = [];
        public int TimezoneOffsetMinutes { get; set; }
    }
}

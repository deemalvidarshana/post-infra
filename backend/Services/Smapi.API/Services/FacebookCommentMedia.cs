using System.Text.Json;
using System.Text.Json.Nodes;

namespace Smapi.API.Services
{
    internal static class FacebookCommentMedia
    {
        public static string? FromPayload(string? payload)
        {
            if (string.IsNullOrWhiteSpace(payload)) return null;
            try
            {
                using var document = JsonDocument.Parse(payload);
                return GetKind(document.RootElement);
            }
            catch (JsonException) { return null; }
        }

        public static string? GetKind(JsonElement root)
        {
            if (root.ValueKind != JsonValueKind.Object) return null;
            if (HasStickerId(root)) return "sticker";
            if (root.TryGetProperty("attachment", out var attachment))
                return GetAttachmentKind(attachment);
            return null;
        }

        private static string? GetAttachmentKind(JsonElement attachment)
        {
            if (attachment.ValueKind != JsonValueKind.Object) return null;
            if (HasStickerId(attachment)) return "sticker";
            if (!attachment.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String)
                return null;

            return type.GetString()?.ToLowerInvariant() switch
            {
                "sticker" or "animated_sticker" => "sticker",
                "animated_image_share" or "animated_image" or "gif" => "attachment",
                _ => null
            };
        }

        public static string SaveResolvedKind(string? payload, string kind)
        {
            JsonObject root;
            try { root = JsonNode.Parse(payload ?? "{}") as JsonObject ?? new JsonObject(); }
            catch (JsonException) { root = new JsonObject(); }

            root["attachment"] = new JsonObject
            {
                ["type"] = kind == "sticker" ? "sticker" : "animated_image_share"
            };
            return root.ToJsonString();
        }

        private static bool HasStickerId(JsonElement item) =>
            item.TryGetProperty("sticker_id", out var id) && (id.ValueKind == JsonValueKind.Number
                || (id.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(id.GetString())));
    }
}

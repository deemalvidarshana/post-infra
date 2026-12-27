namespace Smapi.API.Services;

/// <summary>Stable identity for TikTok video links across account names and share parameters.</summary>
public static class TikTokScrapeIdentity
{
    public static string Key(string? permalink, string? providerId)
    {
        var id = CanonicalId(permalink, providerId);
        if (id is not null) return $"id:{id}";
        if (Uri.TryCreate(permalink, UriKind.Absolute, out var uri))
            return "url:" + uri.GetLeftPart(UriPartial.Path).TrimEnd('/');
        return "url:" + (permalink ?? string.Empty).Trim();
    }

    public static string? CanonicalId(string? permalink, string? providerId)
    {
        if (Uri.TryCreate(permalink, UriKind.Absolute, out var uri) &&
            (uri.IdnHost.Equals("tiktok.com", StringComparison.OrdinalIgnoreCase) ||
             uri.IdnHost.EndsWith(".tiktok.com", StringComparison.OrdinalIgnoreCase)))
        {
            var parts = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
            for (var i = 0; i + 1 < parts.Length; i++)
                if (parts[i] == "video" && Numeric(parts[i + 1])) return parts[i + 1];
        }
        var normalized = providerId?.Trim();
        return Numeric(normalized) ? normalized : null;
    }

    private static bool Numeric(string? value) =>
        value is { Length: > 0 and <= 32 } && value.All(char.IsAsciiDigit);
}

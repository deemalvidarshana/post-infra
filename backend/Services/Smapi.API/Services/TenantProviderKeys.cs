namespace Smapi.API.Services;

internal static class TenantProviderKeys
{
    private static readonly string[] Known = ["__global__", "__global_groq__", "__global_airouter__", "__global_ai_provider__"];

    public static bool IsTenant(string? owner) => owner?.StartsWith("acct:", StringComparison.Ordinal) == true;

    public static string For(string? owner, string setting) =>
        IsTenant(owner) ? $"{owner}/{setting}" : setting;

    public static string[] ForAccount(string tenant, string[] legacyIds) =>
        legacyIds.Length == 0 ? Known.Select(key => For(tenant, key)).ToArray()
            : legacyIds.Concat(Known).Distinct(StringComparer.Ordinal).ToArray();
}

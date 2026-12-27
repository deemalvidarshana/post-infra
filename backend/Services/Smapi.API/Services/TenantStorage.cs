namespace Smapi.API.Services;

internal static class TenantStorage
{
    internal const string Partition = "_accounts";

    public static string? AccountPrefix(string owner) =>
        owner.StartsWith("acct:", StringComparison.Ordinal) &&
        Guid.TryParseExact(owner[5..], "D", out var id) ? $"{Partition}/{id:D}" : null;

    public static string KeyFor(string owner, string key)
    {
        var prefix = AccountPrefix(owner);
        return prefix is null ? key : $"{prefix}/{key}";
    }

    public static bool IsAccountPath(string path) =>
        path.Replace('\\', '/').Trim('/').Split('/')[0].Equals(Partition, StringComparison.OrdinalIgnoreCase);

    public static bool Allows(TenantRequest? account, string canonicalKey)
    {
        if (account is null) return true;
        if (account.IsLegacy) return !IsAccountPath(canonicalKey);
        var prefix = AccountPrefix(account.Owner);
        return prefix is not null && canonicalKey.StartsWith(prefix + "/", StringComparison.Ordinal);
    }

    public static bool IsDirectPath(string root, string path)
    {
        var relative = Path.GetRelativePath(root, path);
        if (Path.IsPathRooted(relative) || relative == ".." ||
            relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal)) return false;
        var current = root;
        if (IsLink(current)) return false;
        foreach (var part in relative.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))
        {
            if (part == ".") continue;
            current = Path.Combine(current, part);
            if (IsLink(current)) return false;
        }
        return true;
    }

    private static bool IsLink(string path)
    {
        try { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0; }
        catch (IOException) { return File.Exists(path) || Directory.Exists(path); }
        catch (UnauthorizedAccessException) { return true; }
    }
}

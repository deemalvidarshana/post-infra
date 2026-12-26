using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Smapi.API.Services;

public enum NativeCopyDeleteResult { Deleted, Retained }

/// <summary>Scoped to x64 Linux (the production container); unsupported hosts retain files.</summary>
public static class NativeReelLocalCopy
{
    private const int DirectoryOpenFlags = 0x10000 | 0x20000 | 0x80000; // O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC
    private const int NoFollow = 0x100; // AT_SYMLINK_NOFOLLOW
    private const uint StatFields = 0x3c1; // TYPE|INO|SIZE|MTIME|CTIME

    public static string? Capture(string root, string? key)
    {
        try
        {
            using var path = OpenParent(root, key);
            return path is null ? null : Fingerprint(path);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException
            or DllNotFoundException or EntryPointNotFoundException or NotSupportedException)
        {
            return null;
        }
    }

    public static NativeCopyDeleteResult TryDeleteOriginal(string root, string? key, string? expected)
    {
        if (string.IsNullOrWhiteSpace(expected)) return NativeCopyDeleteResult.Retained;
        try
        {
            using var path = OpenParent(root, key);
            if (path is null || !StringComparer.Ordinal.Equals(Fingerprint(path), expected))
                return NativeCopyDeleteResult.Retained;
            // The directory handle anchors removal below the configured root even if a parent path
            // changes. unlinkat without flags never follows a symlink or removes a directory.
            return UnlinkAt(path.Directory, path.Name, 0) == 0
                ? NativeCopyDeleteResult.Deleted : NativeCopyDeleteResult.Retained;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException
            or DllNotFoundException or EntryPointNotFoundException or NotSupportedException)
        {
            return NativeCopyDeleteResult.Retained;
        }
    }

    public static string ComparableKey(string key) => key.Trim().Replace('\\', '/').Trim('/');

    private static ScopedPath? OpenParent(string root, string? key)
    {
        if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture != Architecture.X64
            || string.IsNullOrWhiteSpace(key) || !Path.IsPathFullyQualified(root)
            || !StringComparer.Ordinal.Equals(key, ComparableKey(key)) || key.Contains('\0'))
            return null;

        var parts = key.Split('/');
        if (parts.Length == 0 || !parts[^1].EndsWith(".mp4", StringComparison.OrdinalIgnoreCase)
            || parts.Any(part => part.Length is 0 or > 255 || part is "." or ".." || part.Contains('\\')
                || part.Any(char.IsControl)))
            return null;

        var rootPath = Path.GetFullPath(root);
        if (rootPath == "/") return null; // Never allow an unrestricted root.
        var descriptor = Open("/", DirectoryOpenFlags);
        if (descriptor < 0) return null;
        SafeFileHandle? directory = new((IntPtr)descriptor, ownsHandle: true);
        try
        {
            foreach (var segment in rootPath.Split('/', StringSplitOptions.RemoveEmptyEntries)
                .Concat(parts.Take(parts.Length - 1)))
            {
                var child = OpenAt(directory, segment, DirectoryOpenFlags);
                if (child < 0) return null;
                directory.Dispose();
                directory = new SafeFileHandle((IntPtr)child, ownsHandle: true);
            }
            var result = new ScopedPath(directory, parts[^1]);
            directory = null;
            return result;
        }
        finally { directory?.Dispose(); }
    }

    private static string? Fingerprint(ScopedPath path)
    {
        if (StatAt(path.Directory, path.Name, NoFollow, StatFields, out var stamp) != 0
            || (stamp.Mask & StatFields) != StatFields || (stamp.Mode & 0xf000) != 0x8000)
            return null;
        return string.Create(CultureInfo.InvariantCulture,
            $"{stamp.DeviceMajor}:{stamp.DeviceMinor}:{stamp.Inode}:{stamp.Size}:{stamp.ChangeSeconds}:{stamp.ChangeNanos}:{stamp.ModifySeconds}:{stamp.ModifyNanos}");
    }

    // Stable Linux x64 struct from linux/stat.h. Only documented fields used here.
    [StructLayout(LayoutKind.Explicit, Size = 256)]
    private struct StatxBuffer
    {
        [FieldOffset(0)] public uint Mask;
        [FieldOffset(28)] public ushort Mode;
        [FieldOffset(32)] public ulong Inode;
        [FieldOffset(40)] public ulong Size;
        [FieldOffset(96)] public long ChangeSeconds;
        [FieldOffset(104)] public uint ChangeNanos;
        [FieldOffset(112)] public long ModifySeconds;
        [FieldOffset(120)] public uint ModifyNanos;
        [FieldOffset(136)] public uint DeviceMajor;
        [FieldOffset(140)] public uint DeviceMinor;
    }

    private sealed record ScopedPath(SafeFileHandle Directory, string Name) : IDisposable
    {
        public void Dispose() => Directory.Dispose();
    }

    [DllImport("libc", EntryPoint = "open", SetLastError = true)]
    private static extern int Open([MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
    [DllImport("libc", EntryPoint = "openat", SetLastError = true)]
    private static extern int OpenAt(SafeFileHandle directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
    [DllImport("libc", EntryPoint = "statx", SetLastError = true)]
    private static extern int StatAt(SafeFileHandle directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string path,
        int flags, uint mask, out StatxBuffer stamp);
    [DllImport("libc", EntryPoint = "unlinkat", SetLastError = true)]
    private static extern int UnlinkAt(SafeFileHandle directory, [MarshalAs(UnmanagedType.LPUTF8Str)] string path, int flags);
}

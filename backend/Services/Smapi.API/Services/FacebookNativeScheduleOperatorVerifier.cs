using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace Smapi.API.Services;

public enum FacebookOperatorVerification
{
    Denied,
    Approved,
    Unavailable,
    Throttled
}

// Only the internal password-login response is trusted. The caller's token or claims
// are never used as evidence of app identity.
public sealed class FacebookNativeScheduleOperatorVerifier(
    HttpClient http, IConfiguration configuration, IWebHostEnvironment environment)
{
    private static readonly Uri IdentityLogin = new("http://identity-api:8080/api/Auth/login");
    private static readonly Uri TestLogin = new("http://127.0.0.1:5080/api/Auth/login");
    private static readonly SemaphoreSlim InFlight = new(4);
    private static readonly Queue<long> RecentAttempts = new();
    private const int AttemptsPerMinute = 30;

    public async Task<FacebookOperatorVerification> VerifyAsync(
        string email, string password, CancellationToken cancellationToken, string? authenticatedAccountId = null)
    {
        var allowed = (configuration["FacebookNativeScheduling:OperatorUserIds"] ?? "")
            .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .ToHashSet(StringComparer.Ordinal);
        if (authenticatedAccountId is null && allowed.Count == 0) return FacebookOperatorVerification.Denied;
        if (!await InFlight.WaitAsync(0, cancellationToken)) return FacebookOperatorVerification.Unavailable;

        try
        {
            if (!TakeAttempt()) return FacebookOperatorVerification.Throttled;
            var login = environment.IsEnvironment("Testing")
                && configuration.GetValue("FacebookNativeScheduling:UseLoopbackIdentityFixture", false)
                ? TestLogin : IdentityLogin;
            if (authenticatedAccountId is not null && TenantRollout.Configure(configuration) is { } tenantRollout)
                login = new Uri(tenantRollout.Session, "login");
            using var request = new HttpRequestMessage(HttpMethod.Post, login)
            {
                Content = JsonContent.Create(new { email, password })
            };
            using var response = await http.SendAsync(request, cancellationToken);
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden
                or HttpStatusCode.BadRequest)
                return FacebookOperatorVerification.Denied;
            if (response.StatusCode != HttpStatusCode.OK)
                return FacebookOperatorVerification.Unavailable;

            using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellationToken),
                cancellationToken: cancellationToken);
            if (body.RootElement.ValueKind != JsonValueKind.Object
                || !body.RootElement.TryGetProperty("success", out var success) || success.ValueKind != JsonValueKind.True
                || !body.RootElement.TryGetProperty("token", out var token) || token.ValueKind != JsonValueKind.String)
                return FacebookOperatorVerification.Denied;

            var identity = ReadTrustedLoginIdentity(token.GetString());
            return identity is not null && (authenticatedAccountId is null ? allowed.Contains(identity) : string.Equals(identity, authenticatedAccountId, StringComparison.Ordinal))
                ? FacebookOperatorVerification.Approved : FacebookOperatorVerification.Denied;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception exception) when (exception is HttpRequestException or OperationCanceledException
            or IOException or JsonException or FormatException)
        {
            return FacebookOperatorVerification.Unavailable;
        }
        finally { InFlight.Release(); }
    }

    private static bool TakeAttempt()
    {
        lock (RecentAttempts)
        {
            var now = Environment.TickCount64;
            while (RecentAttempts.TryPeek(out var oldest) && now - oldest >= 60_000)
                RecentAttempts.Dequeue();
            if (RecentAttempts.Count >= AttemptsPerMinute) return false;
            RecentAttempts.Enqueue(now);
            return true;
        }
    }

    private static string? ReadTrustedLoginIdentity(string? token)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 8192) return null;
        var parts = token.Split('.');
        if (parts.Length != 3 || parts.Any(string.IsNullOrEmpty)) return null;

        var payload = parts[1].Replace('-', '+').Replace('_', '/');
        payload = payload.PadRight((payload.Length + 3) / 4 * 4, '=');
        using var claims = JsonDocument.Parse(Convert.FromBase64String(payload));
        return claims.RootElement.ValueKind == JsonValueKind.Object
            && claims.RootElement.TryGetProperty("nameid", out var identity)
            && identity.ValueKind == JsonValueKind.String
            && identity.GetString() is { Length: > 0 and <= 128 } id
            ? id : null;
    }
}

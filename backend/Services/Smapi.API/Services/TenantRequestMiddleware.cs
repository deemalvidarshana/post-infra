using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Smapi.API.Data;

namespace Smapi.API.Services;

internal sealed record TenantRollout(Uri Session, Guid LegacyAccount, string[] LegacyIds)
{
    public static TenantRollout? Configure(IConfiguration configuration)
    {
        var section = configuration.GetSection("TenantIsolation");
        if (!section.GetValue<bool>("Enabled")) return null;

        if (!Uri.TryCreate(section["IdentityOrigin"], UriKind.Absolute, out var origin) ||
            origin.Scheme is not ("http" or "https") || origin.UserInfo.Length != 0 ||
            origin.AbsolutePath != "/" || origin.Query.Length != 0 || origin.Fragment.Length != 0)
            throw new InvalidOperationException("A trusted Identity service origin is required.");
        if (!Guid.TryParseExact(section["LegacyAccountId"], "D", out var owner) || owner == Guid.Empty)
            throw new InvalidOperationException("The verified owner of the existing data must be configured.");
        var ids = section.GetSection("LegacyOwnerIds").Get<string[]>() ?? [];
        if (ids.Length == 0 || ids.Any(id => string.IsNullOrWhiteSpace(id) || id != id.Trim() ||
            id.StartsWith("acct:", StringComparison.OrdinalIgnoreCase) || id.StartsWith("__", StringComparison.Ordinal)))
            throw new InvalidOperationException("An explicit, valid legacy ownership list is required.");
        return new(new Uri(origin, "/api/auth/session"), owner, ids);
    }
}

[AttributeUsage(AttributeTargets.Method)]
internal sealed class MetaCallbackAttribute : Attribute;

internal sealed record TenantRequest(string AccountId, string Owner, string[] Aliases)
{
    public bool IsLegacy => Aliases.Length != 0;
    public string ResolveOwner(string? requested) =>
        requested != null && Aliases.Contains(requested.Trim(), StringComparer.Ordinal) ? requested.Trim() : Owner;

    public static TenantRequest? Get(HttpContext context) =>
        context.Items.TryGetValue(typeof(TenantRequest), out var value) ? value as TenantRequest : null;
}

internal sealed class TenantRequestMiddleware(RequestDelegate next, TenantRollout rollout)
{
    private sealed record VerifiedSession(string AccountId);

    public async Task InvokeAsync(HttpContext http, IHttpClientFactory clients, SmapiDbContext db)
    {
        if (http.GetEndpoint()?.Metadata.GetMetadata<MetaCallbackAttribute>() is not null)
        {
            await next(http);
            return;
        }

        http.Response.Headers.CacheControl = "private, no-store";
        var sessionHeader = http.Request.Headers.ContainsKey("X-PostInfra-Session")
            ? http.Request.Headers["X-PostInfra-Session"] : http.Request.Headers.Authorization;
        if (sessionHeader.Count != 1 ||
            !AuthenticationHeaderValue.TryParse(sessionHeader.ToString(), out var auth) ||
            !string.Equals(auth.Scheme, "Bearer", StringComparison.OrdinalIgnoreCase) ||
            string.IsNullOrWhiteSpace(auth.Parameter))
        {
            http.Response.StatusCode = 401;
            return;
        }

        Guid id;
        try
        {
            using var client = clients.CreateClient("TenantIdentity");
            using var request = new HttpRequestMessage(HttpMethod.Get, rollout.Session);
            request.Headers.Authorization = auth;
            using var response = await client.SendAsync(request, http.RequestAborted);
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                http.Response.StatusCode = 401;
                return;
            }
            if (!response.IsSuccessStatusCode)
            {
                http.Response.StatusCode = 503;
                return;
            }
            var session = await response.Content.ReadFromJsonAsync<VerifiedSession>(http.RequestAborted);
            if (!Guid.TryParseExact(session?.AccountId, "D", out id) || id == Guid.Empty)
            {
                http.Response.StatusCode = 503;
                return;
            }
        }
        catch (Exception error) when (!http.RequestAborted.IsCancellationRequested &&
            error is HttpRequestException or OperationCanceledException or System.Text.Json.JsonException or NotSupportedException)
        {
            http.Response.StatusCode = 503;
            return;
        }

        string[] aliases = id == rollout.LegacyAccount ? rollout.LegacyIds : [];
        db.RestrictToAccount(id.ToString("D"), aliases);
        http.Items[typeof(TenantRequest)] = new TenantRequest(id.ToString("D"), aliases.FirstOrDefault() ?? $"acct:{id:D}", aliases);
        await next(http);
    }
}

internal sealed class TenantOwnerFilter : IActionFilter
{
    public void OnActionExecuting(ActionExecutingContext context)
    {
        var account = TenantRequest.Get(context.HttpContext);
        if (account is null) return;
        // Global exports and provider credentials are not suitable for tenant requests.
        var controller = context.RouteData.Values["controller"] as string;
        if (controller == "Backup" || !account.IsLegacy && controller == "SystemMetrics")
        {
            context.Result = new StatusCodeResult(403);
            return;
        }

        foreach (var key in context.ActionArguments.Keys.ToArray())
        {
            var argument = context.ActionArguments[key];
            if (string.Equals(key, "userId", StringComparison.OrdinalIgnoreCase))
            {
                context.ActionArguments[key] = argument is null ? null : account.ResolveOwner(argument as string);
                continue;
            }
            var owner = argument?.GetType().GetProperty("UserId");
            if (owner is { CanRead: true, CanWrite: true, PropertyType: var type } && type == typeof(string))
                owner.SetValue(argument, account.ResolveOwner(owner.GetValue(argument) as string));
        }
    }

    public void OnActionExecuted(ActionExecutedContext context) { }
}

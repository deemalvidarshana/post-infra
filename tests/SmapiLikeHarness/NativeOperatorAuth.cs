using System.Net;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Smapi.API.Services;

internal static class NativeOperatorAuth
{
    public static async Task RunAsync()
    {
        var handler = new Fixture();
        using var client = new HttpClient(handler);
        var environment = new LocalHost { EnvironmentName = "Production" };
        var config = new ConfigurationBuilder().AddInMemoryCollection().Build();
        var verifier = new FacebookNativeScheduleOperatorVerifier(client, config, environment);
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default)
            == FacebookOperatorVerification.Denied && handler.Calls == 0, "default deny before Identity call");
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default, "second")
            == FacebookOperatorVerification.Approved, "verified account can authorize its own Page without a global allowlist");
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default, "other-account")
            == FacebookOperatorVerification.Denied, "fresh password for a different account is denied");
        config["FacebookNativeScheduling:OperatorUserIds"] = "first, second";
        config["FacebookNativeScheduling:UseLoopbackIdentityFixture"] = "true";
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default)
            == FacebookOperatorVerification.Approved, "allowlisted ID from fresh trusted login");
        handler.NameId = "arbitrary-client";
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default)
            == FacebookOperatorVerification.Denied, "valid nonoperator identity denied");
        handler.NameId = "first";
        handler.Code = HttpStatusCode.Unauthorized;
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default)
            == FacebookOperatorVerification.Denied, "invalid operator password denied");
        handler.Code = HttpStatusCode.TemporaryRedirect;
        Require(await verifier.VerifyAsync("operator@example.invalid", "fixture", default)
            == FacebookOperatorVerification.Unavailable, "unexpected response fails closed");
        for (var index = 0; index < 24; index++)
            await verifier.VerifyAsync("operator@example.invalid", "fixture", default);
        Require(handler.Calls == 30 && await verifier.VerifyAsync("operator@example.invalid", "fixture", default)
            == FacebookOperatorVerification.Throttled && handler.Calls == 30, "bounded provider verification attempts");
        Console.WriteLine("Native scheduling auth mock: default denial, allowlisted login, nonoperator denial, wrong password, and fail-closed provider response passed.");
    }

    private static void Require(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException($"Native operator fixture failed: {message}");
    }

    private sealed class Fixture : HttpMessageHandler
    {
        public int Calls { get; private set; }
        public string NameId { get; set; } = "second";
        public HttpStatusCode Code { get; set; } = HttpStatusCode.OK;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            Require(request.RequestUri?.AbsoluteUri == "http://identity-api:8080/api/Auth/login",
                "production accepts only the fixed Identity route, even with fixture setting");
            Require(request.Method == HttpMethod.Post && request.Headers.Authorization is null, "no client token forwarded");
            var body = await request.Content!.ReadAsStringAsync(token);
            Require(body.Contains("\"email\":\"operator@example.invalid\"")
                && body.Contains("\"password\":\"fixture\""), "credentials go only in internal JSON body");
            var payload = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{{\"nameid\":\"{NameId}\"}}"))
                .TrimEnd('=').Replace('+', '-').Replace('/', '_');
            return new HttpResponseMessage(Code)
            {
                Content = new StringContent($"{{\"success\":true,\"token\":\"header.{payload}.signature\"}}")
            };
        }
    }

    private sealed class LocalHost : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "isolated-test";
        public string EnvironmentName { get; set; } = "Testing";
        public string WebRootPath { get; set; } = "";
        public string ContentRootPath { get; set; } = "";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}

using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Smapi.API.Controllers;
using Smapi.API.Data;
using Smapi.API.Models;
using Smapi.API.Services;
using static Smapi.API.Controllers.FacebookPageFavoritesController;

internal static class FacebookPageFavoritesHarness
{
    public static async Task RunAsync()
    {
        var first = Guid.NewGuid();
        var other = Guid.NewGuid();
        var legacyOwner = Guid.NewGuid().ToString("N");
        var isolated = Environment.GetEnvironmentVariable("ConnectionStrings__FavoritesTest");
        if (isolated is not null)
        {
            var connection = new Npgsql.NpgsqlConnectionStringBuilder(isolated);
            Need(connection.Host == "127.0.0.1" && connection.Database == "favorites_test",
                "Refusing to run outside the isolated favorites test database");
        }
        var optionsBuilder = new DbContextOptionsBuilder<SmapiDbContext>();
        if (isolated is null) optionsBuilder.UseInMemoryDatabase(Guid.NewGuid().ToString("N"));
        else optionsBuilder.UseNpgsql(isolated);
        var options = optionsBuilder.Options;

        using var root = new SmapiDbContext(options);
        if (isolated is not null) await root.Database.MigrateAsync();
        var page = Page(legacyOwner, "123");
        var otherPage = Page($"acct:{other:D}", "123");
        var newPage = Page($"acct:{first:D}", "456");
        root.AddRange(page, otherPage, newPage);
        await root.SaveChangesAsync();

        var unscoped = new FacebookPageFavoritesController(root)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
        Need((await unscoped.Get(default)).Result is UnauthorizedResult, "Unauthenticated reads fail closed");
        Need(await unscoped.Put(page.Id, new(true), default) is UnauthorizedResult, "Unauthenticated writes fail closed");
        Need((await unscoped.Import(new([page.Id]), default)).Result is UnauthorizedResult, "Unauthenticated imports fail closed");

        var (desktop, desktopDb) = Session(first, [legacyOwner]);
        using var desktopSession = desktopDb;
        var (phone, phoneDb) = Session(first, [legacyOwner]);
        using var phoneSession = phoneDb;
        var (stranger, strangerDb) = Session(other, []);
        using var strangerSession = strangerDb;
        Need(await stranger.Put(page.Id, new(true), default) is NotFoundResult, "Cannot star someone else's Page");
        Need(await desktop.Put(page.Id, new(null), default) is BadRequestResult, "Mutation must explicitly choose a star state");

        if (isolated is not null)
        {
            var imported = await desktop.Import(new([page.Id, otherPage.Id, page.Id]), default);
            Need(Response(imported).PageRecordIds.SequenceEqual([page.Id]), "Imports only own visible Legacy Page, not another account's identical Meta Page");
            Need(await phone.Put(page.Id, new(false), default) is NoContentResult, "Phone unstar updates the shared preference");
            var staleImport = await desktop.Import(new([page.Id]), default);
            Need(Response(staleImport).PageRecordIds.Count == 0, "Older desktop favorites cannot resurrect the phone removal");
            Need(await desktop.Put(newPage.Id, new(true), default) is NoContentResult, "Desktop star persists own modern Page");
            Need((await Get(phone)).SequenceEqual([newPage.Id]), "Another session on same account reads the desktop change");
            Need((await Get(stranger)).Count == 0, "Account boundary enforced for reads and import");
            Console.WriteLine("Real PostgreSQL tested: migration, favorites import, duplicate suppression, cross-device persistence, unstar tombstones and tenant scopes.");
        }
        else
        {
            root.AddRange(
                new FacebookPageFavorite { AccountId = first, PageOwnerId = legacyOwner, PageId = page.PageId, IsFavorite = true },
                new FacebookPageFavorite { AccountId = other, PageOwnerId = legacyOwner, PageId = page.PageId, IsFavorite = true },
                new FacebookPageFavorite { AccountId = first, PageOwnerId = otherPage.UserId, PageId = otherPage.PageId, IsFavorite = true },
                new FacebookPageFavorite { AccountId = first, PageOwnerId = newPage.UserId, PageId = newPage.PageId, IsFavorite = false });
            await root.SaveChangesAsync();
            Need((await Get(desktop)).SequenceEqual([page.Id]), "Only own visible starred Page returned");
            Need((await Get(phone)).SequenceEqual([page.Id]), "Other sessions under same account read the same preference");
            Need((await Get(stranger)).Count == 0, "Neither another account's or another legacy owner's preferences are visible");
            Console.WriteLine("In-memory tested: auth required, invisible page mutation refused, favorite read isolation and same-account session visibility. Run with the disposable PostgreSQL fixture to test upserts.");
        }

        (FacebookPageFavoritesController, SmapiDbContext) Session(Guid account, string[] aliases)
        {
            var db = new SmapiDbContext(options);
            db.RestrictToAccount(account.ToString("D"), aliases);
            var http = new DefaultHttpContext();
            http.Items[typeof(TenantRequest)] = new TenantRequest(account.ToString("D"), $"acct:{account:D}", aliases);
            return (new FacebookPageFavoritesController(db)
                { ControllerContext = new ControllerContext { HttpContext = http } }, db);
        }
    }

    private static FacebookPage Page(string owner, string id) => new()
    {
        UserId = owner, PageId = id, PageName = "Fixture", AccessToken = "fixture"
    };

    private static async Task<IReadOnlyList<int>> Get(FacebookPageFavoritesController controller) =>
        Response(await controller.Get(default)).PageRecordIds;

    private static FacebookPageFavoritesResponse Response(ActionResult<FacebookPageFavoritesResponse> result) =>
        (FacebookPageFavoritesResponse)((OkObjectResult)result.Result!).Value!;

    private static void Need(bool assertion, string message)
    {
        if (!assertion) throw new InvalidOperationException(message);
    }
}

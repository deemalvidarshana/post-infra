using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Smapi.API.Data;
using Smapi.API.Services;

namespace Smapi.API.Controllers;

[Route("api/[controller]")]
[ApiController]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class FacebookPageFavoritesController(SmapiDbContext db) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult<FacebookPageFavoritesResponse>> Get(CancellationToken cancellationToken)
    {
        if (!TryReadAccount(out var accountId)) return Unauthorized();

        return Ok(await ReadFavorites(accountId, cancellationToken));
    }

    [HttpPut("{pageRecordId:int}")]
    public async Task<ActionResult> Put(int pageRecordId, FavoriteChange request, CancellationToken cancellationToken)
    {
        if (!TryReadAccount(out var accountId)) return Unauthorized();
        if (request.IsFavorite is not { } isFavorite) return BadRequest();

        var page = await db.FacebookPages
            .Where(page => page.Id == pageRecordId)
            .Select(page => new { page.UserId, page.PageId })
            .SingleOrDefaultAsync(cancellationToken);
        if (page is null) return NotFound();

        // An explicit unstar must survive another browser importing its old bookmarks.
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "FacebookPageFavorites" ("AccountId", "PageOwnerId", "PageId", "IsFavorite")
            VALUES ({accountId}, {page.UserId}, {page.PageId}, {isFavorite})
            ON CONFLICT ("AccountId", "PageOwnerId", "PageId")
            DO UPDATE SET "IsFavorite" = EXCLUDED."IsFavorite"
            """, cancellationToken);
        return NoContent();
    }

    [HttpPost("import")]
    public async Task<ActionResult<FacebookPageFavoritesResponse>> Import(
        FavoriteImport request, CancellationToken cancellationToken)
    {
        if (!TryReadAccount(out var accountId)) return Unauthorized();

        if (request.PageRecordIds is null || request.PageRecordIds.Length > 200 ||
            request.PageRecordIds.Any(id => id <= 0)) return BadRequest();

        var visiblePages = await db.FacebookPages
            .Where(page => request.PageRecordIds.Contains(page.Id))
            .Select(page => new { page.UserId, page.PageId })
            .ToListAsync(cancellationToken);
        if (visiblePages.Count != 0)
        {
            var owners = visiblePages.Select(page => page.UserId).ToArray();
            var pageIds = visiblePages.Select(page => page.PageId).ToArray();
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "FacebookPageFavorites" ("AccountId", "PageOwnerId", "PageId", "IsFavorite")
                SELECT {accountId}, candidate.owner, candidate.page, TRUE
                FROM unnest({owners}, {pageIds}) AS candidate(owner, page)
                ON CONFLICT ("AccountId", "PageOwnerId", "PageId") DO NOTHING
                """, cancellationToken);
        }

        return Ok(await ReadFavorites(accountId, cancellationToken));
    }

    private async Task<FacebookPageFavoritesResponse> ReadFavorites(Guid accountId, CancellationToken ct)
    {
        var ids = await db.FacebookPages
            .Where(page => db.FacebookPageFavorites.Any(favorite =>
                favorite.AccountId == accountId && favorite.PageOwnerId == page.UserId &&
                favorite.PageId == page.PageId && favorite.IsFavorite))
            .Select(page => page.Id)
            .ToListAsync(ct);
        return new(ids);
    }

    private bool TryReadAccount(out Guid accountId)
    {
        accountId = Guid.Empty;
        return db.HasAccountScope && Guid.TryParseExact(TenantRequest.Get(HttpContext)?.AccountId, "D", out accountId)
            && accountId != Guid.Empty;
    }

    public sealed record FavoriteChange(bool? IsFavorite);
    public sealed record FavoriteImport(int[]? PageRecordIds);
    public sealed record FacebookPageFavoritesResponse(IReadOnlyList<int> PageRecordIds);
}

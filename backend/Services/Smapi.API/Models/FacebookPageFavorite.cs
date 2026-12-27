namespace Smapi.API.Models;

public sealed class FacebookPageFavorite
{
    public Guid AccountId { get; set; }
    public string PageOwnerId { get; set; } = string.Empty;
    public string PageId { get; set; } = string.Empty;
    public bool IsFavorite { get; set; }
}

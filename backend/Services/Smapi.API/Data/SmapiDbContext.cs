using Smapi.API.Models;
using Smapi.API.Services;
using Microsoft.EntityFrameworkCore;

namespace Smapi.API.Data
{
    public class SmapiDbContext : DbContext
    {
        public SmapiDbContext(DbContextOptions<SmapiDbContext> options) : base(options)
        {
        }

        public DbSet<FacebookPage> FacebookPages { get; set; }
        public DbSet<FacebookPageFavorite> FacebookPageFavorites { get; set; }
        public DbSet<FacebookMetaApp> FacebookMetaApps { get; set; }
        public DbSet<FacebookPostUrl> FacebookPostUrls { get; set; }
        public DbSet<FacebookReelUploadJob> FacebookReelUploadJobs { get; set; }
        public DbSet<FacebookQueueSchedule> FacebookQueueSchedules { get; set; }
        public DbSet<FacebookAutoReplySetting> FacebookAutoReplySettings { get; set; }
        public DbSet<FacebookCommentEvent> FacebookCommentEvents { get; set; }
        public DbSet<S3StorageSetting> S3StorageSettings { get; set; }
        public DbSet<ApifySetting> ApifySettings { get; set; }
        public DbSet<GeminiSetting> GeminiSettings { get; set; }
        public DbSet<RedNoteCaptionPrompt> RedNoteCaptionPrompts { get; set; }

        private string[]? _visibleOwnerIds;
        private string[] ProviderOwnerIds { get; set; } = [];
        public bool HasAccountScope => _visibleOwnerIds is not null;
        private string[] VisibleOwnerIds => _visibleOwnerIds ?? [];

        // Bind once, before performing any user-facing operation. IDs must come
        // from the verified Identity account and the server's legacy ownership map.
        // Worker and separately authenticated webhook contexts are not account scoped.
        public void RestrictToAccount(string authenticatedAccountId, IEnumerable<string>? legacyOwnerIds = null)
        {
            if (HasAccountScope || ChangeTracker.Entries().Any())
                throw new InvalidOperationException("Bind the account before using this database context.");
            if (!Guid.TryParseExact(authenticatedAccountId, "D", out var identityId) || identityId == Guid.Empty)
                throw new ArgumentException("Invalid Identity account ID.", nameof(authenticatedAccountId));

            var validatedAliases = (legacyOwnerIds ?? []).Select(alias =>
            {
                if (string.IsNullOrWhiteSpace(alias) || alias != alias.Trim() ||
                    alias.StartsWith("acct:", StringComparison.OrdinalIgnoreCase) ||
                    alias.StartsWith("__", StringComparison.Ordinal))
                    throw new ArgumentException("Invalid legacy owner ID.", nameof(legacyOwnerIds));
                return alias;
            });

            var aliases = validatedAliases.ToArray();
            var tenant = $"acct:{identityId:D}";
            ProviderOwnerIds = TenantProviderKeys.ForAccount(tenant, aliases);
            _visibleOwnerIds = aliases
                .Append(tenant)
                .Distinct(StringComparer.Ordinal)
                .ToArray();
        }

        public override int SaveChanges(bool acceptAllChangesOnSuccess)
        {
            ValidateAccountChanges();
            return base.SaveChanges(acceptAllChangesOnSuccess);
        }

        public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
        {
            ValidateAccountChanges();
            return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
        }

        private void ValidateAccountChanges()
        {
            if (!HasAccountScope) return;
            foreach (var entry in ChangeTracker.Entries().Where(entry =>
                entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted))
            {
                if (entry.Metadata.FindProperty("UserId") is null) continue;
                var property = entry.Property("UserId");
                var current = property.CurrentValue as string;
                var original = property.OriginalValue as string;
                var allowedOwners = entry.Entity is ApifySetting or GeminiSetting ? ProviderOwnerIds : VisibleOwnerIds;
                if (!allowedOwners.Contains(current, StringComparer.Ordinal) ||
                    entry.State != EntityState.Added &&
                    (!allowedOwners.Contains(original, StringComparer.Ordinal) ||
                    !string.Equals(original, current, StringComparison.Ordinal)))
                    throw new InvalidOperationException("Account ownership cannot be assigned or changed by this operation.");
            }
        }

        protected override void OnModelCreating(ModelBuilder modelBuilder)
        {
            base.OnModelCreating(modelBuilder);

            // These filters also apply to lookups made by integer row IDs.
            modelBuilder.Entity<FacebookPage>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<FacebookMetaApp>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<FacebookPostUrl>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<FacebookReelUploadJob>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<FacebookQueueSchedule>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.FacebookPage!.UserId));
            modelBuilder.Entity<FacebookAutoReplySetting>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<FacebookCommentEvent>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<S3StorageSetting>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<ApifySetting>().HasQueryFilter(row => !HasAccountScope || ProviderOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<GeminiSetting>().HasQueryFilter(row => !HasAccountScope || ProviderOwnerIds.Contains(row.UserId));
            modelBuilder.Entity<RedNoteCaptionPrompt>().HasQueryFilter(row => !HasAccountScope || VisibleOwnerIds.Contains(row.UserId));
            
            modelBuilder.Entity<FacebookPageFavorite>(entity =>
            {
                entity.HasKey(row => new { row.AccountId, row.PageOwnerId, row.PageId });
            });

            modelBuilder.Entity<FacebookPage>(entity =>
            {
                entity.HasIndex(e => new { e.UserId, e.PageId }).IsUnique();
                entity.HasOne(e => e.FacebookMetaApp)
                    .WithMany()
                    .HasForeignKey(e => e.FacebookMetaAppId)
                    .OnDelete(DeleteBehavior.SetNull);
            });

            modelBuilder.Entity<FacebookMetaApp>(entity =>
            {
                entity.HasIndex(e => e.WebhookKey).IsUnique();
                entity.HasIndex(e => new { e.UserId, e.Name }).IsUnique();
            });

            modelBuilder.Entity<FacebookPostUrl>(entity =>
            {
                entity.HasIndex(e => new { e.UserId, e.PageId, e.Platform, e.PermalinkUrl }).IsUnique();
                entity.HasIndex(e => new { e.UserId, e.PageId, e.Platform });
                entity.HasIndex(e => e.PostId);
            });

            modelBuilder.Entity<FacebookReelUploadJob>(entity =>
            {
                entity.HasIndex(e => new { e.UserId, e.CreatedAt });
                entity.HasIndex(e => e.Status);
                entity.HasIndex(e => new { e.FacebookScheduleStatus, e.FacebookScheduleCheckAt });
                entity.HasIndex(e => e.LocalCopyCleanupCheckAt);
                entity.Property(e => e.Status).IsConcurrencyToken();
                entity.Property(e => e.FacebookScheduleStatus).IsConcurrencyToken();
                entity.HasOne(e => e.FacebookPostUrl)
                    .WithMany()
                    .HasForeignKey(e => e.FacebookPostUrlId)
                    .OnDelete(DeleteBehavior.SetNull);
            });

            modelBuilder.Entity<FacebookQueueSchedule>(entity =>
            {
                entity.HasKey(e => new { e.FacebookPageId, e.Platform });
                entity.HasOne(e => e.FacebookPage).WithMany()
                    .HasForeignKey(e => e.FacebookPageId).OnDelete(DeleteBehavior.Cascade);
            });

            modelBuilder.Entity<FacebookAutoReplySetting>(entity =>
            {
                entity.HasIndex(e => new { e.UserId, e.PageId }).IsUnique();
            });

            modelBuilder.Entity<FacebookCommentEvent>(entity =>
            {
                entity.HasIndex(e => e.Status);
                entity.HasIndex(e => new { e.UserId, e.PageId, e.ReceivedAt });
                entity.HasIndex(e => new { e.UserId, e.PageId, e.CommentId }).IsUnique();
            });

            modelBuilder.Entity<S3StorageSetting>(entity =>
            {
                entity.HasIndex(e => e.UserId).IsUnique();
            });

            modelBuilder.Entity<ApifySetting>(entity =>
            {
                entity.HasIndex(e => e.UserId).IsUnique();
            });

            modelBuilder.Entity<GeminiSetting>(entity =>
            {
                entity.HasIndex(e => e.UserId).IsUnique();
            });

            modelBuilder.Entity<RedNoteCaptionPrompt>(entity =>
            {
                entity.HasIndex(e => new { e.UserId, e.PageId }).IsUnique();
            });
        }
    }
}

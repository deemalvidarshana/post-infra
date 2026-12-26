using Smapi.API.Models;
using Microsoft.EntityFrameworkCore;

namespace Smapi.API.Data
{
    public class SmapiDbContext : DbContext
    {
        public SmapiDbContext(DbContextOptions<SmapiDbContext> options) : base(options)
        {
        }

        public DbSet<FacebookPage> FacebookPages { get; set; }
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

        protected override void OnModelCreating(ModelBuilder modelBuilder)
        {
            base.OnModelCreating(modelBuilder);
            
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
                entity.HasIndex(e => new { e.PageId, e.CommentId }).IsUnique();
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

using Smapi.API.Data;
using Smapi.API.Models;
using Microsoft.EntityFrameworkCore;

namespace Smapi.API.Services
{
    public interface IFacebookCommentReplyProcessor
    {
        Task ProcessQueuedAsync(int eventId, CancellationToken cancellationToken);

        Task<FacebookCommentEvent> PublishApprovedAsync(
            int eventId,
            string? overrideReply,
            CancellationToken cancellationToken);
    }

    public class FacebookCommentReplyProcessor : IFacebookCommentReplyProcessor
    {
        private readonly SmapiDbContext _context;
        private readonly IFacebookCommentReplyGenerator _replyGenerator;
        private readonly IFacebookCommentsPublisher _publisher;
        private readonly ILogger<FacebookCommentReplyProcessor> _logger;

        public FacebookCommentReplyProcessor(
            SmapiDbContext context,
            IFacebookCommentReplyGenerator replyGenerator,
            IFacebookCommentsPublisher publisher, ILogger<FacebookCommentReplyProcessor> logger)
        {
            _context = context;
            _replyGenerator = replyGenerator;
            _publisher = publisher;
            _logger = logger;
        }

        public async Task ProcessQueuedAsync(int eventId, CancellationToken cancellationToken)
        {
            var commentEvent = await _context.FacebookCommentEvents
                .FirstOrDefaultAsync(item => item.Id == eventId, cancellationToken);

            if (commentEvent is null || commentEvent.Status != FacebookCommentEventStatus.Queued)
            {
                return;
            }

            try
            {
                commentEvent.Status = FacebookCommentEventStatus.Processing;
                commentEvent.Attempts += 1;
                commentEvent.UpdatedAt = DateTime.UtcNow;
                await _context.SaveChangesAsync(cancellationToken);

                var context = await BuildContextAsync(commentEvent, cancellationToken);
                string? reply;
                if (string.IsNullOrWhiteSpace(commentEvent.CommentText))
                {
                    reply = await GetMediaReplyAsync(context, cancellationToken);
                    if (reply is null)
                    {
                        commentEvent.Status = FacebookCommentEventStatus.Skipped;
                        commentEvent.SkipReason = "Comment has no supported sticker or GIF attachment.";
                        commentEvent.UpdatedAt = DateTime.UtcNow;
                        commentEvent.ProcessedAt = commentEvent.UpdatedAt;
                        await _context.SaveChangesAsync(cancellationToken);
                        return;
                    }
                }
                else
                {
                    reply = await _replyGenerator.GenerateReplyAsync(context, cancellationToken);
                }

                commentEvent.GeneratedReply = reply;
                commentEvent.UpdatedAt = DateTime.UtcNow;

                if (context.Setting.Mode == FacebookAutoReplyMode.ManualApproval)
                {
                    commentEvent.Status = FacebookCommentEventStatus.PendingApproval;
                    commentEvent.ProcessedAt = DateTime.UtcNow;
                    await _context.SaveChangesAsync(cancellationToken);
                    return;
                }

                var replyId = await _publisher.ReplyToCommentAsync(
                    commentEvent.CommentId,
                    context.Page.AccessToken,
                    reply,
                    context.Setting.GraphApiVersion,
                    commentEvent.CommentAuthorId,
                    commentEvent.CommentAuthorName,
                    cancellationToken);

                commentEvent.ReplyCommentId = replyId;
                commentEvent.Status = FacebookCommentEventStatus.Replied;
                commentEvent.ProcessedAt = DateTime.UtcNow;
                commentEvent.UpdatedAt = DateTime.UtcNow;
                await _context.SaveChangesAsync(cancellationToken);
                await TryLikeAfterReplyAsync(context, replyId, cancellationToken);
            }
            catch (Exception ex)
            {
                commentEvent.Status = FacebookCommentEventStatus.Failed;
                commentEvent.ErrorMessage = TrimForLog(ex.Message);
                commentEvent.ProcessedAt = DateTime.UtcNow;
                commentEvent.UpdatedAt = DateTime.UtcNow;
                await _context.SaveChangesAsync(cancellationToken);
            }
        }

        public async Task<FacebookCommentEvent> PublishApprovedAsync(
            int eventId,
            string? overrideReply,
            CancellationToken cancellationToken)
        {
            var commentEvent = await _context.FacebookCommentEvents
                .FirstOrDefaultAsync(item => item.Id == eventId, cancellationToken)
                ?? throw new InvalidOperationException("Comment event was not found.");

            if (commentEvent.Status == FacebookCommentEventStatus.Replied)
            {
                return commentEvent;
            }

            var context = await BuildContextAsync(commentEvent, cancellationToken);
            var isMediaOnly = string.IsNullOrWhiteSpace(commentEvent.CommentText);
            var mediaReply = isMediaOnly
                ? await GetMediaReplyAsync(context, cancellationToken)
                    ?? throw new InvalidOperationException("Comment has no supported sticker or GIF attachment.")
                : null;
            var reply = FirstNonEmpty(overrideReply, commentEvent.GeneratedReply, mediaReply)
                ?? await _replyGenerator.GenerateReplyAsync(context, cancellationToken);

            var replyId = await _publisher.ReplyToCommentAsync(
                commentEvent.CommentId,
                context.Page.AccessToken,
                reply,
                context.Setting.GraphApiVersion,
                commentEvent.CommentAuthorId,
                commentEvent.CommentAuthorName,
                cancellationToken);

            commentEvent.GeneratedReply = reply;
            commentEvent.ReplyCommentId = replyId;
            commentEvent.Status = FacebookCommentEventStatus.Replied;
            commentEvent.ErrorMessage = null;
            commentEvent.SkipReason = null;
            commentEvent.ProcessedAt = DateTime.UtcNow;
            commentEvent.UpdatedAt = DateTime.UtcNow;
            await _context.SaveChangesAsync(cancellationToken);
            await TryLikeAfterReplyAsync(context, replyId, cancellationToken);

            return commentEvent;
        }

        private async Task TryLikeAfterReplyAsync(FacebookCommentReplyContext context, string? replyId,
            CancellationToken cancellationToken)
        {
            var item = context.Event;
            if (!context.Setting.AutoLikeAfterReply || string.IsNullOrWhiteSpace(replyId)
                || string.IsNullOrWhiteSpace(item.CommentAuthorId)
                || string.Equals(item.CommentAuthorId, context.Page.PageId, StringComparison.OrdinalIgnoreCase)
                || cancellationToken.IsCancellationRequested)
                return;

            try
            {
                if (!await _publisher.LikeCommentAsync(item.CommentId, context.Page.AccessToken,
                    context.Setting.GraphApiVersion, cancellationToken))
                    _logger.LogWarning("Facebook did not confirm Like for comment {CommentId}; the published reply is unchanged.", item.CommentId);
            }
            catch (Exception ex)
            {
                // The reply is already saved. A Like failure must not mark it failed or cause a duplicate reply.
                _logger.LogWarning("Facebook Like did not complete for comment {CommentId} ({ErrorType}); the published reply is unchanged.",
                    item.CommentId, ex.GetType().Name);
            }
        }

        private async Task<FacebookCommentReplyContext> BuildContextAsync(
            FacebookCommentEvent commentEvent,
            CancellationToken cancellationToken)
        {
            var page = await _context.FacebookPages
                .AsNoTracking()
                .OrderByDescending(item => item.ConnectedAt)
                .FirstOrDefaultAsync(
                    item => item.UserId == commentEvent.UserId && item.PageId == commentEvent.PageId,
                    cancellationToken)
                ?? await _context.FacebookPages
                    .AsNoTracking()
                    .OrderByDescending(item => item.ConnectedAt)
                    .FirstOrDefaultAsync(item => item.PageId == commentEvent.PageId, cancellationToken)
                ?? throw new InvalidOperationException("Connected Facebook Page was not found.");

            var setting = await _context.FacebookAutoReplySettings
                .AsNoTracking()
                .FirstOrDefaultAsync(
                    item => item.UserId == page.UserId && item.PageId == page.PageId,
                    cancellationToken)
                ?? throw new InvalidOperationException("Auto reply settings were not found for this page.");

            if (!setting.Enabled)
            {
                throw new InvalidOperationException("Auto reply is disabled for this page.");
            }

            if (string.IsNullOrWhiteSpace(page.AccessToken))
            {
                throw new InvalidOperationException("Facebook Page access token is missing.");
            }

            return new FacebookCommentReplyContext(page, setting, commentEvent);
        }

        private async Task<string?> GetMediaReplyAsync(FacebookCommentReplyContext context, CancellationToken cancellationToken)
        {
            var comment = context.Event;
            // Older skipped events are not requeued automatically, and own-Page events must never be replied to.
            if (!string.Equals(comment.Verb, "add", StringComparison.OrdinalIgnoreCase)
                || string.IsNullOrWhiteSpace(comment.CommentAuthorId)
                || string.Equals(comment.CommentAuthorId, context.Page.PageId, StringComparison.OrdinalIgnoreCase))
                return null;

            var kind = FacebookCommentMedia.FromPayload(comment.RawPayload);
            if (kind is null)
            {
                kind = await _publisher.GetReactionMediaKindAsync(comment.CommentId, context.Page.AccessToken,
                    context.Setting.GraphApiVersion, cancellationToken);
                if (kind is null) return null;
                comment.RawPayload = FacebookCommentMedia.SaveResolvedKind(comment.RawPayload, kind);
            }

            var language = context.Setting.Language ?? "";
            return language.StartsWith("fr", StringComparison.OrdinalIgnoreCase)
                || language.Contains("French", StringComparison.OrdinalIgnoreCase)
                ? "Merci pour la r\u00e9action ! \U0001f60a"
                : "Thanks for the reaction! \U0001f60a";
        }

        private static string? FirstNonEmpty(params string?[] values)
        {
            return values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim();
        }

        private static string TrimForLog(string value)
        {
            value = value.Trim();
            return value.Length <= 2000 ? value : value[..2000];
        }
    }
}

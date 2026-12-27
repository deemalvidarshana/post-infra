using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Smapi.API.Data;

#nullable disable

namespace Smapi.API.Migrations;

[DbContext(typeof(SmapiDbContext))]
[Migration("20261227043000_ScopeFacebookCommentIdentity")]
public sealed class ScopeFacebookCommentIdentity : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateIndex("IX_FacebookCommentEvents_UserId_PageId_CommentId",
            "FacebookCommentEvents", new[] { "UserId", "PageId", "CommentId" }, unique: true);
        migrationBuilder.DropIndex("IX_FacebookCommentEvents_PageId_CommentId", "FacebookCommentEvents");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // Fail without deleting data if records now exist for several accounts.
        migrationBuilder.CreateIndex("IX_FacebookCommentEvents_PageId_CommentId",
            "FacebookCommentEvents", new[] { "PageId", "CommentId" }, unique: true);
        migrationBuilder.DropIndex("IX_FacebookCommentEvents_UserId_PageId_CommentId", "FacebookCommentEvents");
    }
}

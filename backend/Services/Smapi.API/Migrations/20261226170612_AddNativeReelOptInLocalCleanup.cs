using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Smapi.API.Migrations
{
    /// <inheritdoc />
    public partial class AddNativeReelOptInLocalCleanup : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "AutoDeleteLocalCopy",
                table: "FacebookReelUploadJobs",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<DateTime>(
                name: "LocalCopyCleanupCheckAt",
                table: "FacebookReelUploadJobs",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LocalCopyCleanupFingerprint",
                table: "FacebookReelUploadJobs",
                type: "character varying(192)",
                maxLength: 192,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LocalCopyCleanupMessage",
                table: "FacebookReelUploadJobs",
                type: "character varying(512)",
                maxLength: 512,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LocalCopyCleanupStatus",
                table: "FacebookReelUploadJobs",
                type: "character varying(32)",
                maxLength: 32,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_FacebookReelUploadJobs_LocalCopyCleanupCheckAt",
                table: "FacebookReelUploadJobs",
                column: "LocalCopyCleanupCheckAt");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_FacebookReelUploadJobs_LocalCopyCleanupCheckAt",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "AutoDeleteLocalCopy",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "LocalCopyCleanupCheckAt",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "LocalCopyCleanupFingerprint",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "LocalCopyCleanupMessage",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "LocalCopyCleanupStatus",
                table: "FacebookReelUploadJobs");
        }
    }
}

using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Smapi.API.Migrations
{
    /// <inheritdoc />
    public partial class AddFacebookNativeReelScheduling : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "FacebookScheduleCheckAt",
                table: "FacebookReelUploadJobs",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "FacebookScheduleMessage",
                table: "FacebookReelUploadJobs",
                type: "character varying(512)",
                maxLength: 512,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "FacebookScheduleStatus",
                table: "FacebookReelUploadJobs",
                type: "character varying(32)",
                maxLength: 32,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_FacebookReelUploadJobs_FacebookScheduleStatus_FacebookSched~",
                table: "FacebookReelUploadJobs",
                columns: new[] { "FacebookScheduleStatus", "FacebookScheduleCheckAt" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_FacebookReelUploadJobs_FacebookScheduleStatus_FacebookSched~",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "FacebookScheduleCheckAt",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "FacebookScheduleMessage",
                table: "FacebookReelUploadJobs");

            migrationBuilder.DropColumn(
                name: "FacebookScheduleStatus",
                table: "FacebookReelUploadJobs");
        }
    }
}

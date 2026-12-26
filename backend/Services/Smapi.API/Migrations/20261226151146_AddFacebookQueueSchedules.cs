using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Smapi.API.Migrations
{
    /// <inheritdoc />
    public partial class AddFacebookQueueSchedules : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "FacebookQueueSchedules",
                columns: table => new
                {
                    FacebookPageId = table.Column<int>(type: "integer", nullable: false),
                    Platform = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    DailyPostCount = table.Column<int>(type: "integer", nullable: false),
                    StartAt = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    DailyTimes = table.Column<string[]>(type: "text[]", nullable: false),
                    TimezoneOffsetMinutes = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FacebookQueueSchedules", x => new { x.FacebookPageId, x.Platform });
                    table.ForeignKey(
                        name: "FK_FacebookQueueSchedules_FacebookPages_FacebookPageId",
                        column: x => x.FacebookPageId,
                        principalTable: "FacebookPages",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "FacebookQueueSchedules");
        }
    }
}

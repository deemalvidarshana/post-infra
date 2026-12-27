# Post-Infra tenant rollout

## Ownership

The Identity login ID is the account boundary. New accounts get a separate
namespace and a separate local video directory. Existing data stays in place and
is shown only to the one configured legacy account. Do not infer this account
from the public-facing operator name, a Facebook Page ID, or a guessed email.
Verify the existing Post-Infra login and resolve its immutable Identity row ID
using exact, read-only lookup before enabling the release.

## Enable in order

1. Check the current application, database migration head and Identity account.
   Preserve a managed database backup and existing images. Enumerate the distinct
   legacy resource owner values in SMAPI (not credentials), then set only those
   values as explicit aliases for that verified account.
2. Release the frontend's session forwarding and the Identity session endpoint
   first. Confirm an authorized session resolves and an absent session is denied.
   Do not publish credentials, application config or connection strings.
3. Roll out SMAPI initially with tenant isolation disabled. PostgreSQL creates one
   comment index scoped to ownership and drops the old index; it does not move,
   delete or republish Pages, jobs, schedules or videos. Validate the migration.
4. Set the following server-side SMAPI settings: TenantIsolation__Enabled=true,
   TenantIsolation__IdentityOrigin (trusted internal service origin),
   TenantIsolation__LegacyAccountId and TenantIsolation__LegacyOwnerIds__N.
   Recheck existing jobs and signed webhook configuration before opening access.
5. Verify through the live frontend with the confirmed owner and a disposable
   account: owner retains all existing Pages, files and schedules; disposable
   account sees only its own. Do not send or retry real social posts to test.
   Host-wide download backups are refused to tenant sessions; retain backups via
   administrator operations, not Settings. System metrics remain owner-only.

If a check fails, restore prior service configurations and containers before
opening tenant access. Avoid rolling back the index after accepting independent
events unless duplicate Page/comment IDs have been assessed. Keep all records.

## Local checks

- Run the two-account scope and web-gateway harness:
  dotnet run --project tests/SmapiLikeHarness/SmapiLikeHarness.csproj -- --tenant-scope-only
- Tested real Identity registration/login/session plus SMAPI on a disposable
  localhost PostgreSQL 16: separate Pages, queue access, provider settings,
  owner-only video reads, a clean new storage partition, and blocked global export.
- Frontend production build, .NET service builds and EF migration snapshot check
  passed. These local checks are not proof that production has been released.

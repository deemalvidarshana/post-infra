# Post-Infra accounts: isolation rollout

This branch is groundwork only. Do not deploy it as a complete isolation feature.
Identity validates the token and resolves the current account ID at GET /api/auth/session.
The SMAPI data context can bind queries to one verified account plus explicit
legacy owner IDs, but HTTP requests are not bound yet.

## Requirements before enabling tenant access

- Resolve every user-facing SMAPI request against a verified server-side session.
  Never choose an account from a Page ID, a query/body UserId, or an email claim.
  Preserve separately authenticated Meta webhooks; never let an ordinary request
  run with a worker's unrestricted context.
- Confirm the existing Post-Infra owner(s) and map legacy owner IDs explicitly.
  Reject duplicate ownership mappings; never let a new account claim old rows.
  Leave existing jobs, Facebook IDs, schedules, token references and media intact.
- Derive the write namespace server-side. Scope relationship IDs as well as record
  reads, including mutation by job or comment ID and the local media endpoint.
- Segregate local media directories and all listing/preview/download/delete paths.
  Host-wide backup exports must not be available to tenant logins. Scope provider
  settings and ensure background jobs select the right account configuration.
- Verify with two disposable users and mock external providers: separate pages,
  queue, comments, settings, storage and backup access; no cross-account reads
  or writes; complete one publish workflow per account without touching production.
  Test legacy schedules and a reversible deployment on a private staging database.

## Current development checks

- Both .NET services build.
- Run query translation checks across two accounts and the worker context:
  dotnet run --project tests/SmapiLikeHarness/SmapiLikeHarness.csproj -- --tenant-scope-only

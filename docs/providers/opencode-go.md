# OpenCode Go

> Reads account usage for OpenCode Go from OpenCode's usage API, using the sign-in the OpenCode CLI already stored. Falls back to estimating from local OpenCode history when the API is unavailable.

## Overview

- **Usage API:** `GET https://opencode.ai/zen/go/v1/usage`
- **Plan API:** `GET https://opencode.ai/console/api/go/status` (Console sign-in only)
- **Credential sources:** `~/.local/share/opencode/auth.json`, then the `credential` table in `~/.local/share/opencode/opencode.db`
- **Provider ID:** `opencode-go`
- **Usage scope:** account-wide (API); local observed spend only (fallback)

On Windows `~` is `%USERPROFILE%`, so the files live in `%USERPROFILE%\.local\share\opencode\`.

## Credentials

QuackQuota never writes or refreshes OpenCode's credentials; it only reads them.

1. `auth.json` (OpenCode 1.x): an `opencode-go` entry with a non-empty `key` (Go API key).
2. `opencode.db` → `credential` table (OpenCode 2.x, written by `opencode auth login`), active rows with `integration_id` of `opencode-go` (preferred) or `opencode`:
   - `type: "oauth"` → the OpenCode Console sign-in. Its `access` token is sent as `Authorization: Bearer …` and `metadata.orgID` as `x-opencode-org-id` (usage) / `x-org-id` (plan). When `metadata.server` names another Console server, that server's origin is used for both endpoints instead of `opencode.ai`.
   - a row with a `key` → used as an API key.

Every credential is tried in that order. A rejected old key does not stop a newer OpenCode 2.x sign-in from being used.

## Usage Response

```json
{ "usage": {
  "rolling": { "percent": 2,  "resetsAt": "…" },
  "weekly":  { "percent": 5,  "resetsAt": "…" },
  "monthly": { "percent": 42, "resetsAt": "…" }
} }
```

- `Session` ← `rolling` (5h). At `0%`, a reset exactly one period away is OpenCode's "not started" placeholder and is hidden.
- `Weekly` ← `weekly`, `Monthly` ← `monthly`.

The plan badge comes from the Go status `product`: `go` → Go, `go-plus` → Go Plus, `go-teams` → Go Teams. API-key sign-ins (and failed lookups) show `Go`.

## Errors

- `403` with `error.type = "EntitlementError"` → "No OpenCode Go subscription on this account."
- `401` → sign-in expired / API key invalid; run `opencode auth login` again.
- A plain `403` (firewall, proxy or other server-side block), network errors, other HTTP errors or an unexpected payload → fall back to local history if any, otherwise show the error.
- A `percent` that is missing, `null` or empty is malformed, not `0%`.

## Local History Fallback

Used when no credential is found or the API is unavailable. Reads OpenCode 1.x's `message` table (OpenCode 2.x no longer has it):

```sql
SELECT
  CAST(COALESCE(json_extract(data, '$.time.created'), time_created) AS INTEGER) AS createdMs,
  CAST(json_extract(data, '$.cost') AS REAL) AS cost
FROM message
WHERE json_valid(data)
  AND json_extract(data, '$.providerID') = 'opencode-go'
  AND json_extract(data, '$.role') = 'assistant'
  AND json_type(data, '$.cost') IN ('integer', 'real')
```

Bars show observed local spend as a percentage of the published Go limits (`5h` $12, `Weekly` $30, `Monthly` $60), clamped at `100%`:

- `5h`: rolling last 5 hours from now
- `Weekly`: UTC Monday `00:00` through the next UTC Monday `00:00`
- `Monthly`: anchored on the earliest local Go usage timestamp, or UTC calendar months if there is none

If history exists but its rows can't be read, the provider shows a grey `Status: No usage data` badge.

## Detection

The provider is hidden ("OpenCode Go not detected") when there is no credential and no local Go history.

# How to Capture Logs for a Bug Report

Use this when QuackQuota is not working and you need to share debug info.

- Audience: non-technical users
- Time: ~2 minutes
- Platform: Windows

## 1) Set log level to Debug

1. In the Windows system tray (by the clock), find the QuackQuota icon.
2. Right-click it.
3. Open `Debug Level`.
4. Select `Debug`.

If QuackQuota does not open at all, skip this step and continue.

## 2) Reproduce the issue once

1. Do the action that fails.
2. Wait for the failure to happen.
3. Stop after 1-2 attempts (enough data, less noise).

## 3) Open the log folder in File Explorer

1. Press `Win` + `R`.
2. Paste this path:

```text
%LOCALAPPDATA%\com.quack79.quackquota\logs
```

3. Press `Enter`.

Versions released before the QuackQuota rename logged to `%LOCALAPPDATA%\com.quack79.quotaquack\logs`, and versions before the QuotaQuack rename logged to `%LOCALAPPDATA%\com.mesomya.openusage\logs`.

## 4) Attach log files to your GitHub issue

1. Attach `QuackQuota.log`.
2. If you also see older rotated log files next to it, attach those too.
3. Drag the files directly into your issue/comment on GitHub.

## 5) Add this context in the same issue comment

Copy/paste and fill:

```text
What I expected:
What happened instead:
When it happened (local time + timezone):
Which provider was affected (Codex / Claude / Cursor / etc.):
QuackQuota version:
```

## Privacy note

Logs are redacted for common secrets, but still review before sharing in public.

## Optional: switch log level back

After sending logs, set `Debug Level` back to `Error`.

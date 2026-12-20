<p align="center">
  <img src="branding/quackquota-icon-512.png" alt="QuackQuota icon: a white duck inside a mint progress ring on a deep-green tile" width="128" height="128">
</p>

# QuackQuota

**Get your quotas in a row.** QuackQuota helps you keep track of your AI usage and limits at a glance, right from the Windows system tray, so you can spend less time checking allowances and more time getting things done.

[![Latest release](https://img.shields.io/github/v/release/quack79/quackquota?label=Download&color=2ea44f)](https://github.com/quack79/quackquota/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?logo=windows&logoColor=white)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-FFC131?logo=tauri&logoColor=white)](https://tauri.app)

> ### 🦆 An unofficial Windows fork of [OpenUsage](https://github.com/robinebers/openusage) by [Robin Ebers](https://github.com/robinebers)
>
> [**OpenUsage**](https://github.com/robinebers/openusage) is a macOS menu-bar app that tracks your AI coding‑subscription usage. **QuackQuota is an unofficial, community‑built fork of it for Windows** — it brings that app to the Windows **system tray**, keeping the UI, UX, and providers, and changing what is different between macOS and Windows.
>
> **The original design, the providers, the plugin system, and the idea are Robin Ebers' work** ([github.com/robinebers/openusage](https://github.com/robinebers/openusage)). QuackQuota is not affiliated with, endorsed by, or supported by the OpenUsage project. It uses its own name and logo, as the upstream [trademark policy](https://github.com/robinebers/openusage/blob/main/TRADEMARK.md) asks of forks.
>
> This fork was previously named "QuotaQuack", and before that "OpenUsage for Windows". See [Upgrading from QuotaQuack or OpenUsage for Windows](#upgrading-from-quotaquack-or-openusage-for-windows).

## ⬇ Download & install

[**Download the latest release**](https://github.com/quack79/quackquota/releases/latest) — Windows 10 / 11, 64‑bit.

1. Grab **`QuackQuota_x.y.z_x64-setup.exe`** from the [latest release](https://github.com/quack79/quackquota/releases/latest) and run it.
2. Windows SmartScreen may warn that the publisher is unverified (the installer isn't code‑signed) — click **More info → Run anyway**.
3. The app lands in your **system tray** (bottom‑right, by the clock — click the `^` to find it the first time, then drag it onto the taskbar to pin it).
4. Press **Ctrl + Shift + U** anywhere, or click the tray icon, to open the panel.

The app **auto‑updates** itself, and can **start on login** (Settings → *Start on login*). Windows 11 already has the WebView2 runtime it needs; on Windows 10 the installer pulls it in if it's missing.

### Upgrading from QuotaQuack or OpenUsage for Windows

QuackQuota has its own install folder and app ID `com.quack79.quackquota`. Installing QuackQuota — manually or through QuotaQuack's auto‑update — leaves your QuotaQuack install in place: it does not run QuotaQuack's uninstaller or remove its files or registry entries. It creates QuackQuota's Start Menu shortcut on a fresh install if missing, and during a QuotaQuack auto‑update only when it just removed a verified legacy Start Menu shortcut. It removes a QuotaQuack Start Menu or desktop shortcut only when that shortcut points at `quotaquack.exe`, and creates a QuackQuota desktop shortcut only if it removed a QuotaQuack desktop shortcut. The old app data folder `%APPDATA%\com.quack79.quotaquack` is left untouched for the first‑start migration: QuackQuota copies your old settings, provider order, cached usage and plugin data from it (or, if you never installed QuotaQuack, from `%APPDATA%\com.mesomya.openusage`) into its own folder, so nothing needs setting up again.

- If QuotaQuack is still installed, QuackQuota shows a one‑time note on startup with an **Open Installed apps** button (Windows *Settings → Apps*) so you can uninstall it yourself, and a **Dismiss** button to remember your choice.
- If *Start on login* was on in a migrated **QuotaQuack** install, QuackQuota registers and confirms its own start‑up entry first, then removes the old QuotaQuack start‑up entry. An **OpenUsage** start‑up entry is left alone, just like the OpenUsage install.
- A proxy config in `~/.quackquota/config.json` is preferred; if it does not exist, a pre-rename `~/.quotaquack/config.json` or `~/.openusage/config.json` is still read.
- Once QuackQuota works, you can delete the untouched `%APPDATA%\com.quack79.quotaquack` folder if you like.
- If you also had **OpenUsage** for Windows installed, it is left alone — uninstall **OpenUsage** from *Settings → Apps* and delete `%APPDATA%\com.mesomya.openusage` once you no longer need it.

## What it does

QuackQuota lives in your system tray and shows how much of your AI coding subscriptions you've used — progress bars, badges, and clear labels. No mental math required.

- **One glance.** All your AI tools in one panel.
- **Always up‑to‑date.** Refreshes automatically on a schedule you pick, even while the panel is closed.
- **Global shortcut.** Toggle the panel from anywhere with a customizable keyboard shortcut.
- **Lightweight.** Opens instantly, stays out of your way, starts with Windows if you want.
- **Plugin‑based.** New providers can be added without rebuilding the whole app.
- **[Local HTTP API](docs/local-http-api.md).** Other apps can read your usage from `127.0.0.1:6736`.
- **[Proxy support](docs/proxy.md).** Route provider requests through a SOCKS5 or HTTP proxy.

## Supported providers

- [**Claude**](docs/providers/claude.md) — session, weekly, extra usage, local token usage (ccusage)
- [**Codex**](docs/providers/codex.md) — session, weekly, reviews, credits, rate‑limit resets (count + expiry)
- [**Cursor**](docs/providers/cursor.md) — credits, total / auto / API usage, on‑demand, CLI auth
- [**Copilot**](docs/providers/copilot.md) — premium, chat, completions
- [**Z.ai**](docs/providers/zai.md) — session, weekly, web searches
- [**Devin**](docs/providers/devin.md) — weekly quota, extra usage
- [**Factory / Droid**](docs/providers/factory.md) — standard, premium tokens
- [**Grok**](docs/providers/grok.md) — credits used, plan, pay‑as‑you‑go cap
- [**Amp**](docs/providers/amp.md) — free tier, bonus, credits
- [**Antigravity**](docs/providers/antigravity.md) — all models
- [**JetBrains AI Assistant**](docs/providers/jetbrains-ai-assistant.md) — quota, remaining
- [**Kiro**](docs/providers/kiro.md) — credits, bonus credits, overages
- [**Kimi Code**](docs/providers/kimi.md) — session, weekly
- [**MiniMax**](docs/providers/minimax.md) — coding‑plan session
- [**OpenCode Go**](docs/providers/opencode-go.md) — 5h, weekly, monthly spend limits

- **OpenRouter** — account credits with a management key, or remaining key allowance with a regular key
- **CheaperInference** — available wallet balance, reserved funds, and auto-recharge state

OpenRouter and CheaperInference accept API keys on their provider pages and save them in the system credential store. See [API balance setup](docs/providers/api-balances.md). Other providers read the login saved by their app or CLI. Providers are plugins; see the [plugin docs](docs/plugins/) for how they work.

## What's different on Windows

Same Tauri (Rust + web UI) codebase as upstream; only the genuinely OS‑specific pieces were changed:

- **The panel** — macOS uses a native `NSPanel` under the menu bar. Windows has no equivalent, so it's a borderless, transparent, always‑on‑top window anchored above the tray icon (and **draggable** — grab the bar at the top). Same look and behavior.
- **Credential paths** — providers that read a tool's local login (Cursor, Devin, Antigravity, Kiro, …) now look in the Windows locations (`%APPDATA%`/`%LOCALAPPDATA%`) instead of the macOS ones.
- **SQLite reads** — providers that read a SQLite DB used the macOS `sqlite3` CLI; Windows has none, so reads use an embedded SQLite engine (no external binary on any platform).
- **Process / port discovery** — language‑server discovery uses PowerShell + `netstat` instead of `ps`/`lsof`.
- **Background refresh** — a Windows WebView2 window suspends its scripts while hidden, so a small **Rust background loop** re‑probes your enabled providers on your interval even when the panel is closed, keeping the cache, the local HTTP API, and the tray tooltip up to date.
- **Tray icon** — a full‑color tray icon with a live tooltip (hover to glance), and a **single‑instance guard** so a second launch just focuses the running one.
- **TLS** — uses the native OS TLS stack (SChannel) instead of bundling a C crypto library.
- **No telemetry** — the upstream's anonymous analytics were removed.
- **Antigravity sign‑in** — upstream embeds Google's Antigravity OAuth client credentials in the plugin. Those belong to a third party, so this public repo does not republish that secret; Antigravity sign‑in needs those two values supplied in a local build. Every other provider is unaffected.

App Nap handling, the macOS activation policy, and other macOS‑only code are compiled only on macOS, so they don't exist in the Windows build.

## Credits & acknowledgements

QuackQuota is an unofficial Windows fork of **[OpenUsage](https://github.com/robinebers/openusage)** by **[Robin Ebers](https://github.com/robinebers)**. The design, the provider integrations, the plugin system, and the entire concept come from the original macOS project — full credit and thanks to Robin and the upstream contributors.

"OpenUsage" and its logo are the upstream project's name and brand. They are used here only to say where QuackQuota comes from; QuackQuota has its own name and duck logo (see [BRANDING.md](BRANDING.md)). This is a personal/community build, shared as‑is — not officially affiliated with, endorsed by, or supported by the upstream project.

Some internal names still say `openusage` because they are part of the plugin API or of data that existing installs already have, for example the `globalThis.__openusage_plugin` plugin entry point and the `OpenUsage-copilot` credential name.

## License

[MIT](LICENSE). The original copyright notice is retained in [LICENSE](LICENSE) as the MIT license requires, alongside the copyright for the Windows‑port changes.

---

<details>
<summary><strong>🛠 Build from source (Windows)</strong></summary>

### Prerequisites

- **Rust** (stable, MSVC toolchain): install via [rustup](https://rustup.rs/), then `rustup default stable-x86_64-pc-windows-msvc`.
- **Visual Studio Build Tools** with the "Desktop development with C++" workload (the MSVC compiler/linker the Rust + SQLite/QuickJS C code need).
- **Node.js 20+** (ships `npm`).
- **WebView2 runtime** — preinstalled on Windows 11.

### Build & run

```powershell
npm install
npm run tauri dev          # run with hot-reloading
```

### Produce an installer

```powershell
npm run build:release      # NSIS installer under src-tauri/target/release/bundle/nsis/
```

### Tests

```powershell
npm test                                                   # frontend + plugin tests (vitest)
cargo test --manifest-path src-tauri/Cargo.toml -- --test-threads=1   # Rust tests
```

### Signed auto-update releases

Generate an updater key pair once and keep the private key secret:

```powershell
npm run tauri signer generate -- -w quackquota.key
```

Put the public key in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) and add the private key as the `TAURI_SIGNING_PRIVATE_KEY` GitHub Actions secret (plus `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). Pushing a `vX.Y.Z` tag then builds, signs, and publishes a release via `.github/workflows/publish.yml`.

</details>

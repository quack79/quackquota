# QuackQuota — Brand guidelines

**Get your quotas in a row.**

Version 1.0 · Proposed brand direction · December 2026

## 1. Brand identity

QuackQuota is a lightweight Windows desktop utility for monitoring AI service usage, remaining allowances and reset windows. It helps users understand their available capacity at a glance, without interrupting their workflow.

| Element | Standard |
|---|---|
| Product name | QuackQuota |
| Primary tagline | Get your quotas in a row. |
| Descriptive subtitle | AI usage monitoring for Windows |
| Repository slug | `quackquota` |
| Executable name | `QuackQuota.exe` |
| Mascot | Quacky (proposed) |

Always write the product name as **QuackQuota** in user-facing text. Use `quackquota` for lowercase technical identifiers where appropriate. Do not use Quack Quota, Quackquota or QUOTAQUACK as the standard display name.

## 2. Positioning and personality

**Promise:** Know what you have left, when your limits reset, and whether your usage is on pace.

**Audience:** Developers, AI power users and anyone managing multiple AI service allowances.

The brand is friendly, lightweight, practical and quietly playful. The duck gives the app personality; the interface should remain focused, accurate and unobtrusive. Avoid enterprise-dashboard jargon, exaggerated claims and excessive duck puns.

Suggested short description:

> QuackQuota brings your AI usage, remaining allowances and reset windows together in one convenient Windows desktop utility.

Suggested README introduction:

> **Get your quotas in a row.** QuackQuota helps you keep track of your AI usage and limits at a glance, so you can spend less time checking allowances and more time getting things done.

## 3. Visual identity

### Colour palette

| Token | Hex | Role |
|---|---|---|
| `brand-yellow` | `#FFD365` | Primary duck colour and brand accent |
| `brand-orange` | `#FF943D` | Duck bill and secondary accent |
| `brand-charcoal` | `#20242D` | Dark brand background and facial details |
| `brand-white` | `#FFFFFF` | Light foreground |
| `brand-muted` | `#AEB4C0` | Secondary text on dark surfaces |
| `status-healthy` | `#65CE96` | Healthy allowance |
| `status-warning` | `#FFD365` | Elevated usage |
| `status-critical` | `#F27676` | Near limit |
| `status-exhausted` | `#9199A5` | Confirmed exhausted allowance |

The yellow duck is the default brand mark; status colours are reserved for live usage indicators. Use charcoal text on yellow rather than white. Adapt backgrounds and foregrounds to the operating system theme. Validate contrast in the actual interface; do not rely on colour alone to communicate status.

### Typography

Use the native Windows UI font stack (Segoe UI Variable / Segoe UI with a system sans-serif fallback). Prefer semibold headings and regular body text. Use tabular numerals for percentages, reset countdowns and comparable usage values where supported. No custom typeface is required.

## 4. Logo and mascot

The primary logo concept is a simple side-profile yellow duck facing right, with an orange bill, a small charcoal eye and an integrated usage meter on its body. The meter uses three filled bars and one subdued bar, communicating capacity remaining. Keep the silhouette rounded, friendly and recognisable.

- Primary app icon: yellow duck on a rounded charcoal tile.
- Secondary mark: standalone duck silhouette on transparent background.
- Wordmark: QuackQuota in a clean semibold sans-serif.
- Small icon: simplified duck silhouette, omitting meter details where they become illegible.
- Leave at least 10% of the icon canvas as clear space around the mark; avoid clipping the bill or tail.
- Avoid gradients, tiny text, fine outlines and excessive detail in small icons.
- The meter in the static logo is illustrative, not a real usage reading.

The accompanying `branding/quotaquack-concept.svg` is a preliminary editable vector concept, not a final production icon.

## 5. Windows application and tray icons

Keep the installed application icon stable and use dynamic indicators only in the notification area. Ensure the duck remains identifiable at 16, 20, 24 and 32 pixels, in light and dark Windows themes and at common display scaling settings.

| State | Suggested colour | Meaning |
|---|---|---|
| Healthy | `#65CE96` | Allowance is comfortably available |
| Warning | `#FFD365` | Usage is elevated |
| Near limit | `#F27676` | Allowance is nearly exhausted |
| Exhausted | `#9199A5` | Allowance is confirmed exhausted |
| Unknown / stale | Theme-appropriate neutral | Usage cannot be determined reliably |

Thresholds and aggregation rules are deliberately unspecified: use the application's actual provider-specific usage model and configurable thresholds if supported. Unknown data must not be represented as exhausted or healthy. Differentiate unknown from exhausted with a shape, badge or other non-colour cue, and provide explicit state text in the tooltip or accessible label. Where multiple providers are monitored, make clear which provider or aggregate the tray status represents.

Suggested production assets:

- Editable master SVG, with a transparent standalone variant.
- Multi-resolution Windows `.ico` (16, 20, 24, 32, 48, 64, 128 and 256 px where supported).
- Transparent PNG exports for README, release and website use.
- Simplified light/dark tray variants, including status and unknown states.

Test actual raster exports at native size rather than judging only from enlarged artwork.

## 6. Voice and interface copy

Use direct, short and friendly language. Prioritise accurate usage information over jokes. Distinguish used percentage from remaining percentage, and a reset time from a countdown.

| Context | Suggested wording |
|---|---|
| Main tagline | Get your quotas in a row. |
| Manual refresh | Refresh usage (optional playful label: Quick Quack) |
| Healthy state | Plenty of allowance remaining. |
| Warning | You're approaching your usage limit. |
| Exhausted | Usage limit reached. |
| Reset | Resets in {duration} |
| Stale data | Usage data may be out of date. |
| Unavailable data | Couldn't retrieve usage. |

Example messages are illustrative, not a requirement to change existing UI strings. Keep technical errors and accessibility labels unambiguous. Do not promise unlimited usage, guaranteed availability or support for providers that are not implemented.

## 7. Repository integration and migration

Suggested layout (adapt to the existing project structure):

```text
BRANDING.md
branding/
  quotaquack-concept.svg
  # Future: production logos, tray assets and export specifications
```

When migrating from QuotaQuack or OpenUsage Windows, audit the following before shipping:

- README, screenshots, documentation, website, release notes and badges.
- Display name, window titles, tray tooltips, About dialog and notifications.
- Application icons, installer branding, executable metadata and package manifests.
- Repository URLs, issue templates, CI workflows, artifact names and update feeds.
- App identifiers, settings paths, credential storage, startup registrations and shortcuts.
- Third-party licences, attribution and upstream references; preserve required notices and accurate provenance.

Do not blindly rename persistent identifiers. Review compatibility with existing installations and auto-update channels, and migrate settings safely if identifiers change. Do not delete existing configuration or credentials during the rebrand.

## 8. Naming and legal status

QuackQuota is the selected creative name, not a legally cleared trademark. Preliminary searches shared during naming showed no obvious exact-match application or public GitHub repository; this does not establish availability or non-infringement. Domain availability is unverified.

Before public release, check relevant trademark registers (UK IPO, EUIPO and USPTO as appropriate), confusingly similar names, GitHub, app stores and domain registrations. Review the original project's licence and trademark requirements. Do not imply affiliation with upstream projects or AI service providers. Use provider names only as necessary to accurately identify supported services.

Potential domains to investigate: `quackquota.com`, `quackquota.app`, `quackquota.dev`.

## 9. Brand acceptance checklist

- [ ] Name and tagline consistent across user-facing surfaces.
- [ ] Original duck artwork refined and approved.
- [ ] Icons legible at small Windows tray sizes in both themes.
- [ ] Usage states distinguishable without colour alone.
- [ ] Branding does not interfere with updates, settings or credentials.
- [ ] Existing licence notices and attribution preserved.
- [ ] Naming, trademark and domain checks completed before release.

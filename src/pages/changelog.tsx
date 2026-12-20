import { openUrl } from "@tauri-apps/plugin-opener"
import { ChangelogMarkdown } from "@/components/changelog-markdown"
import { QqButton } from "@/components/qq/qq-button"
import { useChangelog, type Release } from "@/hooks/use-changelog"

export interface ChangelogPageProps {
  version: string
  onShowAbout: () => void
}

const NOTE_CLASS = "rounded-lg bg-qq-surface px-[10px] py-[9px] text-[12px]"
const RELEASES_URL = "https://github.com/quack79/quackquota/releases"

function formatPublishedDate(publishedAt: string | null): string | null {
  if (!publishedAt) return null
  const date = new Date(publishedAt)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date)
}

function ReleaseBody({ release }: { release: Release }) {
  const body = release.body?.trim() ?? ""
  return (
    <section className="grid gap-1.5">
      <h3 className="text-[15px] font-[670]">What's changed</h3>
      {body ? (
        <ChangelogMarkdown content={body} />
      ) : (
        <p className="text-[13px] text-qq-muted">No notes for this release.</p>
      )}
    </section>
  )
}

export function ChangelogPage({
  version,
  onShowAbout,
}: ChangelogPageProps): React.JSX.Element {
  const { releases, loading, error } = useChangelog(version)
  const release = releases[0] ?? null

  let content: React.ReactNode
  if (loading) {
    content = (
      <p role="status" className="text-[12px] text-qq-muted">
        Loading release notes…
      </p>
    )
  } else if (error) {
    content = (
      <div role="alert" className={NOTE_CLASS}>
        <strong className="font-semibold">Couldn't load release notes</strong>
        <p className="mt-0.5 text-qq-muted">{error}</p>
        <p className="mt-0.5 text-[11px] text-qq-muted">
          Check your connection and try again from the release archive.
        </p>
      </div>
    )
  } else if (!release) {
    content = (
      <div className={NOTE_CLASS}>
        <strong className="font-semibold">
          QuackQuota {version.replace(/^v/i, "")}
        </strong>
        <br />
        No release notes published for this version yet.
      </div>
    )
  } else {
    const displayVersion = release.tag_name.replace(/^v/i, "")
    const published = formatPublishedDate(release.published_at)
    const rawName = release.name?.trim() ?? ""
    const repeatsVersion =
      rawName === displayVersion ||
      rawName === `v${displayVersion}` ||
      rawName === `QuackQuota ${displayVersion}` ||
      rawName === `QuackQuota v${displayVersion}`
    const subtitle = repeatsVersion
      ? published ?? "Release notes"
      : [rawName || "Release notes", published].filter(Boolean).join(" · ")
    content = (
      <>
        <div className={NOTE_CLASS}>
          <strong className="font-semibold">
            QuackQuota {displayVersion}
          </strong>
          <br />
          {subtitle}
        </div>
        <ReleaseBody release={release} />
      </>
    )
  }

  return (
    <div className="grid gap-3 px-4 py-3">
      {content}
      <div className="flex flex-wrap items-center gap-2">
        <QqButton variant="dim" onClick={onShowAbout}>
          About
        </QqButton>
        <button
          type="button"
          onClick={() => openUrl(RELEASES_URL).catch(console.error)}
          className="text-[13px] text-qq-green underline underline-offset-[3px]"
        >
          Release archive
        </button>
      </div>
    </div>
  )
}

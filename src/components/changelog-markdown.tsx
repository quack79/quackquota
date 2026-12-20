import { openUrl } from "@tauri-apps/plugin-opener"

const LINK_CLASS =
  "text-qq-soon underline underline-offset-2 transition-opacity hover:opacity-80"

const PATTERNS = [
  // Markdown links: [label](url)
  { type: "link", regex: /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g },
  // Plain URLs: https://...
  { type: "url", regex: /(https?:\/\/[^\s<>]*[^\s<>.,:;!'")\]])/g },
  // Bolds: **text** or __text__
  { type: "bold", regex: /(\*\*|__)(.*?)\1/g },
  // Italics: *text* or _text_
  { type: "italic", regex: /(\*|_)(.*?)\1/g },
  // PR/Issue numbers: #123
  { type: "pr", regex: /(#\d+)/g },
  // Usernames: @user
  { type: "user", regex: /(@[\w-]+)/g },
  // Commit hashes: 7 chars hex
  { type: "commit", regex: /\b([a-f0-9]{7})\b/g },
] as const

type Part = { type: string; content: string; url?: string }

function parseText(text: string): Part[] {
  let parts: Part[] = [{ type: "text", content: text }]

  PATTERNS.forEach((pattern) => {
    const newParts: Part[] = []
    parts.forEach((part) => {
      if (part.type !== "text") {
        newParts.push(part)
        return
      }

      let lastIndex = 0
      let match: RegExpExecArray | null
      const regex = new RegExp(pattern.regex)

      while ((match = regex.exec(part.content)) !== null) {
        if (match.index > lastIndex) {
          newParts.push({
            type: "text",
            content: part.content.slice(lastIndex, match.index),
          })
        }

        if (pattern.type === "link") {
          newParts.push({ type: "link", content: match[1], url: match[2] })
        } else if (pattern.type === "bold") {
          newParts.push({ type: "bold", content: match[2] })
        } else if (pattern.type === "italic") {
          newParts.push({ type: "italic", content: match[2] })
        } else if (pattern.type === "pr") {
          newParts.push({ type: "pr", content: match[1] })
        } else if (pattern.type === "user") {
          newParts.push({ type: "user", content: match[1] })
        } else if (pattern.type === "commit") {
          if (match[1].length === 7) {
            newParts.push({ type: "commit", content: match[1] })
          } else {
            newParts.push({ type: "text", content: match[1] })
          }
        } else if (pattern.type === "url") {
          newParts.push({ type: "link", content: match[1], url: match[1] })
        }

        lastIndex = regex.lastIndex
      }

      if (lastIndex < part.content.length) {
        newParts.push({ type: "text", content: part.content.slice(lastIndex) })
      }
    })
    parts = newParts
  })

  return parts
}

function renderText(text: string): React.ReactNode {
  return parseText(text).map((part, i) => {
    if (part.type === "link") {
      return (
        <button
          key={i}
          type="button"
          onClick={() => openUrl(part.url!).catch(console.error)}
          className={LINK_CLASS}
        >
          {part.content}
        </button>
      )
    }
    if (part.type === "bold") {
      return (
        <strong key={i} className="font-bold text-qq-ink">
          {renderText(part.content)}
        </strong>
      )
    }
    if (part.type === "italic") {
      return (
        <em key={i} className="italic text-qq-ink/90">
          {renderText(part.content)}
        </em>
      )
    }
    if (part.type === "pr") {
      return (
        <button
          key={i}
          type="button"
          onClick={() =>
            openUrl(
              `https://github.com/quack79/quackquota/pull/${part.content.slice(1)}`
            ).catch(console.error)
          }
          className={LINK_CLASS}
        >
          {part.content}
        </button>
      )
    }
    if (part.type === "user") {
      return (
        <button
          key={i}
          type="button"
          onClick={() =>
            openUrl(`https://github.com/${part.content.slice(1)}`).catch(
              console.error
            )
          }
          className={LINK_CLASS}
        >
          {part.content}
        </button>
      )
    }
    if (part.type === "commit") {
      return (
        <button
          key={i}
          type="button"
          onClick={() =>
            openUrl(
              `https://github.com/quack79/quackquota/commit/${part.content}`
            ).catch(console.error)
          }
          className={`${LINK_CLASS} font-mono`}
        >
          {part.content}
        </button>
      )
    }
    return <span key={i}>{part.content}</span>
  })
}

export function ChangelogMarkdown({ content }: { content: string }) {
  const lines = content.split("\n")
  return (
    <div className="space-y-1.5 break-words">
      {lines.map((line, i) => {
        const trimmed = line.trim()
        if (trimmed === "---" || trimmed === "***" || trimmed === "--") {
          return <hr key={i} className="my-3 border-t border-qq-line" />
        }
        if (trimmed.startsWith("###")) {
          return (
            <h4
              key={i}
              className="mb-1 mt-3 text-[14px] font-bold text-qq-ink"
            >
              {renderText(trimmed.replace(/^###\s*/, ""))}
            </h4>
          )
        }
        if (trimmed.startsWith("##")) {
          return (
            <h3
              key={i}
              className="mb-1.5 mt-4 text-[15px] font-bold text-qq-ink"
            >
              {renderText(trimmed.replace(/^##\s*/, ""))}
            </h3>
          )
        }
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          return (
            <div key={i} className="flex gap-2 pl-1 text-[13px] leading-relaxed">
              <span
                aria-hidden="true"
                className="mt-[7px] h-[5px] w-[5px] shrink-0 rounded-full bg-qq-muted"
              />
              <span className="flex-1 text-qq-ink/90">
                {renderText(trimmed.replace(/^[-*]\s*/, ""))}
              </span>
            </div>
          )
        }
        if (!trimmed) return <div key={i} className="h-1" />
        return (
          <p key={i} className="text-[13px] leading-relaxed text-qq-ink/90">
            {renderText(line)}
          </p>
        )
      })}
    </div>
  )
}

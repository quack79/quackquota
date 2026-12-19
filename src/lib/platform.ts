/**
 * True when the app is running on Windows (WebView2). Used to swap macOS-isms
 * — "Cmd"/"Opt" modifiers, "menu bar" wording — for the Windows equivalents
 * ("Ctrl"/"Alt", "system tray"). Computed once from the user agent.
 */
export const isWindows =
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)

/**
 * True when the app is running on macOS. Matches desktop Safari/WebKit user
 * agents only (not iPhone/iPad, which use "iPhone"/"iPad" without "Mac OS X").
 */
export const isMac =
  typeof navigator !== "undefined" &&
  /Macintosh|Mac OS X/i.test(navigator.userAgent)

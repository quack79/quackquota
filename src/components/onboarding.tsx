import { useId, useState } from "react"
import type { SettingsPluginState } from "@/hooks/app/use-settings-plugin-list"
import { BrandMark } from "@/components/qq/brand-mark"
import { ProviderBrand } from "@/components/qq/provider-brand"
import { QqButton } from "@/components/qq/qq-button"
import { QqCheckbox } from "@/components/qq/qq-controls"
import { isWindows } from "@/lib/platform"

export interface OnboardingProps {
  plugins: SettingsPluginState[]
  onSetEnabled: (enabledIds: string[]) => void
}

type Step = "landing" | "choose"

export function Onboarding({ plugins, onSetEnabled }: OnboardingProps) {
  const [step, setStep] = useState<Step>("landing")
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(plugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.id))
  )
  const idPrefix = useId()

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function handleContinue() {
    onSetEnabled(plugins.filter((plugin) => selected.has(plugin.id)).map((plugin) => plugin.id))
  }

  if (step === "landing") {
    return (
      <div className="grid w-full place-items-start gap-3 px-[18px] py-5">
        <BrandMark size={57} />
        <h3 className="text-[21px] font-[670] leading-[1.17] tracking-[-0.025em]">
          Get your quotas in a row.
        </h3>
        <p className="max-w-[38ch] text-[13px] text-qq-muted">
          Choose the AI tools you use. QuackQuota reads usage from supported sign-ins and shows it in{" "}
          {isWindows ? "the Windows tray" : "the menu bar"}.
        </p>
        <QqButton variant="primary" onClick={() => setStep("choose")}>
          Choose providers
        </QqButton>
        <p className="max-w-[38ch] text-[13px] text-qq-muted">
          Open the panel anytime with {isWindows ? "Ctrl" : "Cmd"} + Shift + U.
        </p>
      </div>
    )
  }

  return (
    <div className="grid w-full place-items-start gap-3 px-[18px] py-5">
      <h3 className="text-[21px] font-[670] leading-[1.17] tracking-[-0.025em]">Choose providers</h3>
      <p className="max-w-[38ch] text-[13px] text-qq-muted">
        Start with tools you're already signed in to. You can add more from Settings.
      </p>
      <div className="w-full border-t border-qq-line">
        {plugins.map((plugin) => {
          const inputId = `${idPrefix}-provider-${plugin.id}`
          return (
            <label
              key={plugin.id}
              htmlFor={inputId}
              className="flex cursor-pointer items-center gap-2 border-b border-qq-line py-2 text-[13px] font-[640] text-qq-ink"
            >
              <ProviderBrand iconUrl={plugin.iconUrl} brandColor={plugin.brandColor} />
              <span>{plugin.name}</span>
              <QqCheckbox
                id={inputId}
                className="ml-auto"
                checked={selected.has(plugin.id)}
                onChange={(event) => toggle(plugin.id, event.target.checked)}
              />
            </label>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <QqButton variant="primary" disabled={selected.size === 0} onClick={handleContinue}>
          Continue
        </QqButton>
        <QqButton variant="dim" onClick={() => setStep("landing")}>
          Back
        </QqButton>
      </div>
    </div>
  )
}

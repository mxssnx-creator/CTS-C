"use client"
import { Check } from "lucide-react"

export function MultiChoice({ title, description, values, selected, onChange, format, optional = false }: {
  title: string; description: string; values: readonly (string | number)[]; selected: (string | number)[];
  onChange: (values: (string | number)[]) => void; format?: (value: string | number) => string; optional?: boolean
}) {
  const toggle = (value: string | number) => {
    if (selected.includes(value)) { if (optional || selected.length > 1) onChange(selected.filter(item => item !== value)) }
    else onChange(values.filter(item => item === value || selected.includes(item)))
  }
  return (
    <fieldset className="space-y-3">
      <legend className="flex w-full flex-wrap items-center justify-between gap-2 text-sm font-semibold">
        <span>{title}</span>
        <button type="button" className="text-xs text-[var(--terminal-blue)] hover:underline disabled:opacity-40" disabled={selected.length === values.length} onClick={() => onChange([...values])}>Select all</button>
      </legend>
      <p className="terminal-muted text-xs leading-relaxed">{description}</p>
      <div className="flex flex-wrap gap-2">
        {values.map(value => {
          const active = selected.includes(value)
          return <button key={value} type="button" aria-pressed={active} onClick={() => toggle(value)} className={`rounded-lg border px-3 py-2 font-mono text-xs transition-colors ${active ? "border-cyan-400/40 bg-cyan-400/10 text-[var(--terminal-blue)]" : "border-[var(--terminal-border)] terminal-muted hover:border-[var(--terminal-accent)]"}`}>
            {active && <Check className="mr-1.5 inline h-3 w-3" />}{format ? format(value) : value}
          </button>
        })}
      </div>
    </fieldset>
  )
}

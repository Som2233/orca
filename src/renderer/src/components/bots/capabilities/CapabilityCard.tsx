import React from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { BotCapabilitySource } from '../../../../../shared/bot-capabilities/bot-capabilities-types'

export type CapabilityStatusTone = 'healthy' | 'warning' | 'error' | 'muted'

export function CapabilitySourceBadge({
  source
}: {
  source: BotCapabilitySource
}): React.JSX.Element {
  const t = useTranslate()
  switch (source) {
    case 'bot-mounted':
      return (
        <Badge variant="success" className="shrink-0">
          {t('botCapabilities.source.botMounted', 'Mounted')}
        </Badge>
      )
    case 'global-passive':
      return (
        <Badge variant="compactWarning" className="shrink-0">
          {t('botCapabilities.source.globalPassive', 'Global passive')}
        </Badge>
      )
    case 'runtime-inherited':
      return (
        <Badge variant="compactMuted" className="shrink-0">
          {t('botCapabilities.source.runtimeInherited', 'Inherited')}
        </Badge>
      )
    case 'builtin':
      return (
        <Badge variant="compactSubtle" className="shrink-0">
          {t('botCapabilities.source.builtin', 'Built-in')}
        </Badge>
      )
  }
}

function StatusDot({ tone }: { tone: CapabilityStatusTone }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        tone === 'healthy' && 'bg-status-success',
        tone === 'warning' && 'bg-status-warning',
        tone === 'error' && 'bg-destructive',
        tone === 'muted' && 'bg-muted-foreground/40'
      )}
    />
  )
}

export function CollapsibleCapabilitySection({
  title,
  count,
  open,
  onToggle,
  children
}: {
  title: string
  count?: number
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {title}
        </span>
        {count !== undefined ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('botCapabilities.section.itemCount', '{{count}} items', {
              count,
              defaultValue_one: '{{count}} item'
            })}
          </span>
        ) : null}
      </button>
      {open ? children : null}
    </section>
  )
}

export function CapabilityCard({
  icon,
  name,
  summary,
  source,
  statusTone,
  onClick
}: {
  icon: React.ReactNode
  name: string
  summary: string
  source: BotCapabilitySource
  statusTone: CapabilityStatusTone
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex w-full min-w-0 items-center gap-1.5">
        <span className="flex shrink-0 items-center text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {name}
        </span>
        <StatusDot tone={statusTone} />
        <CapabilitySourceBadge source={source} />
      </div>
      <div className="w-full min-w-0 truncate pl-5 text-xs text-muted-foreground">{summary}</div>
    </button>
  )
}

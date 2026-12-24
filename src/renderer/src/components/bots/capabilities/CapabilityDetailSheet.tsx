import React, { useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, Trash2 } from 'lucide-react'
import type {
  BotCapabilitiesSkillDetail,
  BotCapabilityCliEntry,
  BotCapabilitySkillEntry,
  BotCapabilitySource
} from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import { CapabilitySourceBadge } from './CapabilityCard'
import { CapabilitySkillDetailBody } from './CapabilitySkillDetailBody'
import type { BotCapabilityMcpItem } from './bot-capabilities-mcp-items'

export type SelectedCapabilityItem =
  | { kind: 'mcp'; item: BotCapabilityMcpItem }
  | { kind: 'cli'; item: BotCapabilityCliEntry }
  | { kind: 'skill'; item: BotCapabilitySkillEntry }

function SourceExplanation({
  source,
  detail
}: {
  source: BotCapabilitySource
  detail?: string
}): React.JSX.Element {
  const t = useTranslate()
  let text: string
  switch (source) {
    case 'bot-mounted':
      text = t(
        'botCapabilities.origin.botMounted',
        'Mounted specifically for this bot. Removing it affects only this bot.'
      )
      break
    case 'global-passive':
      text = t(
        'botCapabilities.origin.globalPassive',
        'Passively injected from global or host configuration. Read-only in this audit view.'
      )
      break
    case 'runtime-inherited':
      text = t(
        'botCapabilities.origin.runtimeInherited',
        'Inherited from the agent runtime’s native configuration. Read-only here.'
      )
      break
    case 'builtin':
      text = t(
        'botCapabilities.origin.builtin',
        'Built-in capability shipped by Orca or the agent runtime. Read-only.'
      )
      break
  }
  return (
    <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <p>{text}</p>
      {detail ? <p className="mt-1 font-mono text-2xs text-foreground/80">{detail}</p> : null}
    </div>
  )
}

export function CapabilityDetailSheet({
  selected,
  restrictedView,
  offline,
  probingCommand,
  removingKey,
  savingSummary,
  onClose,
  onProbeCli,
  onRemoveMcp,
  onRemoveCli,
  onRemoveSkill,
  onSaveSkillSummary,
  onClearSkillSummary,
  loadSkillDetail
}: {
  selected: SelectedCapabilityItem | null
  restrictedView: boolean
  offline: boolean
  probingCommand: string | null
  removingKey: string | null
  savingSummary: boolean
  onClose: () => void
  onProbeCli: (command: string) => Promise<unknown>
  onRemoveMcp: (name: string) => Promise<boolean>
  onRemoveCli: (command: string) => Promise<boolean>
  onRemoveSkill: (folderName: string) => Promise<boolean>
  onSaveSkillSummary: (key: string, summary: string) => Promise<boolean>
  onClearSkillSummary: (keys: readonly string[]) => Promise<boolean>
  loadSkillDetail: (id: string) => Promise<BotCapabilitiesSkillDetail | null>
}): React.JSX.Element {
  const t = useTranslate()
  const [skillDetail, setSkillDetail] = useState<BotCapabilitiesSkillDetail | null>(null)
  const [loadingSkillDetail, setLoadingSkillDetail] = useState(false)
  const activeSkillIdRef = useRef<string | null>(null)

  const selectedSkillId = selected?.kind === 'skill' ? selected.item.id : null

  useEffect(() => {
    activeSkillIdRef.current = selectedSkillId
    if (!selectedSkillId) {
      setSkillDetail(null)
      setLoadingSkillDetail(false)
      return () => {
        activeSkillIdRef.current = null
      }
    }
    let active = true
    setLoadingSkillDetail(true)
    setSkillDetail(null)
    void loadSkillDetail(selectedSkillId).then((detail) => {
      if (!active || activeSkillIdRef.current !== selectedSkillId) {
        return
      }
      setSkillDetail(detail)
      setLoadingSkillDetail(false)
    })
    return () => {
      active = false
      activeSkillIdRef.current = null
    }
  }, [loadSkillDetail, selectedSkillId])

  const actionsDisabled = restrictedView || offline

  const handleSaveSkillSummary = async (key: string, summary: string): Promise<boolean> => {
    const targetSkillId = selectedSkillId
    const ok = await onSaveSkillSummary(key, summary)
    if (ok && targetSkillId && activeSkillIdRef.current === targetSkillId) {
      const refreshed = await loadSkillDetail(targetSkillId)
      if (refreshed && activeSkillIdRef.current === targetSkillId) {
        setSkillDetail(refreshed)
      }
    }
    return ok
  }

  const handleClearSkillSummary = async (keys: readonly string[]): Promise<boolean> => {
    const targetSkillId = selectedSkillId
    const ok = await onClearSkillSummary(keys)
    if (ok && targetSkillId && activeSkillIdRef.current === targetSkillId) {
      const refreshed = await loadSkillDetail(targetSkillId)
      if (refreshed && activeSkillIdRef.current === targetSkillId) {
        setSkillDetail(refreshed)
      }
    }
    return ok
  }

  return (
    <Sheet open={selected !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full max-w-[420px]">
        {selected ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="border-b border-border pr-8">
              <SheetHeader>
                <div className="flex min-w-0 items-center gap-2">
                  <SheetTitle>
                    <span className="block truncate text-sm">
                      {selected.kind === 'cli' ? selected.item.label : selected.item.name}
                    </span>
                  </SheetTitle>
                  <CapabilitySourceBadge source={selected.item.source} />
                </div>
                <SheetDescription>
                  <span className="block truncate text-xs">
                    {selected.kind === 'mcp'
                      ? t(
                          'botCapabilities.detail.mcpSubtitle',
                          'MCP service configuration and status'
                        )
                      : selected.kind === 'cli'
                        ? selected.item.command
                        : selected.item.displayPath}
                  </span>
                </SheetDescription>
              </SheetHeader>
            </div>

            <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 text-xs">
              {selected.kind === 'mcp' ? (
                <>
                  <SourceExplanation
                    source={selected.item.source}
                    detail={
                      selected.item.origin === 'host-mcp'
                        ? t('botCapabilities.mcp.hostListSource', 'Orca Host MCP list')
                        : selected.item.origin === 'agent-inherited'
                          ? t('botCapabilities.mcp.agentNativeSource', 'Agent native config')
                          : undefined
                    }
                  />
                  <div className="flex flex-col gap-1">
                    <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                      {t('botCapabilities.detail.transport', 'Transport')}
                    </span>
                    <span className="font-mono text-foreground">
                      {selected.item.transport === 'unknown'
                        ? t('botCapabilities.detail.transportUnknown', 'Unknown')
                        : selected.item.transport}
                    </span>
                  </div>
                  {selected.item.detail ? (
                    <div className="flex flex-col gap-1">
                      <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('botCapabilities.detail.endpoint', 'Endpoint / Command')}
                      </span>
                      <pre className="rounded-md border border-border bg-muted/30 p-2 font-mono text-2xs break-all whitespace-pre-wrap text-foreground">
                        {selected.item.detail}
                      </pre>
                    </div>
                  ) : null}
                  {selected.item.problemText ? (
                    <div className="rounded-md border border-status-warning-border bg-status-warning-background p-2 text-status-warning-text">
                      <span className="font-medium">
                        {t('botCapabilities.detail.problemLabel', 'Status issue')}:{' '}
                      </span>
                      <span>{selected.item.problemText}</span>
                    </div>
                  ) : null}
                  {selected.item.removable && !actionsDisabled ? (
                    <div className="pt-2">
                      <Button
                        type="button"
                        variant="destructive"
                        size="xs"
                        disabled={removingKey === `mcp:${selected.item.name}`}
                        onClick={async () => {
                          const removed = await onRemoveMcp(selected.item.name)
                          if (removed) {
                            onClose()
                          }
                        }}
                      >
                        <Trash2 />
                        {t('botCapabilities.actions.removeFromBot', 'Remove from this bot')}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : null}

              {selected.kind === 'cli' ? (
                <>
                  <SourceExplanation source={selected.item.source} />
                  <div className="flex flex-col gap-1">
                    <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                      {t('botCapabilities.detail.command', 'Command')}
                    </span>
                    <span className="font-mono text-foreground">{selected.item.command}</span>
                  </div>
                  {selected.item.description ? (
                    <div className="flex flex-col gap-1">
                      <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('botCapabilities.detail.description', 'Description')}
                      </span>
                      <p className="text-foreground">{selected.item.description}</p>
                    </div>
                  ) : null}
                  <div className="flex flex-col gap-1">
                    <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                      {t('botCapabilities.detail.resolvedPath', 'Resolved path')}
                    </span>
                    <span className="font-mono break-all text-foreground">
                      {selected.item.resolvedPath ??
                        t('botCapabilities.cli.notFoundOnPath', 'Not found on PATH')}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5 rounded-md border border-border p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('botCapabilities.detail.version', 'Version')}
                      </span>
                      {!actionsDisabled && selected.item.registered ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={probingCommand === selected.item.command}
                          onClick={() => void onProbeCli(selected.item.command)}
                        >
                          {probingCommand === selected.item.command ? (
                            <Loader2 className="animate-spin" />
                          ) : (
                            <RefreshCw />
                          )}
                          {t('botCapabilities.actions.checkVersion', 'Check version')}
                        </Button>
                      ) : null}
                    </div>
                    <span className="font-mono text-2xs text-foreground">
                      {selected.item.version ??
                        selected.item.versionProbeError ??
                        t('botCapabilities.cli.versionNotChecked', 'Not checked yet')}
                    </span>
                  </div>
                  {selected.item.removable && !actionsDisabled ? (
                    <div className="pt-2">
                      <Button
                        type="button"
                        variant="destructive"
                        size="xs"
                        disabled={removingKey === `cli:${selected.item.command}`}
                        onClick={async () => {
                          const removed = await onRemoveCli(selected.item.command)
                          if (removed) {
                            onClose()
                          }
                        }}
                      >
                        <Trash2 />
                        {t('botCapabilities.actions.removeFromBot', 'Remove from this bot')}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : null}

              {selected.kind === 'skill' ? (
                <>
                  <SourceExplanation
                    source={selected.item.source}
                    detail={selected.item.providerLabel}
                  />
                  <CapabilitySkillDetailBody
                    skill={selected.item}
                    skillDetail={skillDetail}
                    loadingSkillDetail={loadingSkillDetail}
                    restrictedView={restrictedView}
                    offline={offline}
                    actionsDisabled={actionsDisabled}
                    removingKey={removingKey}
                    savingSummary={savingSummary}
                    onSaveSummary={handleSaveSkillSummary}
                    onClearSummary={handleClearSkillSummary}
                    onRemoveSkill={onRemoveSkill}
                    onClose={onClose}
                  />
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

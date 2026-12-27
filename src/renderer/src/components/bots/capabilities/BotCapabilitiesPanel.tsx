import React, { useMemo, useState } from 'react'
import { Plug, RefreshCw, Search, Sparkles, Terminal } from 'lucide-react'
import type { Bot } from '#shared/bot-types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BotConnectorsSection } from '../../settings/bots/BotConnectorsSection'
import { BotCapabilityBundle4DSection } from './BotCapabilityBundle4DSection'
import { CapabilityCard, CollapsibleCapabilitySection } from './CapabilityCard'
import { CapabilityDetailSheet, type SelectedCapabilityItem } from './CapabilityDetailSheet'
import { useBotCapabilitiesData } from './use-bot-capabilities-data'

type CapabilityFilter = 'all' | 'connectors' | 'mcp' | 'cli' | 'skills'

export function BotCapabilitiesPanel({
  bot,
  offline = false,
  readOnly = false,
  isSharedBot = false
}: {
  bot: Bot
  offline?: boolean
  readOnly?: boolean
  isSharedBot?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const restrictedView = readOnly || isSharedBot
  const [filter, setFilter] = useState<CapabilityFilter>('all')
  const [search, setSearch] = useState('')
  const [showBuiltins, setShowBuiltins] = useState(false)
  const [selected, setSelected] = useState<SelectedCapabilityItem | null>(null)
  const [sectionOverrides, setSectionOverrides] = useState<Partial<Record<string, boolean>>>({})

  const data = useBotCapabilitiesData({
    bot,
    readOnly,
    isSharedBot,
    includeBuiltins: showBuiltins
  })

  const query = search.trim().toLowerCase()

  const filteredMcp = useMemo(() => {
    if (!query) {
      return data.mcpItems
    }
    return data.mcpItems.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.summary.toLowerCase().includes(query) ||
        (item.detail?.toLowerCase().includes(query) ?? false)
    )
  }, [data.mcpItems, query])

  const filteredCli = useMemo(() => {
    if (restrictedView) {
      return []
    }
    if (!query) {
      return data.cliEntries
    }
    return data.cliEntries.filter(
      (entry) =>
        entry.command.toLowerCase().includes(query) ||
        entry.label.toLowerCase().includes(query) ||
        entry.description.toLowerCase().includes(query)
    )
  }, [data.cliEntries, query, restrictedView])

  const combinedSkills = useMemo(
    () => (showBuiltins ? [...data.skills, ...data.builtins] : data.skills),
    [data.builtins, data.skills, showBuiltins]
  )

  const filteredSkills = useMemo(() => {
    if (!query) {
      return combinedSkills
    }
    return combinedSkills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(query) ||
        (skill.shortDescription?.toLowerCase().includes(query) ?? false) ||
        skill.description.toLowerCase().includes(query) ||
        skill.displayPath.toLowerCase().includes(query)
    )
  }, [combinedSkills, query])

  const activeSelected = useMemo<SelectedCapabilityItem | null>(() => {
    if (!selected) {
      return null
    }
    if (selected.kind === 'cli') {
      const updated = data.cliEntries.find((entry) => entry.command === selected.item.command)
      return updated ? { kind: 'cli', item: updated } : null
    }
    if (selected.kind === 'mcp') {
      const updated = data.mcpItems.find((item) => item.id === selected.item.id)
      return updated ? { kind: 'mcp', item: updated } : null
    }
    const updated = combinedSkills.find((skill) => skill.id === selected.item.id)
    return updated ? { kind: 'skill', item: updated } : null
  }, [combinedSkills, data.cliEntries, data.mcpItems, selected])

  const isSectionOpen = (key: string, defaultOpen: boolean): boolean =>
    sectionOverrides[key] ?? defaultOpen

  const toggleSection = (key: string, defaultOpen: boolean): void => {
    setSectionOverrides((prev) => ({ ...prev, [key]: !(prev[key] ?? defaultOpen) }))
  }

  const filterTabs: { id: CapabilityFilter; label: string }[] = [
    { id: 'all', label: t('botCapabilities.filter.all', 'All') },
    { id: 'connectors', label: t('bots.connectors.tab', 'Connectors') },
    { id: 'mcp', label: t('botCapabilities.filter.mcp', 'MCP') },
    ...(!restrictedView
      ? [
          { id: 'cli' as const, label: t('botCapabilities.filter.cli', 'CLI') },
          { id: 'skills' as const, label: t('botCapabilities.filter.skills', 'Skills') }
        ]
      : [])
  ]

  const effectiveFilter =
    restrictedView && (filter === 'cli' || filter === 'skills') ? 'all' : filter
  const showConnectors = effectiveFilter === 'all' || effectiveFilter === 'connectors'
  const showMcp = effectiveFilter === 'all' || effectiveFilter === 'mcp'
  const showCli = !restrictedView && (effectiveFilter === 'all' || effectiveFilter === 'cli')
  const showSkills = !restrictedView && (effectiveFilter === 'all' || effectiveFilter === 'skills')
  const externalCliCount = useMemo(
    () => data.cliEntries.filter((entry) => entry.touchesExternalContent === true).length,
    [data.cliEntries]
  )

  const refreshLabel = t('botCapabilities.toolbar.refresh', 'Refresh capabilities')

  return (
    <div className="scrollbar-sleek @container/connectors-panel flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-2 py-2.5">
      {/* Row 1: compact single-line segmented filter */}
      <div
        role="tablist"
        aria-label={t('botCapabilities.filter.ariaLabel', 'Capability categories')}
        className="flex min-w-0 items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5"
      >
        {filterTabs.map((tab) => {
          const active = effectiveFilter === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(tab.id)}
              className={cn(
                'min-w-0 flex-1 cursor-pointer truncate rounded px-1.5 py-1 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {/* Row 2: search + refresh + built-in toggle */}
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              density="compact"
              inset="leadingIcon"
              placeholder={t('botCapabilities.toolbar.searchPlaceholder', 'Filter capabilities…')}
              aria-label={t('botCapabilities.toolbar.searchAriaLabel', 'Filter capabilities')}
            />
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={data.refreshing || offline}
                aria-label={refreshLabel}
                onClick={() => void data.refreshAll()}
              >
                <RefreshCw className={cn(data.refreshing && 'animate-spin')} />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {refreshLabel}
            </TooltipContent>
          </Tooltip>
        </div>

        {!restrictedView ? (
          <label className="flex cursor-pointer items-center justify-between gap-2 px-1 text-2xs text-muted-foreground">
            <span className="truncate">
              {t('botCapabilities.toolbar.showBuiltins', 'Show built-in basics ({{count}})', {
                count: data.builtinCount
              })}
            </span>
            <Switch
              size="compact"
              checked={showBuiltins}
              onCheckedChange={setShowBuiltins}
              aria-label={t(
                'botCapabilities.toolbar.showBuiltins',
                'Show built-in basics ({{count}})',
                {
                  count: data.builtinCount
                }
              )}
            />
          </label>
        ) : null}
      </div>

      {/* 4D Capability Bundle + 4 collapsible capability sections */}
      <div className="flex min-w-0 flex-col gap-2.5">
        {!restrictedView && effectiveFilter === 'all' ? (
          <BotCapabilityBundle4DSection
            record={data.bundleRecord}
            pendingApproval={data.pendingBundleApproval}
            externalCliCount={externalCliCount}
            open={isSectionOpen(
              'bundle4d',
              data.pendingBundleApproval !== null ||
                data.bundleRecord?.approvalStatus === 'pending_owner_approval'
            )}
            onToggle={() =>
              toggleSection(
                'bundle4d',
                data.pendingBundleApproval !== null ||
                  data.bundleRecord?.approvalStatus === 'pending_owner_approval'
              )
            }
            readOnly={readOnly}
            offline={offline}
            onApprovalDecided={data.refreshAll}
          />
        ) : null}

        {showConnectors ? (
          <fieldset disabled={offline || readOnly} className="contents">
            <BotConnectorsSection bot={bot} readOnly={readOnly} />
          </fieldset>
        ) : null}

        {showMcp ? (
          <CollapsibleCapabilitySection
            title={t('botCapabilities.sections.mcp', 'MCP Services')}
            count={filteredMcp.length}
            open={isSectionOpen('mcp', filteredMcp.length > 0)}
            onToggle={() => toggleSection('mcp', filteredMcp.length > 0)}
          >
            {filteredMcp.length > 0 ? (
              <div className="flex min-w-0 flex-col rounded-[10px] border border-border bg-card p-1">
                {filteredMcp.map((item) => (
                  <CapabilityCard
                    key={item.id}
                    icon={<Plug className="size-3.5" />}
                    name={item.name}
                    summary={item.summary}
                    source={item.source}
                    statusTone={
                      item.problemKind === 'failed'
                        ? 'error'
                        : item.problemKind
                          ? 'warning'
                          : 'healthy'
                    }
                    onClick={() => setSelected({ kind: 'mcp', item })}
                  />
                ))}
              </div>
            ) : (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {t('botCapabilities.empty.mcp', 'No MCP services active for this bot.')}
              </p>
            )}
          </CollapsibleCapabilitySection>
        ) : null}

        {showCli ? (
          <CollapsibleCapabilitySection
            title={t('botCapabilities.sections.cli', 'Local CLI')}
            count={filteredCli.length}
            open={isSectionOpen('cli', filteredCli.length > 0)}
            onToggle={() => toggleSection('cli', filteredCli.length > 0)}
          >
            {filteredCli.length > 0 ? (
              <div className="flex min-w-0 flex-col rounded-[10px] border border-border bg-card p-1">
                {filteredCli.map((entry) => (
                  <CapabilityCard
                    key={entry.command}
                    icon={<Terminal className="size-3.5" />}
                    name={
                      entry.touchesExternalContent
                        ? `${entry.label} · ${t('botCapabilities.cli.externalContentTag', 'External')}`
                        : entry.label
                    }
                    summary={
                      entry.present
                        ? entry.version || entry.resolvedPath || entry.description || entry.command
                        : t('botCapabilities.cli.notFoundOnPath', 'Not found on PATH')
                    }
                    source={entry.source}
                    statusTone={entry.present ? 'healthy' : 'warning'}
                    onClick={() => setSelected({ kind: 'cli', item: entry })}
                  />
                ))}
              </div>
            ) : (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {t('botCapabilities.empty.cli', 'No local CLI tools authorized for this bot.')}
              </p>
            )}
          </CollapsibleCapabilitySection>
        ) : null}

        {showSkills ? (
          <CollapsibleCapabilitySection
            title={t('botCapabilities.sections.skills', 'Extended & Bot Skills')}
            count={filteredSkills.length}
            open={isSectionOpen('skills', filteredSkills.length > 0)}
            onToggle={() => toggleSection('skills', filteredSkills.length > 0)}
          >
            {filteredSkills.length > 0 ? (
              <div className="flex min-w-0 flex-col rounded-[10px] border border-border bg-card p-1">
                {filteredSkills.map((skill) => (
                  <CapabilityCard
                    key={skill.id}
                    icon={<Sparkles className="size-3.5" />}
                    name={skill.name}
                    summary={skill.shortDescription || skill.description || skill.displayPath}
                    source={skill.source}
                    statusTone={
                      skill.source === 'bot-mounted'
                        ? 'healthy'
                        : skill.source === 'global-passive'
                          ? 'warning'
                          : 'muted'
                    }
                    onClick={() => setSelected({ kind: 'skill', item: skill })}
                  />
                ))}
              </div>
            ) : (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                {t(
                  'botCapabilities.empty.skills',
                  'No extended or mounted skills active for this bot.'
                )}
              </p>
            )}
          </CollapsibleCapabilitySection>
        ) : null}
      </div>

      <CapabilityDetailSheet
        selected={activeSelected}
        restrictedView={restrictedView}
        offline={offline}
        probingCommand={data.probingCommand}
        removingKey={data.removingKey}
        savingSummary={data.savingSummary}
        onClose={() => setSelected(null)}
        onProbeCli={data.probeCli}
        onRemoveMcp={data.removeMcp}
        onRemoveCli={data.removeCli}
        onRemoveSkill={data.removeSkill}
        onSaveSkillSummary={data.saveSkillSummary}
        onClearSkillSummary={data.clearSkillSummary}
        loadSkillDetail={data.loadSkillDetail}
      />
    </div>
  )
}

// Widescreen detail view for a single Long-Term Project (Module 3 — clean two-column cards).
import {
  Archive,
  CheckCircle2,
  ChevronRight,
  FileText,
  FolderLock,
  GitBranch,
  Globe,
  MessageSquare,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatBytesOneDecimal } from '#shared/text/format-bytes'
import type { Bot } from '#shared/bot-types'
import type { ProgramLifecyclePhase } from '#shared/programs/standing-program-types'
import {
  PhaseGuardrailBanner,
  ResourceRow,
  SubtaskStatusBadge
} from './LongTermProjectDetailBlocks'
import {
  formatProgramPhaseLabel,
  openPrimaryBotHomeChat,
  programPhaseBadgeClass,
  type LongTermProgramDeliverableView,
  type LongTermProgramSummaryView
} from './programs-client'

export function LongTermProjectDetail({
  program,
  botsById,
  onRequestPhaseChange,
  onOpenDeliverable,
  onOpenScopeRules
}: {
  program: LongTermProgramSummaryView
  botsById: ReadonlyMap<string, Bot>
  onRequestPhaseChange: (nextPhase: ProgramLifecyclePhase) => void
  onOpenDeliverable: (deliverable: LongTermProgramDeliverableView) => void
  onOpenScopeRules: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { manifest } = program
  const { mountsRef } = manifest
  const hasAnyResource =
    mountsRef.readOnlyPaths.length > 0 ||
    mountsRef.writablePaths.length > 0 ||
    mountsRef.worktreeRepos.length > 0 ||
    mountsRef.exclusiveResources.length > 0 ||
    program.externalChannels.length > 0

  return (
    <div
      data-program-detail={program.programId}
      className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">{manifest.title}</h2>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-2xs font-medium',
                programPhaseBadgeClass(manifest.phase)
              )}
            >
              {formatProgramPhaseLabel(program, t, 'full')}
            </span>
          </div>
          {manifest.notes ? (
            <p className="mt-1 text-xs text-muted-foreground">{manifest.notes}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {manifest.phase === 'observe' ? (
            <Button
              type="button"
              size="xs"
              data-program-phase-action="active"
              onClick={() => onRequestPhaseChange('active')}
            >
              <CheckCircle2 className="mr-1 size-3.5" aria-hidden />
              {t('programs.action.promoteToActive', 'Switch to running')}
            </Button>
          ) : null}
          {manifest.phase === 'active' ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-program-phase-action="observe"
              onClick={() => onRequestPhaseChange('observe')}
            >
              <ShieldAlert className="mr-1 size-3.5" aria-hidden />
              {t('programs.action.switchToReadOnly', 'Switch back to read-only')}
            </Button>
          ) : null}
          {manifest.phase === 'setup' ? (
            <Button
              type="button"
              size="xs"
              data-program-phase-action="observe"
              onClick={() => onRequestPhaseChange('observe')}
            >
              <Sparkles className="mr-1 size-3.5" aria-hidden />
              {t('programs.action.startTrial', 'Start read-only trial')}
            </Button>
          ) : null}
          {manifest.phase !== 'archived' ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-program-phase-action="archived"
              onClick={() => onRequestPhaseChange('archived')}
            >
              <Archive className="mr-1 size-3.5" aria-hidden />
              {t('programs.action.archive', 'Archive')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => openPrimaryBotHomeChat()}
          >
            <MessageSquare className="mr-1 size-3.5" aria-hidden />
            {t('programs.action.discussInChat', 'Discuss in main chat')}
            <ChevronRight className="ml-0.5 size-3" aria-hidden />
          </Button>
        </div>
      </div>

      {/* Stage guardrail bar */}
      <PhaseGuardrailBanner program={program} />

      {/* Clean two-column body cards */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Left Column: Rules & Subtasks */}
        <div className="flex flex-col gap-4">
          <section className="rounded-xl border border-border bg-card/50 p-3.5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">
                {t('programs.card.rulesTitle', '📌 Project rules & boundaries')}
              </h3>
              <button
                type="button"
                data-program-edit-rules={manifest.scopeKey}
                onClick={onOpenScopeRules}
                className="inline-flex cursor-pointer items-center gap-0.5 text-2xs font-medium text-muted-foreground hover:text-foreground"
              >
                {t('programs.card.editFullRules', 'Edit full rules')}
                <ChevronRight className="size-3" aria-hidden />
              </button>
            </div>
            {program.scopeRules.lines.length > 0 ? (
              <ul className="space-y-1.5 text-xs text-foreground/90">
                {program.scopeRules.lines.map((line) => (
                  <li key={line} className="flex items-start gap-2">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500/80" />
                    <span className="min-w-0 flex-1 break-words">{line}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'programs.card.rulesEmpty',
                  'No custom rule summary recorded yet. Open full rules to add project boundaries.'
                )}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-border bg-card/50 p-3.5">
            <h3 className="mb-2.5 text-xs font-semibold text-foreground">
              {t('programs.card.progressTitle', '📋 Progress & task chain')}
            </h3>
            {program.subtasks.length > 0 ? (
              <div className="space-y-2">
                {program.subtasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate text-foreground">{task.title}</span>
                    <SubtaskStatusBadge status={task.status} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('programs.card.progressEmpty', 'No subtasks recorded for this project yet.')}
              </p>
            )}
          </section>
        </div>

        {/* Right Column: Bound Resources, Deliverables, Participants */}
        <div className="flex flex-col gap-4">
          <section className="rounded-xl border border-border bg-card/50 p-3.5">
            <h3 className="mb-2.5 text-xs font-semibold text-foreground">
              {t('programs.card.resourcesTitle', '🔗 Connected resources (isolated)')}
            </h3>
            {hasAnyResource ? (
              <div className="space-y-1.5">
                {mountsRef.readOnlyPaths.map((path) => (
                  <ResourceRow
                    key={`ro:${path}`}
                    icon={<FolderLock className="size-3.5" aria-hidden />}
                    label={path}
                    tag={t('programs.resource.readOnlyFolder', 'Read-only reference')}
                  />
                ))}
                {mountsRef.writablePaths.map((path) => (
                  <ResourceRow
                    key={`rw:${path}`}
                    icon={<FolderLock className="size-3.5" aria-hidden />}
                    label={path}
                    tag={t('programs.resource.writableFolder', 'Writable')}
                  />
                ))}
                {mountsRef.worktreeRepos.map((repo) => (
                  <ResourceRow
                    key={`repo:${repo}`}
                    icon={<GitBranch className="size-3.5" aria-hidden />}
                    label={repo}
                    tag={t('programs.resource.isolatedRepo', 'Isolated workspace')}
                  />
                ))}
                {mountsRef.exclusiveResources.map((res) => (
                  <ResourceRow
                    key={`excl:${res}`}
                    icon={<ShieldCheck className="size-3.5" aria-hidden />}
                    label={res}
                    tag={t('programs.resource.exclusiveLock', 'Exclusive protection')}
                  />
                ))}
                {program.externalChannels.map((ch) => (
                  <ResourceRow
                    key={`ch:${ch.anchorType}:${ch.anchorKey}`}
                    icon={<Globe className="size-3.5" aria-hidden />}
                    label={ch.anchorKey}
                    tag={
                      ch.requiresOutboundConfirm
                        ? t('programs.resource.outboundConfirm', 'Outbound requires confirmation')
                        : t('programs.resource.externalIsolated', 'External isolation')
                    }
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'programs.card.resourcesEmpty',
                  'No folders, accounts, or channels connected yet.'
                )}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-border bg-card/50 p-3.5">
            <h3 className="mb-2.5 text-xs font-semibold text-foreground">
              {t('programs.card.deliverablesTitle', '📄 Recent deliverables')}
            </h3>
            {program.deliverables.length > 0 ? (
              <div className="space-y-1.5">
                {program.deliverables.map((item) => (
                  <button
                    key={`${item.sha256}:${item.fileName}`}
                    type="button"
                    data-program-deliverable-item={item.fileName}
                    onClick={() => onOpenDeliverable(item)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-left transition-colors hover:bg-accent/50"
                  >
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">{item.title}</p>
                      <p className="truncate text-2xs text-muted-foreground">
                        {item.summary ?? formatBytesOneDecimal(item.sizeBytes)}
                      </p>
                    </div>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t(
                  'programs.card.deliverablesEmpty',
                  'No deliverables saved for this project yet.'
                )}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-border bg-card/50 p-3.5">
            <h3 className="mb-2.5 text-xs font-semibold text-foreground">
              {t('programs.card.assistantsTitle', '🐾 Participating assistants')}
            </h3>
            {program.participantBotIds.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {program.participantBotIds.map((botId) => {
                  const bot = botsById.get(botId)
                  return (
                    <span
                      key={botId}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground"
                    >
                      {bot ? (
                        <BotAvatar bot={bot} className="size-4 rounded-full" />
                      ) : (
                        <Users className="size-3 text-muted-foreground" aria-hidden />
                      )}
                      <span>{bot?.name ?? botId}</span>
                    </span>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('programs.card.assistantsEmpty', 'Managed by your main assistant.')}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

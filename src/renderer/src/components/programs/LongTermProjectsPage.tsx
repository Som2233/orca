// Widescreen independent Long-Term Projects page (Module 3 — leaves native Tasks untouched).
import { useEffect, useId, useMemo, useState } from 'react'
import { Briefcase, Plus, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProgramLifecyclePhase } from '#shared/programs/standing-program-types'
import { LongTermProjectDetail } from './LongTermProjectDetail'
import { ProgramDeliverableReaderDrawer } from './ProgramDeliverableReaderDrawer'
import { ProgramNewGuideDialog } from './ProgramNewGuideDialog'
import { ProgramPhaseTransitionDialog } from './ProgramPhaseTransitionDialog'
import { ProgramScopeRulesDrawer } from './ProgramScopeRulesDrawer'
import {
  formatProgramPhaseLabel,
  openPrimaryBotHomeChat,
  programPhaseBadgeClass,
  programPhaseDotClass,
  refreshLongTermPrograms,
  transitionLongTermProgramPhase,
  useLongTermPrograms,
  type LongTermProgramDeliverableView
} from './programs-client'

async function runProgramPhaseTransition(
  programId: string,
  nextPhase: ProgramLifecyclePhase
): Promise<boolean> {
  try {
    await transitionLongTermProgramPhase(programId, nextPhase)
    return true
  } catch {
    return false
  }
}

export default function LongTermProjectsPage(): React.JSX.Element {
  const t = useTranslate()
  const pageId = useId()
  const { programs, loaded } = useLongTermPrograms()
  const selectedProgramId = useAppStoreKey('selectedProgramId')
  const bots = useBots()
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot] as const)), [bots])

  const [refreshing, setRefreshing] = useState(false)
  const [newGuideOpen, setNewGuideOpen] = useState(false)
  const [pendingPhase, setPendingPhase] = useState<ProgramLifecyclePhase | null>(null)
  const [phaseBusy, setPhaseBusy] = useState(false)
  const [activeDeliverable, setActiveDeliverable] = useState<LongTermProgramDeliverableView | null>(
    null
  )
  const [scopeRulesOpen, setScopeRulesOpen] = useState(false)

  const selectedProgram = useMemo(() => {
    if (programs.length === 0) {
      return null
    }
    return programs.find((entry) => entry.programId === selectedProgramId) ?? programs[0]!
  }, [programs, selectedProgramId])

  useEffect(() => {
    if (selectedProgram && selectedProgram.programId !== selectedProgramId) {
      appStoreActions.setSelectedProgramId(selectedProgram.programId)
    }
  }, [selectedProgram, selectedProgramId])

  useEffect(() => {
    setActiveDeliverable(null)
    setScopeRulesOpen(false)
  }, [selectedProgram?.programId])

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    await refreshLongTermPrograms()
    setRefreshing(false)
  }

  const handleConfirmPhase = async (): Promise<void> => {
    if (!selectedProgram || !pendingPhase) {
      return
    }
    setPhaseBusy(true)
    const succeeded = await runProgramPhaseTransition(selectedProgram.programId, pendingPhase)
    setPhaseBusy(false)
    if (succeeded) {
      toast.success(
        pendingPhase === 'active'
          ? t('programs.toast.switchedToActive', 'Project is now running under its guardrails.')
          : pendingPhase === 'observe'
            ? t(
                'programs.toast.switchedToObserve',
                'Project switched back to read-only trial mode.'
              )
            : t('programs.toast.archived', 'Project archived.')
      )
      setPendingPhase(null)
    } else {
      toast.error(
        t(
          'programs.toast.phaseFailed',
          'Could not update project stage. Confirm from your local Orca desktop or paired phone.'
        )
      )
    }
  }

  return (
    <RailPage as="main" id={pageId} tabIndex={-1} className="outline-none">
      <RailPageHeader
        title={t('programs.nav.title', 'Long-term projects')}
        count={loaded ? programs.length : null}
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
            >
              <RefreshCw className={cn('mr-1 size-3', refreshing && 'animate-spin')} aria-hidden />
              {t('programs.action.refresh', 'Refresh')}
            </Button>
            <Button
              type="button"
              size="xs"
              data-program-new-button=""
              onClick={() => setNewGuideOpen(true)}
            >
              <Plus className="mr-1 size-3.5" aria-hidden />
              {t('programs.action.new', 'New')}
            </Button>
          </div>
        }
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        {/* Left column: project list */}
        <aside
          aria-label={t('programs.list.ariaLabel', 'Long-term projects list')}
          className="scrollbar-sleek flex shrink-0 flex-col gap-1 border-b border-border bg-muted/20 p-2.5 md:w-72 md:overflow-y-auto md:border-r md:border-b-0"
        >
          {!loaded ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">
              {t('programs.list.loading', 'Loading projects…')}
            </p>
          ) : programs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-3 py-5 text-center">
              <Briefcase className="mx-auto mb-2 size-5 text-muted-foreground" aria-hidden />
              <p className="text-xs font-medium text-foreground">
                {t('programs.list.emptyTitle', 'No long-term projects yet')}
              </p>
              <p className="mt-1 text-2xs text-muted-foreground">
                {t(
                  'programs.list.emptyBody',
                  'Start a recurring project with your main assistant to manage rules, trial protection, and deliverables in one place.'
                )}
              </p>
              <Button
                type="button"
                size="xs"
                className="mt-3"
                onClick={() => setNewGuideOpen(true)}
              >
                <Plus className="mr-1 size-3" aria-hidden />
                {t('programs.action.new', 'New')}
              </Button>
            </div>
          ) : (
            programs.map((program) => {
              const active = selectedProgram?.programId === program.programId
              return (
                <button
                  key={program.programId}
                  type="button"
                  data-program-list-row={program.programId}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => appStoreActions.setSelectedProgramId(program.programId)}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors',
                    active
                      ? 'bg-accent text-accent-foreground'
                      : 'hover:bg-accent/50 text-foreground'
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        'size-2 shrink-0 rounded-full',
                        programPhaseDotClass(program.manifest.phase)
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">
                      {program.manifest.title}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 pl-4">
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 text-2xs font-medium',
                        programPhaseBadgeClass(program.manifest.phase)
                      )}
                    >
                      {formatProgramPhaseLabel(program, t, 'full')}
                    </span>
                  </div>
                </button>
              )
            })
          )}
        </aside>

        {/* Right widescreen detail + optional deliverable split reader */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {selectedProgram ? (
            <>
              <LongTermProjectDetail
                program={selectedProgram}
                botsById={botsById}
                onRequestPhaseChange={(nextPhase) => setPendingPhase(nextPhase)}
                onOpenDeliverable={(item) => {
                  setScopeRulesOpen(false)
                  setActiveDeliverable(item)
                }}
                onOpenScopeRules={() => {
                  setActiveDeliverable(null)
                  setScopeRulesOpen(true)
                }}
              />
              <ProgramDeliverableReaderDrawer
                deliverable={activeDeliverable}
                onClose={() => setActiveDeliverable(null)}
              />
              <ProgramScopeRulesDrawer
                program={scopeRulesOpen ? selectedProgram : null}
                onClose={() => setScopeRulesOpen(false)}
                onDraftInPrimaryChat={() => {
                  setScopeRulesOpen(false)
                  openPrimaryBotHomeChat()
                }}
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <Briefcase className="mb-3 size-8 text-muted-foreground/60" aria-hidden />
              <h2 className="text-sm font-semibold text-foreground">
                {t('programs.detail.emptyTitle', 'Select or start a long-term project')}
              </h2>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                {t(
                  'programs.detail.emptyBody',
                  'Track project rules, trial-mode write protection, subtasks, connected resources, and deliverables here.'
                )}
              </p>
            </div>
          )}
        </div>
      </div>

      <ProgramNewGuideDialog
        open={newGuideOpen}
        onClose={() => setNewGuideOpen(false)}
        onGoToPrimaryChat={() => {
          setNewGuideOpen(false)
          openPrimaryBotHomeChat()
        }}
      />

      <ProgramPhaseTransitionDialog
        program={selectedProgram}
        targetPhase={pendingPhase}
        busy={phaseBusy}
        onCancel={() => setPendingPhase(null)}
        onConfirm={() => void handleConfirmPhase()}
      />
    </RailPage>
  )
}

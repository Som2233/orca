import React, { useEffect, useState } from 'react'
import { Folder, FolderOpen, GitBranch, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useTranslate } from '@/i18n/use-translate'
import type {
  ProjectKanbanBot,
  ProjectKanbanCreateProjectResult,
  ProjectKanbanDirectoryProbe
} from '../../../../shared/project-kanban/project-kanban-types'

const NO_BOT_VALUE = '__none__'

function basenameOfPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/[\\/]+$/, '')
  if (!trimmed) {
    return ''
  }
  const segments = trimmed.split(/[\\/]/)
  return segments.at(-1) ?? trimmed
}

async function submitUniversalProjectRequest(params: {
  directoryPath: string
  displayName: string
  initGit: boolean
  createProjectMd: boolean
  bindBotId: string | null
}): Promise<
  { ok: true; result: ProjectKanbanCreateProjectResult } | { ok: false; message: string | null }
> {
  try {
    const result = await callRuntimeRpc<ProjectKanbanCreateProjectResult>(
      { kind: 'local' },
      'projectKanban.createProject',
      params
    )
    return { ok: true, result }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error && err.message ? err.message : null
    }
  }
}

export function CreateUniversalProjectDialog({
  open,
  bots,
  onOpenChange,
  onCreated
}: {
  open: boolean
  bots: readonly ProjectKanbanBot[]
  onOpenChange: (open: boolean) => void
  onCreated: (result: ProjectKanbanCreateProjectResult) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [directoryPath, setDirectoryPath] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [nameManuallyEdited, setNameManuallyEdited] = useState(false)
  const [initGit, setInitGit] = useState(false)
  const [createProjectMd, setCreateProjectMd] = useState(true)
  const [bindBotId, setBindBotId] = useState<string>(NO_BOT_VALUE)
  const [probe, setProbe] = useState<ProjectKanbanDirectoryProbe | null>(null)
  const [probing, setProbing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      setDirectoryPath('')
      setDisplayName('')
      setNameManuallyEdited(false)
      setInitGit(false)
      setCreateProjectMd(true)
      setBindBotId(NO_BOT_VALUE)
      setProbe(null)
      setError(null)
    }
    onOpenChange(nextOpen)
  }

  useEffect(() => {
    const trimmed = directoryPath.trim()
    if (!open || !trimmed) {
      setProbe(null)
      setProbing(false)
      return
    }
    let active = true
    const timer = setTimeout(() => {
      setProbing(true)
      void callRuntimeRpc<ProjectKanbanDirectoryProbe>(
        { kind: 'local' },
        'projectKanban.probeDirectory',
        { path: trimmed }
      )
        .then((result) => {
          if (!active) {
            return
          }
          setProbe(result)
          if (result.hasGit) {
            setInitGit(false)
          }
        })
        .catch(() => {
          if (active) {
            setProbe(null)
          }
        })
        .finally(() => {
          if (active) {
            setProbing(false)
          }
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [directoryPath, open])

  const updateDirectory = (nextPath: string): void => {
    setDirectoryPath(nextPath)
    setError(null)
    if (!nameManuallyEdited) {
      setDisplayName(basenameOfPath(nextPath))
    }
  }

  const handleBrowse = async (): Promise<void> => {
    try {
      const picked = await window.api.shell.pickDirectory({})
      if (picked) {
        updateDirectory(picked)
      }
    } catch {
      // Ignore canceled picker.
    }
  }

  const canSubmit = directoryPath.trim().length > 0 && displayName.trim().length > 0 && !submitting

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSubmit) {
      return
    }
    setSubmitting(true)
    setError(null)
    const outcome = await submitUniversalProjectRequest({
      directoryPath: directoryPath.trim(),
      displayName: displayName.trim(),
      initGit: probe?.hasGit ? false : initGit,
      createProjectMd,
      bindBotId: bindBotId === NO_BOT_VALUE ? null : bindBotId
    })
    setSubmitting(false)
    if (!outcome.ok) {
      setError(
        outcome.message ?? t('projectKanban.createDialog.createFailed', 'Failed to create project.')
      )
      return
    }
    toast.success(
      t('projectKanban.createDialog.created', 'Added project {{name}}', {
        name: outcome.result.displayName
      })
    )
    onCreated(outcome.result)
    handleOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('projectKanban.createDialog.title', 'New Project')}</DialogTitle>
          <DialogDescription>
            {t(
              'projectKanban.createDialog.description',
              'Register any Git repository or plain operational folder as a long-term project.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
          {/* Required Input 1: Directory Path */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="kanban-project-path">
              {t('projectKanban.createDialog.directoryPath', 'Directory path')}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="kanban-project-path"
                variant="code"
                value={directoryPath}
                onChange={(event) => updateDirectory(event.target.value)}
                placeholder={t(
                  'projectKanban.createDialog.directoryPlaceholder',
                  '/path/to/project-folder'
                )}
                autoFocus
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => void handleBrowse()}
              >
                <FolderOpen className="size-3.5" aria-hidden />
                <span>{t('projectKanban.createDialog.browse', 'Browse')}</span>
              </Button>
            </div>

            {/* Live 24px non-blocking directory detection strip */}
            <div
              data-kanban-dir-probe=""
              className="flex h-6 items-center gap-2 text-2xs text-muted-foreground"
            >
              {probing ? (
                <>
                  <Loader2 className="size-3 animate-spin" aria-hidden />
                  <span>{t('projectKanban.createDialog.detecting', 'Checking directory…')}</span>
                </>
              ) : probe ? (
                probe.hasGit ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-3xs font-medium text-foreground">
                    <GitBranch className="size-3" aria-hidden />
                    <span>
                      {t('projectKanban.createDialog.gitDetected', 'Git repository detected')}
                    </span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-3xs font-medium text-muted-foreground">
                    <Folder className="size-3" aria-hidden />
                    <span>
                      {probe.exists
                        ? t('projectKanban.createDialog.folderDetected', 'Folder project')
                        : t(
                            'projectKanban.createDialog.newFolder',
                            'New folder project (will be created)'
                          )}
                    </span>
                  </span>
                )
              ) : (
                <span>
                  {t(
                    'projectKanban.createDialog.hint',
                    'Works with Git repositories and non-Git folders alike.'
                  )}
                </span>
              )}
            </div>
          </div>

          {/* Required Input 2: Display Name */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="kanban-project-name">
              {t('projectKanban.createDialog.displayName', 'Display name')}
            </Label>
            <Input
              id="kanban-project-name"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value)
                setNameManuallyEdited(true)
                setError(null)
              }}
              placeholder={t('projectKanban.createDialog.namePlaceholder', 'Docs Project')}
            />
          </div>

          {/* Optional Checkboxes */}
          <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
            {!probe?.hasGit ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <Checkbox
                  checked={initGit}
                  onCheckedChange={(checked) => setInitGit(checked === true)}
                />
                <span>{t('projectKanban.createDialog.initGit', 'Initialize Git repository')}</span>
              </label>
            ) : null}

            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Checkbox
                checked={createProjectMd}
                onCheckedChange={(checked) => setCreateProjectMd(checked === true)}
              />
              <span>
                {probe?.hasProjectMd
                  ? t(
                      'projectKanban.createDialog.keepProjectMd',
                      'Keep existing PROJECT.md context file'
                    )
                  : t(
                      'projectKanban.createDialog.createProjectMd',
                      'Create PROJECT.md context template if missing'
                    )}
              </span>
            </label>
          </div>

          {/* Optional Bound Primary Bot Selector */}
          {bots.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="kanban-project-bot">
                {t('projectKanban.createDialog.bindBot', 'Primary bot (optional)')}
              </Label>
              <Select value={bindBotId} onValueChange={setBindBotId}>
                <SelectTrigger id="kanban-project-bot" size="sm">
                  <SelectValue
                    placeholder={t('projectKanban.createDialog.noBot', 'None (bind later)')}
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_BOT_VALUE}>
                    {t('projectKanban.createDialog.noBot', 'None (bind later)')}
                  </SelectItem>
                  {bots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {submitting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              <span>{t('projectKanban.createDialog.submit', 'Create Project')}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

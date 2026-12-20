import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  Loader2,
  Save,
  Timer,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectKanbanBot,
  ProjectKanbanProject,
  ProjectKanbanProjectMdDocument
} from '../../../../shared/project-kanban/project-kanban-types'

const MAX_MD_BYTES = 32_768

async function saveProjectMdRequest(
  projectId: string,
  content: string
): Promise<{ ok: true; doc: ProjectKanbanProjectMdDocument } | { ok: false; error: unknown }> {
  try {
    const doc = await callRuntimeRpc<ProjectKanbanProjectMdDocument>(
      { kind: 'local' },
      'projectKanban.saveProjectMd',
      { projectId, content }
    )
    return { ok: true, doc }
  } catch (error) {
    return { ok: false, error }
  }
}

export function ProjectMdInspectorPanel({
  project,
  bots,
  onSaved,
  onClose
}: {
  project: ProjectKanbanProject
  bots: readonly ProjectKanbanBot[]
  onSaved: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [doc, setDoc] = useState<ProjectKanbanProjectMdDocument | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    setEditing(false)
    void callRuntimeRpc<ProjectKanbanProjectMdDocument>(
      { kind: 'local' },
      'projectKanban.getProjectMd',
      { projectId: project.id }
    )
      .then((loaded) => {
        if (!active) {
          return
        }
        setDoc(loaded)
        setDraft(loaded.content)
        setEditing(!loaded.exists && !loaded.truncated)
      })
      .catch((error: unknown) => {
        if (active) {
          toast.error(
            error instanceof Error
              ? error.message
              : t('projectKanban.inspector.loadFailed', 'Failed to load PROJECT.md')
          )
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [project.id, t])

  const boundBots = bots.filter((bot) => project.boundBotIds.includes(bot.id))
  const byteSize = new TextEncoder().encode(draft).length
  const maxBytes = doc?.maxBytes ?? MAX_MD_BYTES
  const isTruncated = doc?.truncated === true
  const overLimit = byteSize > maxBytes
  const isDirty = doc !== null && draft !== doc.content

  const handleSave = async (): Promise<void> => {
    if (isTruncated || overLimit || saving) {
      return
    }
    setSaving(true)
    const outcome = await saveProjectMdRequest(project.id, draft)
    setSaving(false)
    if (!outcome.ok) {
      toast.error(
        outcome.error instanceof Error
          ? outcome.error.message
          : t('projectKanban.inspector.saveFailed', 'Failed to save PROJECT.md')
      )
      return
    }
    setDoc(outcome.doc)
    setDraft(outcome.doc.content)
    setEditing(false)
    toast.success(
      t('projectKanban.inspector.savedProjectMd', 'Saved {{file}}', {
        file: outcome.doc.relativePath
      })
    )
    onSaved()
  }

  const handleOpenExternal = (): void => {
    const filePath = doc?.filePath ?? project.projectMdPath
    if (!filePath) {
      return
    }
    void window.api.shell
      .openInExternalEditor({ path: filePath, ownerHostId: LOCAL_EXECUTION_HOST_ID })
      .catch(() => {
        void window.api.shell.openPath(filePath, LOCAL_EXECUTION_HOST_ID).catch(() => undefined)
      })
  }

  const usedKb = Math.round((byteSize / 1024) * 10) / 10
  const maxKb = Math.round((maxBytes / 1024) * 10) / 10
  const totalKb = Math.round(((doc?.totalBytes ?? byteSize) / 1024) * 10) / 10

  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (!isTruncated && !saving && !overLimit && (isDirty || !doc?.exists)) {
        void handleSave()
      }
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: project.badgeColor }}
            />
            <h2 className="truncate text-sm font-semibold text-foreground">{project.name}</h2>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/50 px-1.5 py-px text-3xs font-medium text-muted-foreground">
              {project.kind === 'git' ? (
                <>
                  <GitBranch className="size-2.5" aria-hidden />
                  <span>{t('projectKanban.kind.git', 'Git')}</span>
                </>
              ) : (
                <>
                  <Folder className="size-2.5" aria-hidden />
                  <span>{t('projectKanban.kind.folder', 'Folder')}</span>
                </>
              )}
            </span>
          </div>
          {project.rootPath ? (
            <p
              className="mt-1 truncate font-mono text-2xs text-muted-foreground"
              title={project.rootPath}
            >
              {project.rootPath}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label={t('projectKanban.inspector.close', 'Close inspector')}
        >
          <X className="size-4" />
        </Button>
      </div>

      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2 text-2xs text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <span className="font-medium text-foreground">
              {t('projectKanban.inspector.boundBots', 'Bound bots:')}
            </span>
            {boundBots.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {boundBots.map((bot) => (
                  <span
                    key={bot.id}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-1.5 py-px text-3xs text-foreground"
                  >
                    <BotAvatar
                      bot={bot}
                      interactive={false}
                      showMotionBadge={false}
                      className="size-3.5 rounded-full text-3xs"
                    />
                    <span>{bot.name}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span>{t('projectKanban.inspector.none', 'None')}</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Timer className="size-3" aria-hidden />
            <span className="tabular-nums">
              {t('projectKanban.inspector.activeAutomations', '{{count}} active automations', {
                count: project.activeAutomationCount
              })}
            </span>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <FileText className="size-3.5 text-muted-foreground" aria-hidden />
              <span>{doc?.relativePath ?? t('projectKanban.projectMdLabel', 'PROJECT.md')}</span>
            </div>
            <div className="flex items-center gap-1">
              {doc?.filePath && doc.exists ? (
                <Button type="button" variant="ghost-muted" size="xs" onClick={handleOpenExternal}>
                  <ExternalLink className="size-3" aria-hidden />
                  <span>{t('projectKanban.inspector.openExternal', 'Open in Editor')}</span>
                </Button>
              ) : null}
              {project.rootPath ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isTruncated}
                  onClick={() => {
                    if (!isTruncated) {
                      setEditing((value) => !value)
                    }
                  }}
                >
                  {editing
                    ? t('projectKanban.inspector.preview', 'Preview')
                    : t('projectKanban.inspector.edit', 'Edit')}
                </Button>
              ) : null}
            </div>
          </div>

          {loading ? (
            <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              <span>{t('projectKanban.inspector.loading', 'Loading context…')}</span>
            </div>
          ) : !project.rootPath ? (
            <p className="rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
              {t(
                'projectKanban.inspector.noLocalRoot',
                'This project has no local root folder on this machine.'
              )}
            </p>
          ) : editing && !isTruncated ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleEditorKeyDown}
                rows={16}
                placeholder={t(
                  'projectKanban.inspector.mdPlaceholder',
                  '# Project Goals\n\nDescribe persistent context, guidelines, and decisions for bots bound to this project.'
                )}
                className={cn(
                  'scrollbar-sleek min-h-60 w-full flex-1 resize-y rounded-md border bg-input/40 p-3 font-mono text-xs leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  overLimit ? 'border-destructive' : 'border-border'
                )}
              />
              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    'text-3xs tabular-nums',
                    overLimit ? 'text-destructive' : 'text-muted-foreground'
                  )}
                >
                  {t('projectKanban.inspector.sizeLimitKb', '{{used}} / {{max}} KB', {
                    used: usedKb,
                    max: maxKb
                  })}
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={saving || overLimit || isTruncated || (!isDirty && doc?.exists)}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Save className="size-3.5" aria-hidden />
                  )}
                  <span>{t('projectKanban.inspector.save', 'Save')}</span>
                </Button>
              </div>
            </div>
          ) : doc?.exists && doc.content ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              {isTruncated ? (
                <div
                  role="alert"
                  data-project-md-truncated-notice=""
                  className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-foreground"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 size-3.5 shrink-0 text-destructive"
                      aria-hidden
                    />
                    <p className="leading-relaxed">
                      {t(
                        'projectKanban.inspector.truncatedNotice',
                        'This file is {{total}} KB, which exceeds the {{max}} KB in-app preview limit. Saving here is disabled to avoid overwriting the full file — use "Open in Editor" to edit it safely.',
                        { total: totalKb, max: maxKb }
                      )}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-3xs tabular-nums text-muted-foreground">
                      {t('projectKanban.inspector.sizeLimitKb', '{{used}} / {{max}} KB', {
                        used: totalKb,
                        max: maxKb
                      })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {doc.filePath ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={handleOpenExternal}
                        >
                          <ExternalLink className="size-3" aria-hidden />
                          <span>{t('projectKanban.inspector.openExternal', 'Open in Editor')}</span>
                        </Button>
                      ) : null}
                      <Button type="button" size="xs" disabled>
                        <Save className="size-3" aria-hidden />
                        <span>{t('projectKanban.inspector.save', 'Save')}</span>
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
              <pre className="scrollbar-sleek overflow-x-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/20 p-3 font-mono text-xs leading-relaxed text-foreground">
                {doc.content}
              </pre>
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border p-4">
              <p className="text-xs text-muted-foreground">
                {t(
                  'projectKanban.inspector.missingMd',
                  'No PROJECT.md found yet. Add persistent goals and guidelines so bound bots inherit project context automatically.'
                )}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
                {t('projectKanban.inspector.createMd', 'Create PROJECT.md')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

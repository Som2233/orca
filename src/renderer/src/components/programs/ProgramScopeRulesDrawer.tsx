// Right-side split drawer targeting a Long-Term Project's exact scopes/<scopeKey>/SCOPE.md file (Module 3).
import { useEffect, useState } from 'react'
import { Code, Copy, ExternalLink, Eye, FileText, FolderOpen, MessageSquare, X } from 'lucide-react'
import { toast } from 'sonner'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  readProgramScopeRules,
  type LongTermProgramSummaryView,
  type ProgramScopeRulesReadResult
} from './programs-client'

async function openScopeRulesInEditor(resolvedPath: string): Promise<boolean> {
  try {
    return (await window.api?.shell?.openFilePath?.(resolvedPath, LOCAL_EXECUTION_HOST_ID)) === true
  } catch {
    return false
  }
}

export function ProgramScopeRulesDrawer({
  program,
  onClose,
  onDraftInPrimaryChat
}: {
  program: LongTermProgramSummaryView | null
  onClose: () => void
  onDraftInPrimaryChat: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [doc, setDoc] = useState<ProgramScopeRulesReadResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [showRawSource, setShowRawSource] = useState(false)

  useEffect(() => {
    if (!program) {
      setDoc(null)
      setLoading(false)
      setShowRawSource(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setShowRawSource(false)
    void readProgramScopeRules(program.manifest.scopeKey).then((res) => {
      if (!cancelled) {
        setDoc(res)
        setLoading(false)
      }
    })
    return () => {
      cancelled = true
    }
  }, [program])

  if (!program) {
    return null
  }

  const relativePath = doc?.relativePath ?? program.scopeRules.relativePath
  const resolvedPath = doc?.resolvedPath ?? program.scopeRules.resolvedPath ?? null
  const exists = doc ? doc.exists : program.scopeRules.exists
  const content = doc?.content ?? null

  const handleOpenFile = async (): Promise<void> => {
    if (!resolvedPath) {
      return
    }
    const opened = await openScopeRulesInEditor(resolvedPath)
    if (!opened) {
      toast.error(
        t('programs.rulesDrawer.openFailed', 'Could not open the rules file in your editor.')
      )
    }
  }

  const handleCopyPath = (): void => {
    const target = resolvedPath ?? relativePath
    void navigator.clipboard
      .writeText(target)
      .then(() => toast.success(t('programs.rulesDrawer.pathCopied', 'Copied rules file path')))
      .catch(() => toast.error(t('programs.rulesDrawer.copyFailed', 'Could not copy file path')))
  }

  return (
    <aside
      data-program-scope-rules-drawer={program.manifest.scopeKey}
      aria-label={t('programs.rulesDrawer.title', 'Project rules file')}
      className="flex min-h-0 w-full shrink-0 flex-col border-l border-border bg-background lg:w-[420px] xl:w-[480px]"
    >
      <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
        <FileText className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-foreground">
            {t('programs.rulesDrawer.title', 'Project rules file')}
          </p>
          <p
            data-scope-rules-path={relativePath}
            className="truncate font-mono text-2xs text-muted-foreground"
            title={resolvedPath ?? relativePath}
          >
            {relativePath}
          </p>
        </div>
        {exists && resolvedPath ? (
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            data-scope-rules-reveal=""
            aria-label={t(
              'components.native-chat.deliverableArtifact.showInFolder',
              'Show in folder'
            )}
            onClick={() => void revealInFileManager(resolvedPath, LOCAL_EXECUTION_HOST_ID)}
          >
            <FolderOpen className="size-3.5" aria-hidden />
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t('common.close', 'Close')}
          onClick={onClose}
        >
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-4 py-3 text-xs leading-relaxed">
        {loading ? (
          <p className="text-muted-foreground">
            {t('programs.rulesDrawer.loading', 'Loading project rules…')}
          </p>
        ) : exists && content !== null ? (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-end gap-1.5">
              {resolvedPath ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-scope-rules-open-editor=""
                  onClick={() => void handleOpenFile()}
                >
                  <ExternalLink className="mr-1 size-3" aria-hidden />
                  {t('programs.rulesDrawer.openFile', 'Open in editor')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setShowRawSource((prev) => !prev)}
              >
                {showRawSource ? (
                  <>
                    <Eye className="mr-1 size-3" aria-hidden />
                    {t('artifacts.casLibrary.formattedView', 'Formatted')}
                  </>
                ) : (
                  <>
                    <Code className="mr-1 size-3" aria-hidden />
                    {t('artifacts.casLibrary.sourceView', 'Source')}
                  </>
                )}
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={handleCopyPath}>
                <Copy className="mr-1 size-3" aria-hidden />
                {t('programs.rulesDrawer.copyPath', 'Copy path')}
              </Button>
            </div>
            {!showRawSource ? (
              <CommentMarkdown
                content={content}
                variant="document"
                renderMermaid={false}
                unknownHtmlAsText
                singleTildeStrikethrough={false}
              />
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-2xs text-foreground">
                {content}
              </pre>
            )}
          </>
        ) : (
          <div
            data-scope-rules-missing=""
            className="flex flex-col gap-3 rounded-xl border border-dashed border-border bg-muted/20 p-4"
          >
            <p className="font-medium text-foreground">
              {t('programs.rulesDrawer.missingTitle', 'Project rules file not created yet')}
            </p>
            <p className="text-muted-foreground">
              {t(
                'programs.rulesDrawer.missingBody',
                'Ask your main assistant to draft the boundaries and red lines for this project, or create the file at the target path below.'
              )}
            </p>
            <code className="break-all rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-2xs text-foreground">
              {resolvedPath ?? relativePath}
            </code>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" size="xs" onClick={onDraftInPrimaryChat}>
                <MessageSquare className="mr-1 size-3" aria-hidden />
                {t('programs.rulesDrawer.draftInChat', 'Draft rules in main chat')}
              </Button>
              <Button type="button" variant="outline" size="xs" onClick={handleCopyPath}>
                <Copy className="mr-1 size-3" aria-hidden />
                {t('programs.rulesDrawer.copyPath', 'Copy path')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}

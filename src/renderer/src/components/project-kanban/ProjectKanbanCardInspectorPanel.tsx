import React, { useState } from 'react'
import {
  Clock,
  Cpu,
  ExternalLink,
  GitPullRequest,
  MessageSquare,
  Paperclip,
  Send,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { botItemStatusName } from '@/components/bots/items/bot-item-status-name'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botItemLinksOnePerChain, type BotItemWorkerState } from '../../../../shared/bots/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectKanbanBot,
  ProjectKanbanCard,
  ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'

const TWO_HOURS_MS = 2 * 60 * 60 * 1000

function formatWorkerState(state: BotItemWorkerState, t: Translate): string {
  switch (state) {
    case 'working':
      return t('projectKanban.inspector.workerState.working', 'Working')
    case 'completed':
      return t('projectKanban.inspector.workerState.completed', 'Completed')
    case 'failed':
      return t('projectKanban.inspector.workerState.failed', 'Failed')
    case 'stopped':
      return t('projectKanban.inspector.workerState.stopped', 'Stopped')
    case 'unknown':
      return t('projectKanban.inspector.workerState.unknown', 'Unknown')
    case 'missing':
      return t('projectKanban.inspector.workerState.missing', 'Missing')
  }
}

export function ProjectKanbanCardInspectorPanel({
  card,
  project,
  ownerBot,
  submitting,
  onOpenChat,
  onOpenProjectMd,
  onSnooze,
  onInlineAnswer,
  onClose
}: {
  card: ProjectKanbanCard
  project: ProjectKanbanProject | null
  ownerBot: ProjectKanbanBot | null
  submitting: boolean
  onOpenChat: (card: ProjectKanbanCard) => void
  onOpenProjectMd: (project: ProjectKanbanProject) => void
  onSnooze: (card: ProjectKanbanCard, durationMs: number) => void
  onInlineAnswer: (card: ProjectKanbanCard, answerText: string) => Promise<boolean>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [replyText, setReplyText] = useState('')

  const dedupedLinks = botItemLinksOnePerChain(card.item.links)
  const workers = dedupedLinks.filter((link) => link.kind === 'dispatch')
  const prs = dedupedLinks.filter((link) => link.kind === 'pr')
  const files = dedupedLinks.filter((link) => link.kind === 'file')
  const urls = dedupedLinks.filter((link) => link.kind === 'url')

  const handleSubmitReply = async (): Promise<void> => {
    const trimmed = replyText.trim()
    if (!trimmed) {
      return
    }
    const ok = await onInlineAnswer(card, trimmed)
    if (ok) {
      setReplyText('')
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="font-mono tabular-nums">#{card.number}</span>
            <span className="rounded-full bg-muted px-2 py-px text-3xs font-medium text-foreground">
              {botItemStatusName(card.item.status, t)}
            </span>
            {project ? (
              <button
                type="button"
                onClick={() => onOpenProjectMd(project)}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-px text-3xs text-foreground hover:bg-accent"
              >
                <span
                  aria-hidden
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: project.badgeColor }}
                />
                <span>{project.name}</span>
              </button>
            ) : null}
          </div>
          <h2 className="mt-1 text-sm font-semibold leading-snug text-foreground">{card.title}</h2>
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

      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {ownerBot ? (
            <BotAvatar
              bot={ownerBot}
              interactive={false}
              showMotionBadge={false}
              className="size-5 shrink-0 rounded-full text-3xs"
            />
          ) : null}
          <span className="truncate text-xs font-medium text-foreground">
            {ownerBot?.name ?? card.item.owner.name ?? card.ownerBotId}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {card.column !== 'recent_done' ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={submitting}
              onClick={() => onSnooze(card, TWO_HOURS_MS)}
            >
              <Clock className="size-3" aria-hidden />
              <span>{t('projectKanban.inspector.snooze', 'Snooze 2h')}</span>
            </Button>
          ) : null}
          <Button type="button" size="xs" onClick={() => onOpenChat(card)}>
            <MessageSquare className="size-3" aria-hidden />
            <span>{t('projectKanban.inspector.openChat', 'Open Chat')}</span>
          </Button>
        </div>
      </div>

      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        {card.column === 'needs_you' && card.item.question ? (
          <div className="flex flex-col gap-2.5 rounded-lg border border-primary/40 bg-[color-mix(in_srgb,var(--primary)_5%,var(--card))] p-3">
            <div className="text-2xs font-semibold uppercase tracking-wider text-primary">
              {t('projectKanban.inspector.needsYourDecision', 'Needs your decision')}
            </div>
            {card.item.question.text ? (
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
                {card.item.question.text}
              </p>
            ) : null}
            {(card.item.question.decisions ?? []).map((decision) => (
              <div
                key={decision.question || decision.replies.map((reply) => reply.label).join('|')}
                className="flex flex-col gap-1.5"
              >
                {decision.question ? (
                  <p className="text-xs font-medium text-foreground">{decision.question}</p>
                ) : null}
                {decision.replies.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {decision.replies.map((option) => (
                      <Button
                        key={option.label}
                        type="button"
                        size="xs"
                        variant={option.recommended ? 'default' : 'outline'}
                        disabled={submitting}
                        onClick={() => void onInlineAnswer(card, option.label)}
                      >
                        {option.label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
            <div className="flex items-center gap-1.5 pt-1">
              <Input
                type="text"
                value={replyText}
                onChange={(event) => setReplyText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void handleSubmitReply()
                  }
                }}
                placeholder={t('projectKanban.inspector.replyPlaceholder', 'Write a reply…')}
                className="h-7 flex-1"
              />
              <Button
                type="button"
                size="xs"
                disabled={submitting || !replyText.trim()}
                onClick={() => void handleSubmitReply()}
              >
                <Send className="size-3" aria-hidden />
                <span>{t('projectKanban.inspector.send', 'Send')}</span>
              </Button>
            </div>
          </div>
        ) : null}

        {card.item.wait?.text ? (
          <div className="rounded-lg border border-border bg-muted/20 p-3">
            <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectKanban.inspector.waitingOn', 'Waiting on')}
            </div>
            <p className="mt-1 text-xs text-foreground">{card.item.wait.text}</p>
          </div>
        ) : null}

        {card.item.description ? (
          <div>
            <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectKanban.inspector.description', 'Description')}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
              {card.item.description}
            </p>
          </div>
        ) : null}

        {card.item.doneMeans ? (
          <div>
            <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectKanban.inspector.doneMeans', 'Done means')}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
              {card.item.doneMeans}
            </p>
          </div>
        ) : null}

        {card.item.closeNote ? (
          <div>
            <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectKanban.inspector.closeNote', 'Close note')}
            </div>
            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
              {card.item.closeNote}
            </p>
          </div>
        ) : null}

        {workers.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectKanban.inspector.linkedWorkers', 'Linked workers ({{count}})', {
                count: workers.length
              })}
            </div>
            <div className="flex flex-col gap-1.5">
              {workers.map((worker) => (
                <div
                  key={worker.ref}
                  className="flex flex-col gap-1 rounded-md border border-border bg-muted/20 p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Cpu className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="truncate font-medium text-foreground">
                        {worker.title ?? worker.ref}
                      </span>
                    </div>
                    <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-3xs font-medium text-muted-foreground">
                      {formatWorkerState(worker.state, t)}
                    </span>
                  </div>
                  {worker.report?.subject ? (
                    <p className="text-2xs text-muted-foreground">{worker.report.subject}</p>
                  ) : null}
                  {worker.pr?.shown ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        if (worker.pr?.shown) {
                          openAppHttpLink(worker.pr.url, { event: event.nativeEvent })
                        }
                      }}
                      className="inline-flex items-center gap-1 self-start text-2xs text-foreground hover:underline"
                    >
                      <GitPullRequest className="size-3 text-muted-foreground" aria-hidden />
                      <span>{worker.pr.ref}</span>
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {prs.length > 0 || files.length > 0 || urls.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <div className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('projectKanban.inspector.deliverables', 'Deliverables & links')}
            </div>
            <div className="flex flex-col gap-1">
              {prs.map((link) => (
                <button
                  key={link.ref}
                  type="button"
                  onClick={(event) => {
                    if (link.pr?.shown) {
                      openAppHttpLink(link.pr.url, { event: event.nativeEvent })
                    }
                  }}
                  className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                >
                  <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{link.ref}</span>
                </button>
              ))}
              {files.map((link) => (
                <button
                  key={link.ref}
                  type="button"
                  onClick={() =>
                    void window.api.shell
                      .openPath(link.ref, LOCAL_EXECUTION_HOST_ID)
                      .catch(() => undefined)
                  }
                  className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-left font-mono text-2xs text-foreground hover:bg-accent"
                >
                  <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{link.ref}</span>
                </button>
              ))}
              {urls.map((link) => (
                <button
                  key={link.ref}
                  type="button"
                  onClick={(event) => openAppHttpLink(link.ref, { event: event.nativeEvent })}
                  className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                >
                  <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{link.issue?.title ?? link.ref}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

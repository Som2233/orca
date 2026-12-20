import React from 'react'
import type {
  ProjectKanbanBot,
  ProjectKanbanCard,
  ProjectKanbanProject
} from '../../../../shared/project-kanban/project-kanban-types'
import { ProjectKanbanCardInspectorPanel } from './ProjectKanbanCardInspectorPanel'
import { ProjectMdInspectorPanel } from './ProjectMdInspectorPanel'

export type ProjectKanbanInspectorTarget =
  | { kind: 'card'; cardUid: string }
  | { kind: 'project'; projectId: string }

export function ProjectKanbanInspectorDrawer({
  target,
  cardsByUid,
  projectsById,
  bots,
  botsById,
  submittingCardUids,
  onOpenChat,
  onOpenProjectMd,
  onSnooze,
  onInlineAnswer,
  onProjectMdSaved,
  onClose
}: {
  target: ProjectKanbanInspectorTarget | null
  cardsByUid: ReadonlyMap<string, ProjectKanbanCard>
  projectsById: ReadonlyMap<string, ProjectKanbanProject>
  bots: readonly ProjectKanbanBot[]
  botsById: ReadonlyMap<string, ProjectKanbanBot>
  submittingCardUids: ReadonlySet<string>
  onOpenChat: (card: ProjectKanbanCard) => void
  onOpenProjectMd: (project: ProjectKanbanProject) => void
  onSnooze: (card: ProjectKanbanCard, durationMs: number) => void
  onInlineAnswer: (card: ProjectKanbanCard, answerText: string) => Promise<boolean>
  onProjectMdSaved: () => void
  onClose: () => void
}): React.JSX.Element | null {
  if (!target) {
    return null
  }

  if (target.kind === 'project') {
    const project = projectsById.get(target.projectId)
    if (!project) {
      return null
    }
    return (
      <aside
        data-kanban-inspector="project"
        className="flex h-full w-104 max-w-[45vw] shrink-0 flex-col border-l border-border bg-card"
      >
        <ProjectMdInspectorPanel
          project={project}
          bots={bots}
          onSaved={onProjectMdSaved}
          onClose={onClose}
        />
      </aside>
    )
  }

  const card = cardsByUid.get(target.cardUid)
  if (!card) {
    return null
  }
  const project = card.effectiveProjectId
    ? (projectsById.get(card.effectiveProjectId) ?? null)
    : null
  const ownerBot = botsById.get(card.ownerBotId) ?? null

  return (
    <aside
      data-kanban-inspector="card"
      className="flex h-full w-104 max-w-[45vw] shrink-0 flex-col border-l border-border bg-card"
    >
      <ProjectKanbanCardInspectorPanel
        key={card.uid}
        card={card}
        project={project}
        ownerBot={ownerBot}
        submitting={submittingCardUids.has(card.uid)}
        onOpenChat={onOpenChat}
        onOpenProjectMd={onOpenProjectMd}
        onSnooze={onSnooze}
        onInlineAnswer={onInlineAnswer}
        onClose={onClose}
      />
    </aside>
  )
}

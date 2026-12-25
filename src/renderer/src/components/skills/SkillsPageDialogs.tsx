import { SkillShareDialog } from './sharing/SkillShareDialog'
import { SkillInstallDialog } from './installation/SkillInstallDialog'
import { SkillInstallManagementDialog } from './installation/SkillInstallManagementDialog'
import { PipelineLibraryDrawer } from '@/components/pipeline-library/PipelineLibraryDrawer'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isProjectKanbanEnabled } from '../../../../shared/settings/project-kanban-setting'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { DiscoveredSkill } from '../../../../shared/skills/discovery/skills'

export function SkillsPageDialogs({
  runtimeTarget,
  shareSkills,
  installLink,
  installOpen,
  managementOpen,
  pipelineDrawerOpen,
  onCloseShare,
  onInstallOpenChange,
  onManagementOpenChange,
  onPipelineDrawerOpenChange,
  onPipelineLibraryChanged
}: {
  runtimeTarget: RuntimeClientTarget | null
  shareSkills: DiscoveredSkill[]
  installLink: string
  installOpen: boolean
  managementOpen: boolean
  pipelineDrawerOpen: boolean
  onCloseShare: () => void
  onInstallOpenChange: (open: boolean) => void
  onManagementOpenChange: (open: boolean) => void
  onPipelineDrawerOpenChange: (open: boolean) => void
  onPipelineLibraryChanged: () => void
}): React.JSX.Element {
  const projectKanbanEnabled = useAppStoreKey('settings', (settings) =>
    isProjectKanbanEnabled(settings)
  )
  return (
    <>
      <SkillShareDialog
        skills={shareSkills}
        open={shareSkills.length > 0}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            onCloseShare()
          }
        }}
      />
      <SkillInstallDialog
        key={installLink || 'manual-install'}
        open={installOpen}
        initialLink={installLink}
        onOpenChange={onInstallOpenChange}
      />
      <SkillInstallManagementDialog open={managementOpen} onOpenChange={onManagementOpenChange} />
      {projectKanbanEnabled ? (
        <PipelineLibraryDrawer
          open={pipelineDrawerOpen}
          onOpenChange={onPipelineDrawerOpenChange}
          runtimeTarget={runtimeTarget}
          onChanged={onPipelineLibraryChanged}
        />
      ) : null}
    </>
  )
}

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isProjectKanbanEnabled } from '../../../../../shared/settings/project-kanban-setting'
import { useTranslate } from '@/i18n/use-translate'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

type ProjectKanbanExperimentalSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function ProjectKanbanExperimentalSetting({
  settings,
  updateSettings
}: ProjectKanbanExperimentalSettingProps): React.JSX.Element {
  const t = useTranslate()
  const enabled = isProjectKanbanEnabled(settings)
  const title = t('settings.experimental.projectKanban.title', 'Project Kanban & Pipeline Library')
  const description = t(
    'settings.experimental.projectKanban.description',
    'Show the Project Board view, top-bar live status badge, pop-out window, and shared Pipeline Library drawer. Off by default; turning it off keeps all local files intact.'
  )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getExperimentalSearchEntry().projectKanban.keywords}
      className="space-y-3 py-3"
      id="experimental-project-kanban"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{title}</Label>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <Switch
          aria-label={title}
          checked={enabled}
          onCheckedChange={(checked) => {
            void updateSettings({ experimentalProjectKanban: checked })
          }}
        />
      </div>
    </SearchableSetting>
  )
}

import type { Translate } from '@/i18n/use-translate'
import type { PipelineScope } from '../../../../shared/pipeline-library/pipeline-library-types'

export function pipelineScopeLabel(scope: PipelineScope, t: Translate): string {
  switch (scope) {
    case 'primary-bot':
      return t('pipelineLibrary.scope.primaryBot', 'Primary bot (Recommended)')
    case 'specific-bots':
      return t('pipelineLibrary.scope.specificBots', 'Specific bots')
    case 'project':
      return t('pipelineLibrary.scope.project', 'Project')
    case 'global':
      return t('pipelineLibrary.scope.global', 'Global')
  }
}

export function pipelineScopeShortLabel(scope: PipelineScope, t: Translate): string {
  switch (scope) {
    case 'primary-bot':
      return t('pipelineLibrary.scopeShort.primaryBot', 'Primary bot')
    case 'specific-bots':
      return t('pipelineLibrary.scopeShort.specificBots', 'Specific bots')
    case 'project':
      return t('pipelineLibrary.scopeShort.project', 'Project')
    case 'global':
      return t('pipelineLibrary.scopeShort.global', 'Global')
  }
}

import { defineMethod } from '../../core'
import {
  PipelineLibraryApproveDraftParams,
  PipelineLibraryCreateDraftParams,
  PipelineLibraryDeleteParams,
  PipelineLibraryDiscardDraftParams,
  PipelineLibraryListParams,
  PipelineLibraryRenderLaunchPromptParams,
  PipelineLibrarySetEnabledParams,
  PipelineLibraryUpdateDraftParams
} from '../../../../../shared/rpc-contract/pipeline-library/pipeline-library-params'
import { getDefaultPipelineLibraryService } from '../../../../pipeline-library/pipeline-library-service'

export const PIPELINE_LIBRARY_METHODS = [
  defineMethod({
    name: 'pipelineLibrary.list',
    permission: 'workspace',
    share: 'not-shared',
    params: PipelineLibraryListParams,
    handler: async (params) => getDefaultPipelineLibraryService().list(params)
  }),
  defineMethod({
    name: 'pipelineLibrary.createDraft',
    permission: 'skills-admin',
    share: 'not-shared',
    params: PipelineLibraryCreateDraftParams,
    handler: async (params) => getDefaultPipelineLibraryService().createDraft(params)
  }),
  defineMethod({
    name: 'pipelineLibrary.updateDraft',
    permission: 'skills-admin',
    share: 'not-shared',
    params: PipelineLibraryUpdateDraftParams,
    handler: async (params) => getDefaultPipelineLibraryService().updateDraft(params)
  }),
  defineMethod({
    name: 'pipelineLibrary.approveDraft',
    permission: 'skills-admin',
    share: 'not-shared',
    params: PipelineLibraryApproveDraftParams,
    handler: async (params) => getDefaultPipelineLibraryService().approveDraft(params)
  }),
  defineMethod({
    name: 'pipelineLibrary.discardDraft',
    permission: 'skills-admin',
    share: 'not-shared',
    params: PipelineLibraryDiscardDraftParams,
    handler: async (params) => getDefaultPipelineLibraryService().discardDraft(params.slug)
  }),
  defineMethod({
    name: 'pipelineLibrary.setEnabled',
    permission: 'skills-admin',
    share: 'not-shared',
    params: PipelineLibrarySetEnabledParams,
    handler: async (params) => getDefaultPipelineLibraryService().setEnabled(params)
  }),
  defineMethod({
    name: 'pipelineLibrary.deletePipeline',
    permission: 'skills-admin',
    share: 'not-shared',
    params: PipelineLibraryDeleteParams,
    handler: async (params) => getDefaultPipelineLibraryService().deletePipeline(params.slug)
  }),
  defineMethod({
    name: 'pipelineLibrary.renderLaunchPrompt',
    permission: 'workspace',
    share: 'not-shared',
    params: PipelineLibraryRenderLaunchPromptParams,
    handler: async (params) => getDefaultPipelineLibraryService().renderLaunchPrompt(params)
  })
] as const

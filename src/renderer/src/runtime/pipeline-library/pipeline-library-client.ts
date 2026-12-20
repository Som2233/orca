import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  PipelineApproveDraftInput,
  PipelineCreateDraftInput,
  PipelineEntry,
  PipelineLibraryListResult,
  PipelineRenderLaunchPromptInput,
  PipelineRenderLaunchPromptResult,
  PipelineSetEnabledInput,
  PipelineUpdateDraftInput
} from '../../../../shared/pipeline-library/pipeline-library-types'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

export type PipelineLibraryClient = {
  list: (query?: string) => Promise<PipelineLibraryListResult>
  createDraft: (input: PipelineCreateDraftInput) => Promise<PipelineEntry>
  updateDraft: (input: PipelineUpdateDraftInput) => Promise<PipelineEntry>
  approveDraft: (input: PipelineApproveDraftInput) => Promise<PipelineEntry>
  discardDraft: (slug: string) => Promise<{ slug: string; discarded: boolean }>
  setEnabled: (input: PipelineSetEnabledInput) => Promise<PipelineEntry>
  deletePipeline: (
    slug: string
  ) => Promise<{ slug: string; deleted: boolean; state: 'active' | 'disabled' }>
  renderLaunchPrompt: (
    input: PipelineRenderLaunchPromptInput
  ) => Promise<PipelineRenderLaunchPromptResult>
}

export function createPipelineLibraryRpcClient(target: RuntimeClientTarget): PipelineLibraryClient {
  return {
    list: (query) =>
      callRuntimeRpc<PipelineLibraryListResult>(
        target,
        'pipelineLibrary.list',
        query ? { query } : {}
      ),
    createDraft: (input) =>
      callRuntimeRpc<PipelineEntry>(target, 'pipelineLibrary.createDraft', input),
    updateDraft: (input) =>
      callRuntimeRpc<PipelineEntry>(target, 'pipelineLibrary.updateDraft', input),
    approveDraft: (input) =>
      callRuntimeRpc<PipelineEntry>(target, 'pipelineLibrary.approveDraft', input),
    discardDraft: (slug) =>
      callRuntimeRpc<{ slug: string; discarded: boolean }>(target, 'pipelineLibrary.discardDraft', {
        slug
      }),
    setEnabled: (input) =>
      callRuntimeRpc<PipelineEntry>(target, 'pipelineLibrary.setEnabled', input),
    deletePipeline: (slug) =>
      callRuntimeRpc<{ slug: string; deleted: boolean; state: 'active' | 'disabled' }>(
        target,
        'pipelineLibrary.deletePipeline',
        { slug }
      ),
    renderLaunchPrompt: (input) =>
      callRuntimeRpc<PipelineRenderLaunchPromptResult>(
        target,
        'pipelineLibrary.renderLaunchPrompt',
        input
      )
  }
}

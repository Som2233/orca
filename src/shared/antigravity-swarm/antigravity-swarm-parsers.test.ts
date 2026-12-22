import { describe, expect, it } from 'vitest'
import {
  computeSwarmProgress,
  isSwarmRoleWorker,
  parseSwarmAnchor,
  parseSwarmMembers,
  parseSwarmPlan,
  parseSwarmViewSummary,
  SWARM_VIEW_MAX_BYTES,
  swarmRoleOf
} from './antigravity-swarm-parsers'
import {
  computeSwarmStepFailure,
  computeSwarmSystemAttention,
  deriveSwarmMemberStatus,
  summarizeSwarmTranscriptStatus,
  SWARM_STEP_ERROR_SETTLE_MS,
  SWARM_STUCK_MS
} from './antigravity-swarm-transcript-status'
import { isAntigravitySwarmWorktreePath } from '../worktree/visibility/agent-scratch-worktrees'
import { sessionSlashCommandSuggestions } from '../native-chat/input/commands/native-chat-slash-commands'
import { localizeAntigravitySlashCommandDescription } from '../native-chat/input/commands/antigravity-slash-command-descriptions'

describe('antigravity-swarm parsers & status derivation', () => {
  it('parses swarm.json local vs remote anchors and enforces 4 KB limit', () => {
    expect(parseSwarmAnchor(JSON.stringify({ backend: 'local', swarm_id: 's1' }))).toEqual({
      backend: 'local',
      swarmId: 's1',
      db: '',
      isLocal: true
    })
    expect(
      parseSwarmAnchor(JSON.stringify({ backend: 'cloud', swarm_id: 's2', db: 'prod' }))
    ).toEqual({
      backend: 'cloud',
      swarmId: 's2',
      db: 'prod',
      isLocal: false
    })
    expect(parseSwarmAnchor('x'.repeat(5000))).toBeNull()
  })

  it('parses members.json with role-worker classification, models, and kill flags', () => {
    const parsed = parseSwarmMembers(
      JSON.stringify({
        title: 'Refactor auth',
        members: {
          coordinator: {
            conversation_id: 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            applied_model: 'gemini-pro',
            wake_mode: ''
          },
          'monitor-1': {
            conversation_id: 'bbbb2222-cccc-4ddd-8eee-ffffffffffff',
            model: 'gemini-flash',
            wake_mode: 'mentions'
          },
          backend: {
            conversation_id: 'cccc3333-dddd-4eee-8fff-000000000000',
            role: 'worker',
            desired_model: 'gemini-pro',
            wake_mode: 'mentions',
            phase: 'KILLED'
          }
        }
      })
    )
    expect(parsed?.title).toBe('Refactor auth')
    expect(parsed?.members.coordinator?.role).toBe('coordinator')
    expect(parsed?.members.coordinator?.model).toBe('gemini-pro')
    expect(parsed?.members['monitor-1']?.role).toBe('monitor')
    expect(parsed?.members['monitor-1']?.roleWorker).toBe(true)
    expect(parsed?.members.backend?.killed).toBe(true)
    expect(swarmRoleOf('narrator-2')).toBe('narrator')
    expect(isSwarmRoleWorker('narrator-2')).toBe(true)
  })

  it('sanitizes view.json under 64 KB cap and computes progress from workstreams or plan tasks', () => {
    const oversized = JSON.stringify({ headline: 'a'.repeat(SWARM_VIEW_MAX_BYTES + 10) })
    expect(parseSwarmViewSummary(oversized)).toEqual({ ok: false, error: 'too_large' })

    const viewRes = parseSwarmViewSummary(
      JSON.stringify({
        goal: { title: 'Ship v2', line: 'Complete migration' },
        workstreams: [
          { title: 'API', state: 'done', owners: ['backend'] },
          { title: 'UI', state: 'active', owners: ['frontend'] },
          { title: 'Docs', state: 'unknown-state' }
        ],
        reel: { frames: [{ path: '/ignored.png' }] }
      })
    )
    expect(viewRes.ok).toBe(true)
    if (viewRes.ok) {
      expect(viewRes.value.workstreams).toHaveLength(3)
      expect(viewRes.value.workstreams[2]?.state).toBe('queued')
      expect(computeSwarmProgress({ view: viewRes.value, plan: null })).toEqual({
        done: 1,
        total: 3,
        percent: 33
      })
    }

    const plan = parseSwarmPlan(
      JSON.stringify({
        goal: { title: 'Plan Goal', line: 'Step by step' },
        tasks: { t1: 'done: setup', t2: '[x] migrate', t3: 'pending tests' }
      })
    )
    expect(computeSwarmProgress({ view: null, plan })).toEqual({
      done: 2,
      total: 3,
      percent: 67
    })
  })

  it('derives working/waiting status, background command preservation, structured reasonCodes without hardcoded English fallbacks, and attention', () => {
    const now = 1_000_000
    const runningBg = summarizeSwarmTranscriptStatus(
      [
        JSON.stringify({
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { IsDaemon: 'false' } }]
        }),
        JSON.stringify({
          step_index: 1,
          type: 'GENERIC',
          status: 'RUNNING',
          content: 'Running background task with task id: task-bg-1'
        }),
        JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', tool_calls: [], content: 'wait' })
      ],
      now - SWARM_STUCK_MS - 1_000
    )
    expect(runningBg.background).toBe(true)
    expect(runningBg.idle).toBe(false)
    expect(deriveSwarmMemberStatus({ killed: false, wakeMode: 'mentions' }, runningBg)).toBe(
      'working'
    )

    const quotaSummary = summarizeSwarmTranscriptStatus(
      [
        JSON.stringify({
          step_index: 0,
          type: 'ERROR_MESSAGE',
          status: 'ERROR',
          error: '429 RESOURCE_EXHAUSTED'
        })
      ],
      now - SWARM_STEP_ERROR_SETTLE_MS - 10
    )
    const failure = computeSwarmStepFailure(quotaSummary, now)
    expect(failure?.kind).toBe('quota')

    // Empty error text must emit structured reasonCode and empty text (no hardcoded English fallback).
    const emptyModelErr = summarizeSwarmTranscriptStatus(
      [JSON.stringify({ step_index: 0, type: 'ERROR_MESSAGE', status: 'ERROR', error: '' })],
      now
    )
    expect(computeSwarmStepFailure(emptyModelErr, now)).toEqual({
      kind: 'error',
      text: '',
      reasonCode: 'model_error'
    })

    const emptyStepErr = summarizeSwarmTranscriptStatus(
      [JSON.stringify({ step_index: 0, type: 'GENERIC', status: 'ERROR', error: '' })],
      now - SWARM_STEP_ERROR_SETTLE_MS - 10
    )
    expect(computeSwarmStepFailure(emptyStepErr, now)).toEqual({
      kind: 'error',
      text: '',
      reasonCode: 'step_failed'
    })

    const attention = computeSwarmSystemAttention(
      [
        {
          name: 'worker-quota',
          conversationId: 'c1',
          role: 'worker',
          killed: false,
          roleWorker: false,
          status: 'working',
          failure,
          background: false,
          transcriptMtime: now,
          replied: false,
          replyAsk: ''
        },
        {
          name: 'worker-model-err',
          conversationId: 'c4',
          role: 'worker',
          killed: false,
          roleWorker: false,
          status: 'working',
          failure: computeSwarmStepFailure(emptyModelErr, now),
          background: false,
          transcriptMtime: now,
          replied: false,
          replyAsk: ''
        },
        {
          name: 'worker-stuck',
          conversationId: 'c2',
          role: 'worker',
          killed: false,
          roleWorker: false,
          status: 'working',
          failure: null,
          background: false,
          transcriptMtime: now - SWARM_STUCK_MS - 5_000,
          replied: false,
          replyAsk: ''
        },
        {
          name: 'worker-bg',
          conversationId: 'c3',
          role: 'worker',
          killed: false,
          roleWorker: false,
          status: 'working',
          failure: null,
          background: true,
          transcriptMtime: now - SWARM_STUCK_MS - 5_000,
          replied: false,
          replyAsk: ''
        }
      ],
      now
    )
    expect(attention.map((a) => `${a.member}:${a.kind}:${a.reasonCode ?? ''}`)).toEqual([
      'worker-quota:quota:model_error',
      'worker-model-err:error:model_error',
      'worker-stuck:stuck:'
    ])
    expect(attention.find((a) => a.member === 'worker-model-err')?.detail).toBe('')
  })

  it('classifies Antigravity swarm-* scratch worktrees under real agy-sessions on Windows & POSIX without matching normal folders', () => {
    expect(
      isAntigravitySwarmWorktreePath(
        '/home/dev/.gemini/antigravity-cli/worktrees/11111111-2222-4333-8444-555555555555/swarm-worker-1'
      )
    ).toBe(true)
    expect(
      isAntigravitySwarmWorktreePath(
        'D:\\orca-data\\agy-sessions\\slot-a1b2c3\\worktrees\\11111111-2222-4333-8444-555555555555\\swarm-api'
      )
    ).toBe(true)
    expect(
      isAntigravitySwarmWorktreePath(
        '/var/lib/orca/agy-sessions/slot-a1b2c3/worktrees/v1/local/user/leaf1/swarm-api'
      )
    ).toBe(true)
    expect(isAntigravitySwarmWorktreePath('/home/dev/projects/my-app')).toBe(false)
  })

  it('formats and localizes Antigravity /swarm slash command without stray spaces before full-width parentheses', () => {
    const suggestions = sessionSlashCommandSuggestions('antigravity', [
      { name: 'swarm', kind: 'command' }
    ])
    expect(suggestions[0]).toEqual({
      name: 'swarm',
      description: 'Coordinate parallel agents (Preview & Quota Heavy)',
      argumentHint: '<task>'
    })

    const fakeZh = (key: string, fallback: string) =>
      key === 'components.native-chat.swarm.slashDescriptionWithNote'
        ? '协调多个并行智能体（预览版，配额消耗较高）'
        : key === 'components.native-chat.swarm.slashPreviewNote'
          ? '（预览版，配额消耗较高）'
          : fallback
    expect(
      localizeAntigravitySlashCommandDescription('swarm', suggestions[0]?.description, fakeZh)
    ).toBe('协调多个并行智能体（预览版，配额消耗较高）')
    expect(
      localizeAntigravitySlashCommandDescription(
        'swarm',
        'Custom swarm task (Preview & Quota Heavy)',
        fakeZh
      )
    ).toBe('Custom swarm task（预览版，配额消耗较高）')
  })
})

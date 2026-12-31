import { describe, expect, it } from 'vitest'
import {
  classifySubBotLiveState,
  isRawCommandOrToolString,
  sanitizeBotTaskText
} from './bot-natural-status'

describe('bot-natural-status', () => {
  it('detects raw shell commands, CLI invocations, paths, and JSON tool payloads', () => {
    expect(isRawCommandOrToolString('bash: cd /tmp && pnpm test')).toBe(true)
    expect(isRawCommandOrToolString('git status --short --branch')).toBe(true)
    expect(isRawCommandOrToolString('pnpm run typecheck')).toBe(true)
    expect(isRawCommandOrToolString('Set-Location C:\\workspace')).toBe(true)
    expect(isRawCommandOrToolString('{"tool":"run_command","args":{}}')).toBe(true)
    expect(isRawCommandOrToolString('tool_call: read_file')).toBe(true)
    expect(isRawCommandOrToolString('C:\\work\\project\\src\\index.ts')).toBe(true)
  })

  it('keeps clean natural-language titles in English and Chinese', () => {
    expect(isRawCommandOrToolString('整理本周产品需求文档')).toBe(false)
    expect(isRawCommandOrToolString('Review pull request for billing flow')).toBe(false)
    expect(sanitizeBotTaskText('### 整理本周产品需求文档\n详细步骤...')).toBe(
      '整理本周产品需求文档'
    )
    expect(sanitizeBotTaskText('bash: cd /workspace && npm run build')).toBeNull()
    expect(sanitizeBotTaskText('检查登录状态 paused_auth_challenge')).toBe('检查登录状态')
    expect(sanitizeBotTaskText('复核方案 M1 探针通过 M2 盲审通过 4k 防火墙已摘要')).toBe('复核方案')
  })

  it('classifies sub-bot states with auth_challenge priority and sanitized titles', () => {
    expect(
      classifySubBotLiveState({
        hasAuthChallenge: true,
        activeTaskTitles: ['发布内容'],
        isWorkingFallback: true
      })
    ).toEqual({
      kind: 'auth_challenge',
      taskTitle: null,
      progressText: null
    })

    expect(
      classifySubBotLiveState({
        hasAuthChallenge: false,
        activeTaskTitles: ['bash: pnpm test', '核对接口返回格式'],
        liveProgressText: '已完成第一轮比对'
      })
    ).toEqual({
      kind: 'working',
      taskTitle: '核对接口返回格式',
      progressText: '已完成第一轮比对'
    })

    expect(
      classifySubBotLiveState({
        hasAuthChallenge: false,
        activeTaskTitles: ['bash: rg foo src/'],
        liveProgressText: 'git diff --stat',
        isWorkingFallback: true
      })
    ).toEqual({
      kind: 'working',
      taskTitle: null,
      progressText: null
    })

    expect(
      classifySubBotLiveState({
        hasAuthChallenge: false,
        activeTaskTitles: [],
        liveProgressText: null,
        isWorkingFallback: false
      })
    ).toEqual({
      kind: 'idle',
      taskTitle: null,
      progressText: null
    })
  })
})

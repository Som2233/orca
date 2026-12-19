import { describe, expect, it } from 'vitest'
import { assertBotGroupManager, assertBotGroupOwner } from './bot-groups'

describe('bot group RPC caller guards', () => {
  it('allows local-cli, desktop, and paired-device callers for group management', () => {
    expect(() => assertBotGroupManager({ caller: { kind: 'local-cli' } })).not.toThrow()
    expect(() => assertBotGroupManager({ caller: { kind: 'desktop' } })).not.toThrow()
    expect(() =>
      assertBotGroupManager({ caller: { kind: 'paired-device', deviceId: 'device-1' } })
    ).not.toThrow()
    expect(() =>
      assertBotGroupManager({
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
      })
    ).not.toThrow()
    expect(() => assertBotGroupManager({ caller: undefined })).toThrow(
      'Use the group chat as its human owner.'
    )
  })

  it('keeps assertBotGroupOwner restricted to desktop and paired-device callers', () => {
    expect(() => assertBotGroupOwner({ caller: { kind: 'desktop' } })).not.toThrow()
    expect(() =>
      assertBotGroupOwner({ caller: { kind: 'paired-device', deviceId: 'device-1' } })
    ).not.toThrow()
    expect(() => assertBotGroupOwner({ caller: { kind: 'local-cli' } })).toThrow(
      'Use the group chat as its human owner.'
    )
    expect(() => assertBotGroupOwner({ caller: undefined })).toThrow(
      'Use the group chat as its human owner.'
    )
  })
})

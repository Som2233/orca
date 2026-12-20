import { describe, expect, it } from 'vitest'
import {
  isBotPrimary,
  LOCAL_BOT_HOST_PREFIX,
  normalizePrimaryBotId,
  partitionPrimaryBotEntry,
  primaryBotEntryKey,
  resolvePrimaryBot,
  toPrimaryBotId
} from './bot-primary'

describe('bot-primary shared helpers', () => {
  it('normalizes persisted and untrusted primaryBotId inputs', () => {
    expect(normalizePrimaryBotId(null)).toBeNull()
    expect(normalizePrimaryBotId(undefined)).toBeNull()
    expect(normalizePrimaryBotId('')).toBeNull()
    expect(normalizePrimaryBotId('   ')).toBeNull()
    expect(normalizePrimaryBotId(123)).toBeNull()
    expect(normalizePrimaryBotId({})).toBeNull()
    expect(normalizePrimaryBotId(LOCAL_BOT_HOST_PREFIX)).toBeNull()
    expect(normalizePrimaryBotId(`${LOCAL_BOT_HOST_PREFIX}   `)).toBeNull()

    expect(normalizePrimaryBotId('uuid-1')).toBe('uuid-1')
    expect(normalizePrimaryBotId('  uuid-1  ')).toBe('uuid-1')
    expect(normalizePrimaryBotId('local/uuid-1')).toBe('uuid-1')
    expect(normalizePrimaryBotId('  local/ uuid-1  ')).toBe('uuid-1')
    expect(normalizePrimaryBotId('runtime:env-a/uuid-1')).toBe('runtime:env-a/uuid-1')
    expect(normalizePrimaryBotId('  runtime:env-a/uuid-1  ')).toBe('runtime:env-a/uuid-1')
  })

  it('converts local and paired remote bots cleanly without cross-host collisions', () => {
    const localBot = { id: 'uuid-1', hostId: 'local' }
    const bareLocalBot = { id: 'uuid-1' }
    const remoteBotA = { id: 'uuid-1', hostId: 'runtime:env-a' }
    const remoteBotB = { id: 'uuid-1', hostId: 'runtime:env-b' }

    expect(toPrimaryBotId(localBot)).toBe('uuid-1')
    expect(toPrimaryBotId(bareLocalBot)).toBe('uuid-1')
    expect(toPrimaryBotId(remoteBotA)).toBe('runtime:env-a/uuid-1')
    expect(toPrimaryBotId({ id: '   ', hostId: 'local' })).toBe('')

    expect(primaryBotEntryKey(null)).toBeNull()
    expect(primaryBotEntryKey(undefined)).toBeNull()
    expect(primaryBotEntryKey('')).toBeNull()
    expect(primaryBotEntryKey('uuid-1')).toBe('local/uuid-1')
    expect(primaryBotEntryKey('local/uuid-1')).toBe('local/uuid-1')
    expect(primaryBotEntryKey('runtime:env-a/uuid-1')).toBe('runtime:env-a/uuid-1')

    expect(isBotPrimary('uuid-1', localBot)).toBe(true)
    expect(isBotPrimary('local/uuid-1', localBot)).toBe(true)
    expect(isBotPrimary('uuid-1', remoteBotA)).toBe(false)
    expect(isBotPrimary('runtime:env-a/uuid-1', remoteBotA)).toBe(true)
    expect(isBotPrimary('runtime:env-a/uuid-1', remoteBotB)).toBe(false)
    expect(isBotPrimary('runtime:env-a/uuid-1', localBot)).toBe(false)
    expect(isBotPrimary(null, localBot)).toBe(false)

    const bots = [localBot, remoteBotA, remoteBotB]
    expect(resolvePrimaryBot(bots, 'uuid-1')).toBe(localBot)
    expect(resolvePrimaryBot(bots, 'local/uuid-1')).toBe(localBot)
    expect(resolvePrimaryBot(bots, 'runtime:env-a/uuid-1')).toBe(remoteBotA)
    expect(resolvePrimaryBot(bots, 'runtime:env-b/uuid-1')).toBe(remoteBotB)
    expect(resolvePrimaryBot(bots, 'runtime:env-c/uuid-1')).toBeNull()
    expect(resolvePrimaryBot(bots, null)).toBeNull()
  })

  it('partitions primary bot entry cleanly and passes through on zero-state or stale IDs', () => {
    const entries = [
      { id: 'local/alpha', label: 'Alpha' },
      { id: 'local/beta', label: 'Beta' },
      { id: 'runtime:env-a/alpha', label: 'Remote Alpha' }
    ]

    expect(partitionPrimaryBotEntry(entries, null)).toEqual({
      primary: null,
      rest: entries
    })
    expect(partitionPrimaryBotEntry(entries, 'missing')).toEqual({
      primary: null,
      rest: entries
    })
    expect(partitionPrimaryBotEntry([], 'alpha')).toEqual({
      primary: null,
      rest: []
    })

    expect(partitionPrimaryBotEntry(entries, 'beta')).toEqual({
      primary: entries[1],
      rest: [entries[0], entries[2]]
    })
    expect(partitionPrimaryBotEntry(entries, 'local/beta')).toEqual({
      primary: entries[1],
      rest: [entries[0], entries[2]]
    })
    expect(partitionPrimaryBotEntry(entries, 'runtime:env-a/alpha')).toEqual({
      primary: entries[2],
      rest: [entries[0], entries[1]]
    })
  })
})

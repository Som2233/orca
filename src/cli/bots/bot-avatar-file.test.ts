import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  BOT_AVATAR_CLI_MAX_BYTES,
  buildBotAvatarUploadParams,
  getAvatarFlag,
  mapBotAvatarUploadError,
  readBotAvatarPng,
  validateBotAvatarPngBytes
} from './bot-avatar-file'

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const

function makePngBuffer(width: number, height: number, totalBytes = 64): Buffer {
  const buf = Buffer.alloc(Math.max(33, totalBytes))
  PNG_SIGNATURE.forEach((byte, index) => {
    buf[index] = byte
  })
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

describe('bot-avatar-file', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-bot-avatar-file-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('parses --avatar flag presence and rejects missing or blank values', () => {
    expect(getAvatarFlag(new Map())).toBeUndefined()
    expect(getAvatarFlag(new Map([['avatar', 'icon.png']]))).toBe('icon.png')
    for (const invalidValue of [true, '', '   '] as const) {
      expect(() => getAvatarFlag(new Map([['avatar', invalidValue]]))).toThrowError(
        new RuntimeClientError('invalid_argument', 'Missing --avatar <path-to-png>.')
      )
    }
  })

  it('accepts valid 512x512 and 2000x2000 PNGs and exact size budget boundary', async () => {
    const minPng = makePngBuffer(512, 512)
    const minPath = join(dir, 'min.png')
    await writeFile(minPath, minPng)
    expect(await readBotAvatarPng(minPath)).toBe(minPng.toString('base64'))

    const maxDimPng = makePngBuffer(2000, 2000)
    const maxDimPath = join(dir, 'max-dim.png')
    await writeFile(maxDimPath, maxDimPng)
    expect(await readBotAvatarPng(maxDimPath)).toBe(maxDimPng.toString('base64'))

    const exactBudgetPng = makePngBuffer(512, 512, BOT_AVATAR_CLI_MAX_BYTES)
    const exactBudgetPath = join(dir, 'exact-budget.png')
    await writeFile(exactBudgetPath, exactBudgetPng)
    expect(await readBotAvatarPng(exactBudgetPath)).toBe(exactBudgetPng.toString('base64'))
  })

  it('resolves paths with spaces and Unicode characters (absolute and relative)', async () => {
    const nestedDir = join(dir, '测试 头像')
    await mkdir(nestedDir, { recursive: true })
    const png = makePngBuffer(512, 512)
    const filePath = join(nestedDir, '图标 01.png')
    await writeFile(filePath, png)

    expect(await readBotAvatarPng(filePath)).toBe(png.toString('base64'))
    expect(await readBotAvatarPng(join('测试 头像', '图标 01.png'), dir)).toBe(
      png.toString('base64')
    )
  })

  it('rejects missing files, directories, and oversized files before upload', async () => {
    await expect(readBotAvatarPng(join(dir, 'does-not-exist.png'))).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('file not found')
    })

    await expect(readBotAvatarPng(dir)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('not a file')
    })

    const oversizePath = join(dir, 'oversize.png')
    await writeFile(oversizePath, makePngBuffer(512, 512, BOT_AVATAR_CLI_MAX_BYTES + 1))
    await expect(readBotAvatarPng(oversizePath)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/573 KB.*572 KB.*512 px.*bot settings/i)
    })

    expect(() =>
      validateBotAvatarPngBytes(makePngBuffer(512, 512, BOT_AVATAR_CLI_MAX_BYTES + 1))
    ).toThrowError(/572 KB/)
  })

  it('rejects JPEG, arbitrary bytes, empty files, and out-of-range or non-square PNGs', async () => {
    const jpegPath = join(dir, 'photo.jpg')
    await writeFile(jpegPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))
    await expect(readBotAvatarPng(jpegPath)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringMatching(/not a JPEG.*PNG.*bot settings/i)
    })

    const textPath = join(dir, 'fake.png')
    await writeFile(textPath, 'not a png image')
    await expect(readBotAvatarPng(textPath)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('valid PNG')
    })

    const emptyPath = join(dir, 'empty.png')
    await writeFile(emptyPath, Buffer.alloc(0))
    await expect(readBotAvatarPng(emptyPath)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('valid PNG')
    })

    for (const [width, height] of [
      [512, 600],
      [256, 256],
      [2048, 2048]
    ] as const) {
      const badPath = join(dir, `${width}x${height}.png`)
      await writeFile(badPath, makePngBuffer(width, height))
      await expect(readBotAvatarPng(badPath)).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining(`${width}x${height} px`)
      })
    }
  })

  it('builds upload params with optimistic concurrency revision and optional epoch', () => {
    expect(buildBotAvatarUploadParams({ id: 'bot:1' }, 'AAAA')).toEqual({
      botId: 'bot:1',
      png: 'AAAA',
      expectedAvatarRevision: 0
    })

    const epoch = '11111111-1111-4111-8111-111111111111'
    expect(
      buildBotAvatarUploadParams(
        { id: 'bot:1', avatarRevision: 4, avatarRevisionEpoch: epoch },
        'BBBB'
      )
    ).toEqual({
      botId: 'bot:1',
      png: 'BBBB',
      expectedAvatarRevision: 4,
      expectedAvatarEpoch: epoch
    })
  })

  it('maps bot_avatar_changed and bot_avatar_invalid RPC errors and preserves other errors', () => {
    const changed = mapBotAvatarUploadError(
      new RuntimeClientError('bot_avatar_changed', 'bot_avatar_changed')
    )
    expect(changed).toBeInstanceOf(RuntimeClientError)
    expect(changed).toMatchObject({
      code: 'bot_avatar_changed',
      message: expect.stringMatching(/changed while.*left untouched.*Run the command again/i)
    })

    const invalid = mapBotAvatarUploadError(
      new RuntimeClientError('bot_avatar_invalid', 'bot_avatar_invalid')
    )
    expect(invalid).toBeInstanceOf(RuntimeClientError)
    expect(invalid).toMatchObject({
      code: 'bot_avatar_invalid',
      message: expect.stringMatching(/512.*2000 px.*572 KB/i)
    })

    const other = new RuntimeClientError('runtime_unavailable', 'offline')
    expect(mapBotAvatarUploadError(other)).toBe(other)
  })
})

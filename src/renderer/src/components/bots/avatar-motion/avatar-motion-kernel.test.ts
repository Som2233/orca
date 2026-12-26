import { describe, expect, it } from 'vitest'
import { validateAvatarRigManifest } from '../../../../../shared/bots/bot-avatar-rig-validation'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  asymmetricBlinkWave,
  followStep,
  hashBotSeed,
  pointerGaze,
  readingSaccadeAt,
  Spring1D
} from './avatar-motion-kernel'
import { computeAvatarPose } from './avatar-motion-pose'
import {
  DONE_CELEBRATION_WINDOW_MS,
  deriveBotAvatarState,
  deriveBotAvatarStateFromRuntime
} from './avatar-motion-state'
import { drawFlagshipRigLayers, type LoadedAvatarRig } from './avatar-rig-layer-draw'
import { computeDoneCelebrationRemainingMs } from './use-bot-avatar-live-state'

function makeEntry(overrides: Partial<AgentStatusEntry>): AgentStatusEntry {
  return {
    state: 'working',
    prompt: 'test',
    updatedAt: 1000,
    stateStartedAt: 1000,
    paneKey: 'tab:leaf',
    stateHistory: [],
    ...overrides
  }
}

describe('deriveBotAvatarState & runtime mapping', () => {
  it('enforces OBA 6-state priority order and 5-second done celebration window', () => {
    expect(deriveBotAvatarState({ needsYouCount: 1, isWorking: true, hasWaiting: true })).toBe(
      'blocked'
    )
    expect(deriveBotAvatarState({ hasFailed: true, isWorking: true })).toBe('blocked')
    expect(deriveBotAvatarState({ paused: true, isWorking: true })).toBe('idle')
    expect(deriveBotAvatarState({ isWorking: true, isThinking: true, hasWaiting: true })).toBe(
      'working'
    )
    expect(deriveBotAvatarState({ isThinking: true, hasWaiting: true })).toBe('thinking')
    expect(deriveBotAvatarState({ hasWaiting: true, lastCompletedAt: 1000, nowMs: 1200 })).toBe(
      'waiting'
    )
    expect(
      deriveBotAvatarState({
        lastCompletedAt: 1000,
        nowMs: 1000 + DONE_CELEBRATION_WINDOW_MS - 1
      })
    ).toBe('done')
    expect(
      deriveBotAvatarState({
        lastCompletedAt: 1000,
        nowMs: 1000 + DONE_CELEBRATION_WINDOW_MS
      })
    ).toBe('idle')
  })

  it('distinguishes thinking (pre-tool/output) from working (tool or streaming) in AgentStatusEntry', () => {
    const thinking = deriveBotAvatarStateFromRuntime({
      entries: [makeEntry({ state: 'working' })],
      nowMs: 2000
    })
    expect(thinking.state).toBe('thinking')

    const working = deriveBotAvatarStateFromRuntime({
      entries: [makeEntry({ state: 'working', toolName: 'Edit' })],
      nowMs: 2000
    })
    expect(working.state).toBe('working')

    const blocked = deriveBotAvatarStateFromRuntime({
      entries: [makeEntry({ state: 'waiting' })],
      nowMs: 2000
    })
    expect(blocked.state).toBe('blocked')

    const done = deriveBotAvatarStateFromRuntime({
      entries: [makeEntry({ state: 'done', turnEndedAt: 5000 })],
      nowMs: 7000
    })
    expect(done.state).toBe('done')

    // Tolerates slightly ahead remote clock (up to 30s) without skipping the 5s done window.
    expect(computeDoneCelebrationRemainingMs(14_000, 10_000)).toBe(DONE_CELEBRATION_WINDOW_MS)
    expect(computeDoneCelebrationRemainingMs(10_000, 12_000)).toBe(3000)
    expect(computeDoneCelebrationRemainingMs(10_000, 16_000)).toBe(0)
    expect(computeDoneCelebrationRemainingMs(50_000, 10_000)).toBe(0)
  })
})

describe('OBA math kernel & v1.2 smoothness guarantees', () => {
  it('produces asymmetric blink peaking at 42% with softer opening tail', () => {
    expect(asymmetricBlinkWave(0)).toBe(0)
    expect(asymmetricBlinkWave(1)).toBe(0)
    expect(asymmetricBlinkWave(0.42)).toBeCloseTo(1, 5)
    // Cubic ease-out tail at 75% elapsed stays gentler than linear closure
    expect(asymmetricBlinkWave(0.75)).toBeGreaterThan(0)
    expect(asymmetricBlinkWave(0.75)).toBeLessThan(0.25)
  })

  it('keeps followStep refresh-rate independent (1x16ms matches 2x8ms)', () => {
    const target = { x: 0.75, y: -0.45 }
    const oneStep = followStep({ x: 0, y: 0, attention: 0 }, target, 0.016, 0.14, false)
    const half1 = followStep({ x: 0, y: 0, attention: 0 }, target, 0.008, 0.14, false)
    const half2 = followStep(half1, target, 0.008, 0.14, false)
    expect(oneStep.x).toBeCloseTo(half2.x, 6)
    expect(oneStep.y).toBeCloseTo(half2.y, 6)
    expect(oneStep.attention).toBeCloseTo(half2.attention, 6)
  })

  it('soft-saturates pointerGaze strictly inside unit circle and keeps springs bounded', () => {
    const midGaze = pointerGaze({ x: 300, y: -120 }, { left: 100, top: 100, width: 44, height: 44 })
    expect(Math.hypot(midGaze.x, midGaze.y)).toBeGreaterThan(0.5)
    expect(Math.hypot(midGaze.x, midGaze.y)).toBeLessThan(1)
    const farGaze = pointerGaze(
      { x: 5000, y: -4000 },
      { left: 100, top: 100, width: 44, height: 44 }
    )
    expect(Math.hypot(farGaze.x, farGaze.y)).toBeLessThanOrEqual(1)

    const spring = new Spring1D(150, 15)
    spring.impulse(9999)
    for (let i = 0; i < 60; i += 1) {
      const val = spring.step(0, 1 / 60, false)
      expect(Number.isFinite(val)).toBe(true)
    }
    expect(Math.abs(spring.pos)).toBeLessThan(2)
    expect(hashBotSeed('bot-a')).not.toBe(hashBotSeed('bot-b'))

    const [rx, ry] = readingSaccadeAt(42, 1.1, 'reading')
    expect(Math.abs(rx)).toBeLessThanOrEqual(0.88)
    expect(Math.abs(ry)).toBeLessThanOrEqual(0.48)
  })
})

describe('drawFlagshipRigLayers exact 8-step Z-order', () => {
  function runDrawOrder(ahogeZOrder: 'back' | 'front'): string[] {
    const validated = validateAvatarRigManifest({
      version: 1.2,
      canvas: { width: 512, height: 512 },
      defaultLiveEyes: 'left-only',
      ahogeZOrder,
      pivots: {
        headCenter: { x: 256, y: 280 },
        earLeft: { x: 110, y: 140 },
        earRight: { x: 390, y: 140 },
        ahoge: { x: 260, y: 100 }
      },
      eyes: {
        left: { centerX: 160, centerY: 300, maxOffsetX: 7, maxOffsetY: 4 }
      },
      layers: {
        baseHeadEyesEmpty: 'base.png',
        earLeft: 'ear_l.png',
        earRight: 'ear_r.png',
        ahoge: 'ahoge.png',
        eyeMaskLeft: 'mask_l.png',
        irisLeft: 'iris_l.png',
        eyeMaskRight: 'mask_r_blank.png',
        irisRight: 'iris_r_blank.png',
        lashesBangsTop: 'lashes.png',
        foregroundTop: 'glasses.png'
      },
      expressions: {
        focus: { file: 'expr_focus.png', keepsLiveEyes: true }
      }
    })
    if (!validated.ok) {
      throw new Error(validated.reason)
    }
    const drawn: string[] = []
    const images: Record<string, HTMLImageElement> = {}
    for (const file of validated.files) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spy records drawImage order using tagged stand-in objects
      images[file] = { __tag: file } as unknown as HTMLImageElement
    }
    const rig: LoadedAvatarRig = { manifest: validated.manifest, images, revision: 1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal canvas stub for recording offscreen drawImage calls in unit test
    const scratchCanvas = {
      width: 512,
      height: 512,
      __tag: 'eye_scratch'
    } as unknown as HTMLCanvasElement
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal 2D context stub recording drawImage order in unit test
    const scratchCtx = {
      globalCompositeOperation: 'source-over',
      clearRect: () => {},
      drawImage: (img: { __tag?: string }) => {
        if (img?.__tag) {
          drawn.push(`scratch:${img.__tag}`)
        }
      }
    } as unknown as CanvasRenderingContext2D
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal 2D context stub recording Z-order draw calls in unit test
    const mainCtx = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      drawImage: (img: { __tag?: string }) => {
        if (img?.__tag) {
          drawn.push(img.__tag)
        }
      }
    } as unknown as CanvasRenderingContext2D

    drawFlagshipRigLayers({
      ctx: mainCtx,
      rig,
      pose: computeAvatarPose('working', 1, 1, 1),
      headLookTx: 0,
      headLookTy: 0,
      headLookRoll: 0,
      gx: 0.2,
      gy: 0,
      earL: 2,
      earR: -2,
      ahoge: 1,
      earLVel: 0,
      earRVel: 0,
      ahogeVel: 0,
      effectiveExpr: 'focus',
      blinkStrength: 0,
      sizeCss: 44,
      virtualSize: 512,
      getEyeScratch: () => ({ canvas: scratchCanvas, ctx: scratchCtx })
    })
    return drawn
  }

  it('draws back ahoge -> base -> left-only iris -> lashes -> expr -> ears -> foregroundTop', () => {
    expect(runDrawOrder('back')).toEqual([
      'ahoge.png',
      'base.png',
      'scratch:iris_l.png',
      'scratch:mask_l.png',
      'eye_scratch',
      'lashes.png',
      'expr_focus.png',
      'ear_l.png',
      'ear_r.png',
      'glasses.png'
    ])
  })

  it('draws front ahoge after ears and still beneath foregroundTop', () => {
    expect(runDrawOrder('front')).toEqual([
      'base.png',
      'scratch:iris_l.png',
      'scratch:mask_l.png',
      'eye_scratch',
      'lashes.png',
      'expr_focus.png',
      'ear_l.png',
      'ear_r.png',
      'ahoge.png',
      'glasses.png'
    ])
  })

  it('keeps live eyes visible at blink peak when expressions.blink is omitted', () => {
    const validated = validateAvatarRigManifest({
      version: 1.2,
      canvas: { width: 512, height: 512 },
      pivots: { headCenter: { x: 256, y: 280 } },
      eyes: { left: { centerX: 160, centerY: 300, maxOffsetX: 7, maxOffsetY: 4 } },
      layers: {
        baseHeadEyesEmpty: 'base.png',
        eyeMaskLeft: 'mask_l.png',
        irisLeft: 'iris_l.png'
      }
    })
    if (!validated.ok) {
      throw new Error(validated.reason)
    }
    const drawn: string[] = []
    const images: Record<string, HTMLImageElement> = {}
    for (const file of validated.files) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test spy records drawImage order using tagged stand-in objects
      images[file] = { __tag: file } as unknown as HTMLImageElement
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal canvas stub in unit test
    const scratchCanvas = {
      width: 512,
      height: 512,
      __tag: 'eye_scratch'
    } as unknown as HTMLCanvasElement
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal 2D context stub in unit test
    const scratchCtx = {
      globalCompositeOperation: 'source-over',
      clearRect: () => {},
      drawImage: (img: { __tag?: string }) => {
        if (img?.__tag) {
          drawn.push(`scratch:${img.__tag}`)
        }
      }
    } as unknown as CanvasRenderingContext2D
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal 2D context stub in unit test
    const mainCtx = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      drawImage: (img: { __tag?: string }) => {
        if (img?.__tag) {
          drawn.push(img.__tag)
        }
      }
    } as unknown as CanvasRenderingContext2D

    drawFlagshipRigLayers({
      ctx: mainCtx,
      rig: { manifest: validated.manifest, images, revision: 1 },
      pose: computeAvatarPose('idle', 1, 1, 1),
      headLookTx: 0,
      headLookTy: 0,
      headLookRoll: 0,
      gx: 0,
      gy: 0,
      earL: 0,
      earR: 0,
      ahoge: 0,
      earLVel: 0,
      earRVel: 0,
      ahogeVel: 0,
      effectiveExpr: null,
      blinkStrength: 0.95,
      sizeCss: 44,
      virtualSize: 512,
      getEyeScratch: () => ({ canvas: scratchCanvas, ctx: scratchCtx })
    })
    expect(drawn).toContain('scratch:iris_l.png')
    expect(drawn).toContain('eye_scratch')
  })
})

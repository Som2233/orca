import { describe, expect, it } from 'vitest'
import {
  AVATAR_RIG_DONE_PARTICLE_STYLES,
  AVATAR_RIG_WORKING_STYLES,
  DEFAULT_AVATAR_RIG_MOTION,
  isSafeRigColor,
  isSafeRigPngFilename,
  listAvatarRigRenderableFiles,
  resolveLiveEyesForExpression
} from './bot-avatar-rig-contract'
import { validateAvatarRigManifest } from './bot-avatar-rig-validation'

function minimalManifest(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    character: 'demo-avatar',
    canvas: { width: 512, height: 512 },
    pivots: {
      headCenter: { x: 256, y: 280 },
      earLeft: { x: 110, y: 140 },
      earRight: { x: 390, y: 140 },
      ahoge: { x: 260, y: 110 }
    },
    eyes: {
      left: { centerX: 160, centerY: 300, maxOffsetX: 7, maxOffsetY: 4 },
      right: { centerX: 340, centerY: 300, maxOffsetX: 8, maxOffsetY: 4 }
    },
    layers: {
      baseHeadEyesEmpty: 'base_head_eyes_empty.png',
      earLeft: 'ear_left.png',
      earRight: 'ear_right.png',
      ahoge: 'ahoge.png',
      eyeMaskLeft: 'eye_mask_left.png',
      eyeMaskRight: 'eye_mask_right.png',
      irisLeft: 'iris_left.png',
      irisRight: 'iris_right.png',
      lashesBangsTop: 'lashes_bangs_top.png'
    },
    expressions: {
      blink: { file: 'expr_blink.png', keepsLiveEyes: false },
      wink: { file: 'expr_wink.png', keepsLiveEyes: 'left-only' },
      focus: { file: 'expr_focus.png', keepsLiveEyes: true }
    },
    ...overrides
  }
}

describe('validateAvatarRigManifest (Contract v1.0-v1.2)', () => {
  it('accepts v1.0 manifest and fills v1.1/v1.2 defaults', () => {
    const res = validateAvatarRigManifest(minimalManifest())
    expect(res.ok).toBe(true)
    if (!res.ok) {
      return
    }
    expect(res.manifest.version).toBe(1)
    expect(res.manifest.defaultLiveEyes).toBe('both')
    expect(res.manifest.ahogeZOrder).toBe('back')
    expect(res.manifest.motion).toEqual(DEFAULT_AVATAR_RIG_MOTION)
    expect(res.manifest.effects.workingStyle).toBe('ribbon')
    expect(res.manifest.effects.doneParticleStyle).toBe('sparkle')
  })

  it('accepts v1.2 float version, left-only eyes omitting eyes.right, front ahoge, foregroundTop, and custom motion/effects', () => {
    for (const workingStyle of AVATAR_RIG_WORKING_STYLES) {
      for (const doneParticleStyle of AVATAR_RIG_DONE_PARTICLE_STYLES) {
        const res = validateAvatarRigManifest(
          minimalManifest({
            version: 1.2,
            defaultLiveEyes: 'left-only',
            ahogeZOrder: 'front',
            eyes: {
              left: { centerX: 160, centerY: 300, maxOffsetX: 6, maxOffsetY: 4 }
            },
            layers: {
              baseHeadEyesEmpty: 'base_head_eyes_empty.png',
              ahoge: 'hat_front.png',
              eyeMaskLeft: 'eye_mask_left.png',
              irisLeft: 'iris_left.png',
              eyeMaskRight: 'eye_mask_right_blank.png',
              irisRight: 'iris_right_blank.png',
              foregroundTop: 'glasses_frame.png'
            },
            motion: {
              transitionMs: 380,
              breathePeriodSec: 4.1,
              breatheAmp: 0.9,
              gazeTauSec: 0.16,
              gazeSoftness: 1.15,
              blinkIntervalSec: 4.6,
              doubleBlinkRate: 0.2,
              blinkInMs: 140,
              earStiffness: 145,
              earDamping: 16,
              earExpressiveness: 0.85,
              ahogeBounce: 0.7,
              headFollowScale: 0.9,
              saccadeStyle: 'reading'
            },
            effects: {
              workingStyle,
              ribbonColors: ['#f472b6', '#60a5fa', '#ffffff'],
              ribbonWidth: 1.1,
              ribbonSpeed: 1.2,
              ribbonGlow: 0.7,
              doneParticleStyle,
              doneColors: ['#f472b6', '#60a5fa', '#fde047'],
              thinkingDotColor: '#c4b5fd',
              blockedRingColor: '#f59e0b',
              waitingTint: 'rgba(15, 23, 42, 0.22)'
            }
          })
        )
        expect(res.ok).toBe(true)
        if (res.ok) {
          expect(res.manifest.version).toBe(1.2)
          expect(res.manifest.defaultLiveEyes).toBe('left-only')
          expect(res.manifest.ahogeZOrder).toBe('front')
          expect(res.manifest.eyes.right).toBeUndefined()
          expect(res.manifest.layers.foregroundTop).toBe('glasses_frame.png')
          expect(res.manifest.effects.workingStyle).toBe(workingStyle)
          expect(res.manifest.effects.doneParticleStyle).toBe(doneParticleStyle)
        }
      }
    }
  })

  it('rejects unsupported major versions', () => {
    expect(validateAvatarRigManifest(minimalManifest({ version: 2 })).ok).toBe(false)
    expect(validateAvatarRigManifest(minimalManifest({ version: 0.9 })).ok).toBe(false)
    expect(validateAvatarRigManifest(minimalManifest({ version: '1.2' })).ok).toBe(false)
  })

  it('blocks path traversal, Windows reserved device names, prototype-pollution keys, and non-PNG filenames', () => {
    const badNames = [
      '../escape.png',
      'sub/layer.png',
      'sub\\layer.png',
      '/etc/passwd.png',
      'C:\\temp\\a.png',
      'avatar.svg',
      'avatar.jpg',
      'a..b.png',
      'CON.png',
      'nul.png',
      'COM1.png',
      'LPT9.png',
      'aux.extra.png'
    ]
    for (const bad of badNames) {
      expect(isSafeRigPngFilename(bad)).toBe(false)
      const res = validateAvatarRigManifest(
        minimalManifest({
          layers: { baseHeadEyesEmpty: 'base.png', foregroundTop: bad }
        })
      )
      expect(res.ok).toBe(false)
    }

    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const expressions = JSON.parse(`{"${key}":{"file":"expr_bad.png","keepsLiveEyes":false}}`)
      const res = validateAvatarRigManifest(minimalManifest({ expressions }))
      expect(res.ok).toBe(false)
    }
  })

  it('blocks unsafe color syntax and out-of-range motion/effect parameters', () => {
    expect(isSafeRigColor('#f472b6')).toBe(true)
    expect(isSafeRigColor('rgba(15, 23, 42, 0.22)')).toBe(true)
    expect(isSafeRigColor('rgb(255, 0, 128)')).toBe(true)
    expect(isSafeRigColor('url(javascript:alert(1))')).toBe(false)
    expect(isSafeRigColor('red; background:url(x)')).toBe(false)
    expect(isSafeRigColor('rgb(300, 0, 0)')).toBe(false)
    expect(isSafeRigColor('rgba(10, 20, 30)')).toBe(false)

    expect(
      validateAvatarRigManifest(minimalManifest({ effects: { workingStyle: 'unknown-style' } })).ok
    ).toBe(false)
    expect(
      validateAvatarRigManifest(
        minimalManifest({ effects: { thinkingDotColor: 'expression(alert(1))' } })
      ).ok
    ).toBe(false)
    expect(validateAvatarRigManifest(minimalManifest({ motion: { earStiffness: 9999 } })).ok).toBe(
      false
    )
  })

  it('intersects defaultLiveEyes with expression keepsLiveEyes and skips archive-only layers for rendering', () => {
    expect(resolveLiveEyesForExpression('left-only', true, true, true)).toEqual({
      left: true,
      right: false
    })
    expect(resolveLiveEyesForExpression('right-only', true, true, true)).toEqual({
      left: false,
      right: true
    })
    expect(resolveLiveEyesForExpression('left-only', 'right-only', true, true)).toEqual({
      left: false,
      right: false
    })
    expect(resolveLiveEyesForExpression('right-only', 'left-only', true, true)).toEqual({
      left: false,
      right: false
    })
    expect(resolveLiveEyesForExpression('both', 'left-only', true, true)).toEqual({
      left: true,
      right: false
    })
    expect(resolveLiveEyesForExpression('both', false, true, true)).toEqual({
      left: false,
      right: false
    })
    expect(resolveLiveEyesForExpression('both', true, true, false)).toEqual({
      left: true,
      right: false
    })

    const parsed = validateAvatarRigManifest(
      minimalManifest({
        layers: {
          baseHeadEyesEmpty: 'base.png',
          cutoutOriginal: 'cutout_original.png',
          baseHeadNoEars: 'base_head_no_ears.png',
          foregroundTop: 'glasses.png'
        }
      })
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      const renderFiles = listAvatarRigRenderableFiles(parsed.manifest)
      expect(renderFiles).not.toContain('cutout_original.png')
      expect(renderFiles).not.toContain('base_head_no_ears.png')
      expect(renderFiles).toContain('base.png')
      expect(renderFiles).toContain('glasses.png')
    }
  })
})

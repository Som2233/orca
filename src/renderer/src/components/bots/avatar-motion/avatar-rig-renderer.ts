// Unified Canvas 2D renderer for Flagship Avatar Rigs (v1.0-v1.2) and Static-Image OBA Motion Shells.
import {
  DEFAULT_AVATAR_RIG_MOTION,
  createDefaultAvatarRigEffects
} from '../../../../../shared/bots/bot-avatar-rig-contract'
import {
  asymmetricBlinkWave,
  clamp,
  followStep,
  hashBotSeed,
  mix,
  pointerGaze,
  smooth,
  Spring1D,
  type AvatarFollowState
} from './avatar-motion-kernel'
import { blendAvatarPoses, computeAvatarPose, type AvatarPose } from './avatar-motion-pose'
import { STATE_EXPRESSION_MAP, type BotAvatarMotionState } from './avatar-motion-state'
import {
  drawFrameBackdropEffects,
  drawFrameForegroundEffects,
  spawnClickBurstParticles,
  type BurstParticle
} from './avatar-motion-effects'
import {
  drawFlagshipRigLayers,
  type EyeMaskScratch,
  type LoadedAvatarRig
} from './avatar-rig-layer-draw'
import type { SharedPointerState } from './avatar-motion-scheduler'

export type { LoadedAvatarRig }

const VIRTUAL_SIZE = 512
const DEFAULT_EFFECTS = createDefaultAvatarRigEffects()

export class BotAvatarMotionEngine {
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly seed: number
  private state: BotAvatarMotionState = 'idle'
  private prevState: BotAvatarMotionState = 'idle'
  private stateChangedAt = -10
  private stateStartAt = 0
  private activeExpr: string | null = null
  private targetExpr: string | null = null
  private blinkInElapsed = 0
  private blinkInActive = false
  private winkTimer = 0
  private follow: AvatarFollowState = { x: 0, y: 0, attention: 0 }
  private readonly spEarL = new Spring1D(150, 15)
  private readonly spEarR = new Spring1D(150, 15)
  private readonly spAhoge = new Spring1D(130, 12)
  private readonly burstParticles: BurstParticle[] = []
  private eyeScratch: EyeMaskScratch | null = null
  private sizeCss = 32
  private showBadge = true

  constructor(
    private readonly canvas: HTMLCanvasElement,
    botKey: string
  ) {
    this.ctx = canvas.getContext('2d')
    this.seed = hashBotSeed(botKey)
  }

  setSizeCss(sizeCss: number): void {
    this.sizeCss = Math.max(12, Math.round(sizeCss))
  }

  setShowBadge(show: boolean): void {
    this.showBadge = show
  }

  dispose(): void {
    if (this.eyeScratch) {
      this.eyeScratch.canvas.width = 0
      this.eyeScratch.canvas.height = 0
      this.eyeScratch = null
    }
    this.burstParticles.length = 0
  }

  setState(nextState: BotAvatarMotionState, nowSec: number, rig: LoadedAvatarRig | null): void {
    if (nextState === this.state) {
      return
    }
    this.prevState = this.state
    this.state = nextState
    this.stateChangedAt = nowSec
    this.stateStartAt = nowSec
    const nextExpr = STATE_EXPRESSION_MAP[nextState]
    if (nextExpr !== this.targetExpr) {
      this.targetExpr = nextExpr
      this.blinkInElapsed = 0
      this.blinkInActive = true
    }
    const earScale = rig?.manifest.motion.earExpressiveness ?? 1
    const ahogeScale = rig?.manifest.motion.ahogeBounce ?? 1
    const [eL, eR, ah] =
      nextState === 'blocked'
        ? [170, -170, 210]
        : nextState === 'done'
          ? [145, -145, 185]
          : nextState === 'waiting'
            ? [-70, 70, 0]
            : [60, -60, 85]
    this.spEarL.impulse(eL * earScale)
    this.spEarR.impulse(eR * earScale)
    this.spAhoge.impulse(ah * ahogeScale)
    if (nextState === 'done') {
      spawnClickBurstParticles(
        this.burstParticles,
        6,
        'star',
        rig?.manifest.effects.doneColors ?? DEFAULT_EFFECTS.doneColors
      )
    }
  }

  triggerWinkAndBounce(rig: LoadedAvatarRig | null): void {
    const earScale = rig?.manifest.motion.earExpressiveness ?? 1
    const ahogeScale = rig?.manifest.motion.ahogeBounce ?? 1
    this.winkTimer = 1.45
    this.blinkInElapsed = 0
    this.blinkInActive = true
    this.spEarL.impulse(-160 * earScale)
    this.spEarR.impulse(160 * earScale)
    this.spAhoge.impulse(220 * ahogeScale)
    if (this.sizeCss >= 32) {
      spawnClickBurstParticles(
        this.burstParticles,
        6,
        'heart',
        rig?.manifest.effects.doneColors ?? DEFAULT_EFFECTS.doneColors
      )
    }
  }

  renderFrame(
    nowSec: number,
    dt: number,
    rig: LoadedAvatarRig | null,
    staticImage: HTMLImageElement | null,
    pointer: SharedPointerState,
    reduced: boolean
  ): void {
    const ctx = this.ctx
    if (!ctx) {
      return
    }
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2)
    const px = Math.max(24, Math.round(this.sizeCss * dpr))
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px
      this.canvas.height = px
    }
    const motion = rig?.manifest.motion ?? DEFAULT_AVATAR_RIG_MOTION
    const effects = rig?.manifest.effects ?? DEFAULT_EFFECTS
    this.spEarL.configure(motion.earStiffness, motion.earDamping)
    this.spEarR.configure(motion.earStiffness, motion.earDamping)
    this.spAhoge.configure(motion.earStiffness * 0.85, Math.max(6, motion.earDamping * 0.78))

    const blinkInWave = this.stepBlinkTimers(dt, motion.blinkInMs / 1000)
    const rect = pointer.active && !reduced ? this.canvas.getBoundingClientRect() : null
    const targetGaze =
      rect && rect.width > 0 && rect.height > 0
        ? pointerGaze(pointer, rect, { x: 0.5, y: 0.55 }, motion.gazeSoftness)
        : null
    this.follow = followStep(this.follow, targetGaze, dt, motion.gazeTauSec, reduced)
    const attn = smooth(this.follow.attention)
    const pose = this.computeBlendedPose(nowSec, motion, reduced)

    const followShare = this.state === 'waiting' ? 0.25 : 0.92
    const gx = clamp(mix(pose.gazeX, this.follow.x, attn * followShare), -1, 1)
    const gy = clamp(mix(pose.gazeY, this.follow.y, attn * followShare), -1, 1)
    const headFollow = reduced ? 0 : motion.headFollowScale
    const headLookRoll = this.follow.x * 2.8 * attn * headFollow
    const headLookTx = this.follow.x * 6.5 * attn * headFollow
    const headLookTy = this.follow.y * 4.5 * attn * headFollow

    if (!reduced && pointer.speed > 550 && this.sizeCss >= 44) {
      const swipe = clamp(pointer.vx * 0.03, -28, 28)
      this.spEarL.impulse(swipe * 0.4)
      this.spEarR.impulse(swipe * 0.4)
      this.spAhoge.impulse(swipe * 0.8)
    }

    const earLim = this.state === 'blocked' || this.state === 'done' || this.winkTimer > 0 ? 12 : 6
    const ahogeLim = rig?.manifest.ahogeZOrder === 'front' ? 4 : 6.5
    const fx = this.follow.x * attn
    const fy = this.follow.y * attn
    const earL = clamp(
      this.spEarL.step(clamp(pose.earL - fx * 3.2 - fy * 2, -earLim, earLim), dt, reduced),
      -earLim,
      earLim
    )
    const earR = clamp(
      this.spEarR.step(clamp(pose.earR - fx * 3.2 + fy * 2, -earLim, earLim), dt, reduced),
      -earLim,
      earLim
    )
    const ahoge = clamp(
      this.spAhoge.step(clamp(pose.ahoge - fx * 5, -ahogeLim, ahogeLim), dt, reduced),
      -ahogeLim,
      ahogeLim
    )

    const w = this.canvas.width
    const h = this.canvas.height
    ctx.clearRect(0, 0, w, h)
    ctx.save()

    const hasPerimeter =
      pose.ribbonWork > 0.02 || pose.ribbonDone > 0.02 || pose.blockedPulse > 0.02
    const marginRatio = hasPerimeter ? (this.sizeCss <= 36 ? 0.06 : 0.075) : 0.02
    const drawBox = Math.min(w, h) * (1 - marginRatio * 2)
    ctx.translate((w - drawBox) * 0.5, (h - drawBox) * 0.5)
    ctx.scale(drawBox / VIRTUAL_SIZE, drawBox / VIRTUAL_SIZE)

    drawFrameBackdropEffects(ctx, nowSec, pose, effects, this.sizeCss)
    if (rig) {
      const effectiveExpr =
        this.winkTimer > 0 && rig.manifest.expressions.wink ? 'wink' : this.activeExpr
      drawFlagshipRigLayers({
        ctx,
        rig,
        pose,
        headLookTx,
        headLookTy,
        headLookRoll,
        gx,
        gy,
        earL,
        earR,
        ahoge,
        earLVel: this.spEarL.vel,
        earRVel: this.spEarR.vel,
        ahogeVel: this.spAhoge.vel,
        effectiveExpr,
        blinkStrength: Math.max(pose.blink, blinkInWave),
        sizeCss: this.sizeCss,
        virtualSize: VIRTUAL_SIZE,
        getEyeScratch: () => this.ensureEyeScratch()
      })
    } else if (staticImage) {
      const bleed = reduced ? 1 : 1.07
      const txPct = ((pose.tx * 0.55 + headLookTx * 0.5) / VIRTUAL_SIZE) * 100
      const tyPct = ((pose.ty * 0.55 + headLookTy * 0.5) / VIRTUAL_SIZE) * 100
      const rollDeg = pose.roll * 0.6 + headLookRoll * 0.5
      staticImage.style.transform = reduced
        ? ''
        : `translate3d(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%, 0) rotate(${rollDeg.toFixed(2)}deg) scale(${(pose.sx * bleed).toFixed(4)}, ${(pose.sy * bleed).toFixed(4)})`
    }
    drawFrameForegroundEffects(
      ctx,
      nowSec,
      dt,
      this.seed,
      pose,
      effects,
      this.burstParticles,
      this.sizeCss,
      VIRTUAL_SIZE,
      reduced,
      !rig,
      this.showBadge
    )
    ctx.restore()
  }

  private stepBlinkTimers(dt: number, blinkInDur: number): number {
    let blinkInWave = 0
    if (this.blinkInActive) {
      const prevRatio = this.blinkInElapsed / blinkInDur
      this.blinkInElapsed += dt
      const ratio = this.blinkInElapsed / blinkInDur
      if (prevRatio < 0.42 && ratio >= 0.42) {
        this.activeExpr = this.targetExpr
      }
      if (ratio >= 1) {
        this.blinkInActive = false
        this.activeExpr = this.targetExpr
      } else {
        blinkInWave = asymmetricBlinkWave(ratio)
      }
    } else {
      this.activeExpr = this.targetExpr
    }
    if (this.winkTimer > 0) {
      this.winkTimer = Math.max(0, this.winkTimer - dt)
    }
    return blinkInWave
  }

  private computeBlendedPose(
    nowSec: number,
    motion: typeof DEFAULT_AVATAR_RIG_MOTION,
    reduced: boolean
  ): AvatarPose {
    const age = Math.max(0, nowSec - this.stateStartAt)
    const cur = computeAvatarPose(this.state, this.seed, nowSec, age, motion, reduced)
    const blendMs = (nowSec - this.stateChangedAt) * 1000
    if (!reduced && blendMs < motion.transitionMs && this.prevState !== this.state) {
      return blendAvatarPoses(
        computeAvatarPose(this.prevState, this.seed, nowSec, 2, motion, false),
        cur,
        smooth(blendMs / motion.transitionMs)
      )
    }
    return cur
  }

  private ensureEyeScratch(): EyeMaskScratch | null {
    if (!this.eyeScratch) {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')
      this.eyeScratch = ctx ? { canvas, ctx } : null
    }
    return this.eyeScratch
  }
}

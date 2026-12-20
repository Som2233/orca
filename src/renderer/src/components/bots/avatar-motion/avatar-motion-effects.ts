// Celebration particles, click bursts, and composite backdrop/foreground effect passes.
import type { AvatarRigEffectsConfig } from '../../../../../shared/bots/bot-avatar-rig-contract'
import { clamp, TAU } from './avatar-motion-kernel'
import type { AvatarPose } from './avatar-motion-pose'
import { drawWorkingPerimeterEffect } from './avatar-motion-working-effects'
import { drawBlockedBackAura, drawBlockedFrontRing, drawStatusBadges } from './avatar-motion-badges'

export type BurstParticle = {
  kind: 'heart' | 'star'
  x: number
  y: number
  vx: number
  vy: number
  life: number
  maxLife: number
  size: number
  color: string
  rot: number
}

function drawFourPointStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  const inner = r * 0.34
  ctx.beginPath()
  for (let i = 0; i < 8; i += 1) {
    const ang = (i * Math.PI) / 4
    const rad = i % 2 === 0 ? r : inner
    const px = cx + Math.cos(ang) * rad
    const py = cy + Math.sin(ang) * rad
    if (i === 0) {
      ctx.moveTo(px, py)
    } else {
      ctx.lineTo(px, py)
    }
  }
  ctx.closePath()
  ctx.fill()
}

function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, sz: number): void {
  ctx.beginPath()
  ctx.moveTo(x, y + sz * 0.35)
  ctx.bezierCurveTo(x - sz * 0.9, y - sz * 0.35, x - sz * 0.5, y - sz, x, y - sz * 0.38)
  ctx.bezierCurveTo(x + sz * 0.5, y - sz, x + sz * 0.9, y - sz * 0.35, x, y + sz * 0.35)
  ctx.closePath()
  ctx.fill()
}

function drawPetal(ctx: CanvasRenderingContext2D, sz: number): void {
  ctx.beginPath()
  ctx.moveTo(0, -sz)
  ctx.quadraticCurveTo(sz * 0.8, -sz * 0.15, 0, sz)
  ctx.quadraticCurveTo(-sz * 0.8, -sz * 0.15, 0, -sz)
  ctx.closePath()
  ctx.fill()
}

export function drawDoneCelebrationParticles(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  weight: number,
  effects: AvatarRigEffectsConfig,
  sizeCss: number,
  reduced: boolean
): void {
  ctx.save()
  const style = effects.doneParticleStyle
  const colors = effects.doneColors
  const tinyBoost = sizeCss <= 36 ? 1.35 : 1

  if (style === 'ring') {
    for (let i = 0; i < 2; i += 1) {
      const u = reduced ? 0.45 + i * 0.3 : (nowSec * 0.75 + i * 0.5) % 1
      ctx.beginPath()
      ctx.arc(256, 256, 190 + u * 58, 0, TAU)
      ctx.strokeStyle = colors[i % colors.length] ?? '#4ade80'
      ctx.globalAlpha = weight * (1 - u) * 0.75
      ctx.lineWidth = (7 - u * 4) * tinyBoost
      ctx.stroke()
    }
  }

  const specs = [
    { ang: 0.4, r: 222, spd: 0.75, sz: 14 },
    { ang: 1.9, r: 234, spd: -0.62, sz: 12 },
    { ang: 3.1, r: 226, spd: 0.85, sz: 15 },
    { ang: 4.5, r: 236, spd: -0.7, sz: 12 },
    { ang: 5.5, r: 218, spd: 0.9, sz: 11 }
  ]
  for (let i = 0; i < specs.length; i += 1) {
    const s = specs[i]
    const a = s.ang + (reduced ? 0 : nowSec * s.spd)
    const x = 256 + Math.cos(a) * s.r
    const y = 256 + Math.sin(a) * s.r * 0.88
    const tw = reduced ? 1 : 0.65 + 0.35 * Math.sin(nowSec * 5.5 + i * 1.7)
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(reduced ? i * 0.5 : nowSec * (i % 2 === 0 ? 1.8 : -1.5) + i)
    ctx.scale(tw, tw)
    ctx.globalAlpha = weight * 0.92
    ctx.fillStyle = colors[i % colors.length] ?? '#fde047'
    const sz = s.sz * tinyBoost
    if (style === 'petal') {
      drawPetal(ctx, sz)
    } else if (style === 'confetti') {
      ctx.fillRect(-sz * 0.75, -sz * 0.35, sz * 1.5, sz * 0.7)
    } else {
      drawFourPointStar(ctx, 0, 0, sz)
    }
    ctx.restore()
  }
  ctx.restore()
}

export function spawnClickBurstParticles(
  target: BurstParticle[],
  count: number,
  kind: 'heart' | 'star',
  colors: readonly string[]
): void {
  for (let i = 0; i < count; i += 1) {
    const ang = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7
    const spd = 48 + Math.random() * 88
    target.push({
      kind,
      x: 256 + (Math.random() - 0.5) * 160,
      y: 165 + (Math.random() - 0.5) * 90,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 35,
      life: 0,
      maxLife: 0.7 + Math.random() * 0.5,
      size: 11 + Math.random() * 9,
      color: colors[i % Math.max(1, colors.length)] ?? '#f472b6',
      rot: (Math.random() - 0.5) * 0.8
    })
  }
}

export function updateAndDrawClickBursts(
  ctx: CanvasRenderingContext2D,
  particles: BurstParticle[],
  dt: number
): void {
  if (particles.length === 0) {
    return
  }
  ctx.save()
  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i]
    p.life += dt
    if (p.life >= p.maxLife) {
      particles.splice(i, 1)
      continue
    }
    p.x += p.vx * dt
    p.y += p.vy * dt
    p.vy += 90 * dt
    const u = p.life / p.maxLife
    const alpha = u < 0.2 ? u / 0.2 : 1 - (u - 0.2) / 0.8
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(p.rot * u * 2)
    ctx.globalAlpha = clamp(alpha, 0, 1)
    ctx.fillStyle = p.color
    if (p.kind === 'heart') {
      drawHeart(ctx, 0, 0, p.size)
    } else {
      drawFourPointStar(ctx, 0, 0, p.size)
    }
    ctx.restore()
  }
  ctx.restore()
}

export function drawFrameBackdropEffects(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  pose: AvatarPose,
  effects: AvatarRigEffectsConfig,
  sizeCss: number
): void {
  if (pose.ribbonWork > 0.02) {
    drawWorkingPerimeterEffect(
      ctx,
      nowSec,
      pose.sweep,
      pose.ribbonWork,
      false,
      false,
      effects,
      sizeCss
    )
  }
  if (pose.ribbonDone > 0.02) {
    drawWorkingPerimeterEffect(
      ctx,
      nowSec,
      pose.sweep,
      pose.ribbonDone,
      true,
      false,
      effects,
      sizeCss
    )
  }
  if (pose.blockedPulse > 0.02) {
    drawBlockedBackAura(ctx, pose.blockedPulse, pose.blockedAlarm)
  }
}

export function drawFrameForegroundEffects(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  dt: number,
  seed: number,
  pose: AvatarPose,
  effects: AvatarRigEffectsConfig,
  burstParticles: BurstParticle[],
  sizeCss: number,
  virtualSize: number,
  reduced: boolean,
  isStaticShell: boolean,
  showBadge: boolean
): void {
  if (pose.waitDim > 0.02) {
    ctx.save()
    ctx.globalCompositeOperation = isStaticShell ? 'source-over' : 'source-atop'
    ctx.fillStyle = effects.waitingTint
    ctx.globalAlpha = pose.waitDim
    if (isStaticShell) {
      ctx.beginPath()
      ctx.roundRect(0, 0, virtualSize, virtualSize, 64)
      ctx.fill()
    } else {
      ctx.fillRect(0, 0, virtualSize, virtualSize)
    }
    ctx.restore()
  }
  if (pose.ribbonWork > 0.02) {
    drawWorkingPerimeterEffect(
      ctx,
      nowSec,
      pose.sweep,
      pose.ribbonWork,
      false,
      true,
      effects,
      sizeCss
    )
  }
  if (pose.ribbonDone > 0.02) {
    drawWorkingPerimeterEffect(
      ctx,
      nowSec,
      pose.sweep,
      pose.ribbonDone,
      true,
      true,
      effects,
      sizeCss
    )
  }
  if (pose.badgeDone > 0.05) {
    drawDoneCelebrationParticles(ctx, nowSec, pose.badgeDone, effects, sizeCss, reduced)
  }
  if (pose.blockedPulse > 0.02) {
    drawBlockedFrontRing(
      ctx,
      pose.blockedPulse,
      pose.blockedAlarm,
      effects.blockedRingColor,
      sizeCss
    )
  }
  updateAndDrawClickBursts(ctx, burstParticles, dt)
  if (showBadge && sizeCss >= 22) {
    drawStatusBadges(ctx, nowSec, seed, pose, effects, sizeCss, reduced)
  }
}

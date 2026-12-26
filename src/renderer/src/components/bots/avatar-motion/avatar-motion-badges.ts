// Blocked alert ring/aura and bottom-right OBA status badges for Canvas 2D avatars.
import type { AvatarRigEffectsConfig } from '../../../../../shared/bots/bot-avatar-rig-contract'
import { noise, TAU } from './avatar-motion-kernel'
import type { AvatarPose } from './avatar-motion-pose'

export function drawBlockedBackAura(
  ctx: CanvasRenderingContext2D,
  pulse: number,
  alarm: number
): void {
  ctx.save()
  const grad = ctx.createRadialGradient(256, 265, 110, 256, 265, 252)
  grad.addColorStop(0, 'rgba(239, 68, 68, 0)')
  grad.addColorStop(0.72, `rgba(249, 115, 22, ${0.18 + 0.14 * pulse})`)
  grad.addColorStop(1, `rgba(239, 68, 68, ${0.32 + 0.22 * alarm})`)
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(256, 265, 252, 0, TAU)
  ctx.fill()
  ctx.restore()
}

export function drawBlockedFrontRing(
  ctx: CanvasRenderingContext2D,
  pulse: number,
  alarm: number,
  ringColor: string,
  sizeCss: number
): void {
  ctx.save()
  const lw = sizeCss <= 36 ? 16 : 9
  ctx.strokeStyle = alarm > 0.2 ? '#ef4444' : ringColor
  ctx.globalAlpha = 0.68 + 0.3 * pulse
  ctx.lineWidth = lw
  ctx.beginPath()
  ctx.roundRect(14, 14, 484, 484, 72)
  ctx.stroke()
  ctx.restore()
}

/** Crisp bottom-right OBA status badges positioned inside the safe circle so rounded frames never clip them. */
export function drawStatusBadges(
  ctx: CanvasRenderingContext2D,
  nowSec: number,
  seed: number,
  pose: AvatarPose,
  effects: AvatarRigEffectsConfig,
  sizeCss: number,
  reduced: boolean
): void {
  const tinyBoost = sizeCss <= 28 ? 1.28 : sizeCss <= 36 ? 1.18 : sizeCss <= 64 ? 1.08 : 1
  const bx = 420
  const by = 422
  const t = reduced ? 0 : nowSec + noise(seed, 9) * 10

  if (pose.badgeThinking > 0.04) {
    ctx.save()
    ctx.translate(bx - 18 * tinyBoost, by)
    ctx.scale(tinyBoost * pose.badgeThinking, tinyBoost * pose.badgeThinking)
    ctx.fillStyle = 'rgba(24, 24, 34, 0.92)'
    ctx.strokeStyle = effects.thinkingDotColor
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.roundRect(-60, -30, 120, 60, 30)
    ctx.fill()
    ctx.stroke()
    for (let i = 0; i < 3; i += 1) {
      const p = reduced ? 0 : ((((t - i * 0.17) % 1.25) + 1.25) % 1.25) / 1.25
      const hop = p < 0.4 ? Math.sin(Math.PI * (p / 0.4)) : 0
      ctx.fillStyle = i === 1 ? (effects.ribbonColors[0] ?? '#f472b6') : effects.thinkingDotColor
      ctx.beginPath()
      ctx.arc((i - 1) * 30, -13 * hop, 10 * (1 + 0.12 * hop), 0, TAU)
      ctx.fill()
    }
    ctx.restore()
  }

  if (pose.badgeWaiting > 0.04) {
    ctx.save()
    ctx.translate(bx, by)
    ctx.scale(tinyBoost * pose.badgeWaiting, tinyBoost * pose.badgeWaiting)
    ctx.fillStyle = 'rgba(30, 41, 59, 0.94)'
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.85)'
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.arc(0, 0, 40, 0, TAU)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#fde68a'
    ctx.beginPath()
    ctx.arc(2, 0, 20, 0.25 * Math.PI, 1.75 * Math.PI, false)
    ctx.arc(11, -4, 15, 1.62 * Math.PI, 0.38 * Math.PI, true)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  if (pose.badgeBlocked > 0.04) {
    const p = reduced ? 1 : (((t % 2.6) + 2.6) % 2.6) / 2.6
    const alarm = p < 0.3 ? p / 0.3 : 1
    const jump = reduced ? 0 : Math.sin(Math.PI * alarm)
    const turn = reduced ? 0 : 0.22 * Math.sin(TAU * 3 * alarm) * (1 - alarm)
    ctx.save()
    ctx.translate(bx, by - 13 * jump * tinyBoost)
    ctx.rotate(turn)
    ctx.scale(tinyBoost * pose.badgeBlocked, tinyBoost * pose.badgeBlocked)
    ctx.fillStyle = '#ef4444'
    ctx.strokeStyle = '#fff7ed'
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.arc(0, 0, 42, 0, TAU)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.roundRect(-7, -23, 14, 28, 7)
    ctx.fill()
    ctx.beginPath()
    ctx.arc(0, 16 + 3 * jump, 7.5, 0, TAU)
    ctx.fill()
    ctx.restore()
  }

  if (pose.badgeDone > 0.04) {
    ctx.save()
    ctx.translate(bx, by)
    ctx.scale(tinyBoost * pose.badgeDone, tinyBoost * pose.badgeDone)
    ctx.fillStyle = '#22c55e'
    ctx.strokeStyle = '#f0fdf4'
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.arc(0, 0, 40, 0, TAU)
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 9.5
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(-16, 1)
    ctx.lineTo(-4, 13)
    ctx.lineTo(18, -12)
    ctx.stroke()
    ctx.restore()
  }
}

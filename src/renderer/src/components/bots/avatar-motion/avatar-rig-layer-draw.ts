// Layered rig composition helper for Canvas 2D (Contract v1.0-v1.2).
import {
  resolveLiveEyesForExpression,
  type AvatarRigManifest,
  type AvatarRigPoint
} from '../../../../../shared/bots/bot-avatar-rig-contract'
import { clamp } from './avatar-motion-kernel'
import type { AvatarPose } from './avatar-motion-pose'

export type LoadedAvatarRig = {
  manifest: AvatarRigManifest
  images: Record<string, HTMLImageElement>
  revision: number
}

export type EyeMaskScratch = {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
}

export type RigDrawParams = {
  ctx: CanvasRenderingContext2D
  rig: LoadedAvatarRig
  pose: AvatarPose
  headLookTx: number
  headLookTy: number
  headLookRoll: number
  gx: number
  gy: number
  earL: number
  earR: number
  ahoge: number
  earLVel: number
  earRVel: number
  ahogeVel: number
  effectiveExpr: string | null
  blinkStrength: number
  sizeCss: number
  virtualSize: number
  getEyeScratch: () => EyeMaskScratch | null
}

function drawPivoted(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  pivot: AvatarRigPoint,
  angleDeg: number,
  w: number,
  h: number,
  stretch: number
): void {
  ctx.save()
  ctx.translate(pivot.x, pivot.y)
  ctx.rotate((angleDeg * Math.PI) / 180)
  if (stretch !== 1) {
    const s = clamp(stretch, 0.96, 1.045)
    ctx.scale(1 / Math.sqrt(s), s)
  }
  ctx.translate(-pivot.x, -pivot.y)
  ctx.drawImage(img, 0, 0, w, h)
  ctx.restore()
}

function drawMaskedIris(
  ctx: CanvasRenderingContext2D,
  scratch: EyeMaskScratch | null,
  irisImg: HTMLImageElement,
  maskImg: HTMLImageElement,
  dx: number,
  dy: number,
  w: number,
  h: number,
  sizeCss: number
): void {
  if (!scratch) {
    return
  }
  const maxDim = Math.max(w, h)
  const bufSide = sizeCss <= 48 ? Math.min(256, maxDim) : maxDim
  const bw = Math.max(1, Math.round((w / maxDim) * bufSide))
  const bh = Math.max(1, Math.round((h / maxDim) * bufSide))
  if (scratch.canvas.width !== bw || scratch.canvas.height !== bh) {
    scratch.canvas.width = bw
    scratch.canvas.height = bh
  }
  const ectx = scratch.ctx
  ectx.clearRect(0, 0, bw, bh)
  ectx.globalCompositeOperation = 'source-over'
  ectx.drawImage(irisImg, dx * (bw / w), dy * (bh / h), bw, bh)
  ectx.globalCompositeOperation = 'destination-in'
  ectx.drawImage(maskImg, 0, 0, bw, bh)
  ectx.globalCompositeOperation = 'source-over'
  ctx.drawImage(scratch.canvas, 0, 0, w, h)
}

function drawOptionalLayer(
  ctx: CanvasRenderingContext2D,
  images: Record<string, HTMLImageElement>,
  file: string | null | undefined,
  w: number,
  h: number
): void {
  const img = file ? images[file] : undefined
  if (img) {
    ctx.drawImage(img, 0, 0, w, h)
  }
}

function drawOptionalPivotedLayer(
  ctx: CanvasRenderingContext2D,
  images: Record<string, HTMLImageElement>,
  file: string | null | undefined,
  pivot: AvatarRigPoint | null | undefined,
  angleDeg: number,
  vel: number,
  velFactor: number,
  w: number,
  h: number
): void {
  const img = file ? images[file] : undefined
  if (img && pivot) {
    drawPivoted(ctx, img, pivot, angleDeg, w, h, 1 + Math.abs(vel) * velFactor)
  }
}

function drawEyeSide(
  p: RigDrawParams,
  enabled: boolean,
  irisFile: string | null | undefined,
  maskFile: string | null | undefined,
  eyeSpec: { maxOffsetX: number; maxOffsetY: number } | null | undefined,
  w: number,
  h: number
): void {
  if (!enabled || !irisFile || !maskFile || !eyeSpec) {
    return
  }
  const { images } = p.rig
  const irisImg = images[irisFile]
  const maskImg = images[maskFile]
  if (irisImg && maskImg) {
    drawMaskedIris(
      p.ctx,
      p.getEyeScratch(),
      irisImg,
      maskImg,
      p.gx * eyeSpec.maxOffsetX,
      p.gy * eyeSpec.maxOffsetY,
      w,
      h,
      p.sizeCss
    )
  }
}

function hasEyeAssets(
  images: Record<string, HTMLImageElement>,
  irisFile: string | null | undefined,
  maskFile: string | null | undefined,
  eyeSpec: unknown
): boolean {
  return Boolean(irisFile && maskFile && eyeSpec && images[irisFile] && images[maskFile])
}

export function drawFlagshipRigLayers(p: RigDrawParams): void {
  const { ctx, rig, pose, virtualSize } = p
  const { manifest, images } = rig
  const cw = manifest.canvas.width
  const ch = manifest.canvas.height
  const sx = virtualSize / cw
  const sy = virtualSize / ch
  const hc = manifest.pivots.headCenter
  const exprSpec = p.effectiveExpr ? manifest.expressions[p.effectiveExpr] : undefined

  const liveEyes = resolveLiveEyesForExpression(
    manifest.defaultLiveEyes,
    exprSpec ? exprSpec.keepsLiveEyes : true,
    hasEyeAssets(images, manifest.layers.irisLeft, manifest.layers.eyeMaskLeft, manifest.eyes.left),
    hasEyeAssets(
      images,
      manifest.layers.irisRight,
      manifest.layers.eyeMaskRight,
      manifest.eyes.right
    )
  )

  ctx.save()
  ctx.translate(hc.x * sx + pose.tx + p.headLookTx, hc.y * sy + pose.ty + p.headLookTy)
  ctx.rotate(((pose.roll + p.headLookRoll) * Math.PI) / 180)
  ctx.scale(pose.sx * sx, pose.sy * sy)
  ctx.translate(-hc.x, -hc.y)

  // Standard 8-step Z-order (bottom -> top):
  // 1) back ahoge -> 2) baseHeadEyesEmpty -> 3) masked live irises -> 4) lashesBangsTop
  // -> 5) expression/blink -> 6) ears -> 7) front ahoge -> 8) foregroundTop.
  if (manifest.ahogeZOrder !== 'front') {
    drawOptionalPivotedLayer(
      ctx,
      images,
      manifest.layers.ahoge,
      manifest.pivots.ahoge,
      p.ahoge,
      p.ahogeVel,
      0.00028,
      cw,
      ch
    )
  }

  drawOptionalLayer(ctx, images, manifest.layers.baseHeadEyesEmpty, cw, ch)

  const blinkSpec = manifest.expressions.blink
  const blinkImg = blinkSpec ? images[blinkSpec.file] : undefined
  if (!blinkImg || p.blinkStrength < 0.72) {
    drawEyeSide(
      p,
      liveEyes.left,
      manifest.layers.irisLeft,
      manifest.layers.eyeMaskLeft,
      manifest.eyes.left,
      cw,
      ch
    )
    drawEyeSide(
      p,
      liveEyes.right,
      manifest.layers.irisRight,
      manifest.layers.eyeMaskRight,
      manifest.eyes.right,
      cw,
      ch
    )
  }

  drawOptionalLayer(ctx, images, manifest.layers.lashesBangsTop, cw, ch)
  drawOptionalLayer(ctx, images, exprSpec?.file, cw, ch)

  if (
    p.blinkStrength > 0.16 &&
    blinkImg &&
    p.effectiveExpr !== 'sleepy' &&
    p.effectiveExpr !== 'happy'
  ) {
    ctx.save()
    ctx.globalAlpha = clamp((p.blinkStrength - 0.16) / 0.62, 0, 1)
    ctx.drawImage(blinkImg, 0, 0, cw, ch)
    ctx.restore()
  }

  drawOptionalPivotedLayer(
    ctx,
    images,
    manifest.layers.earLeft,
    manifest.pivots.earLeft,
    p.earL,
    p.earLVel,
    0.00018,
    cw,
    ch
  )
  drawOptionalPivotedLayer(
    ctx,
    images,
    manifest.layers.earRight,
    manifest.pivots.earRight,
    p.earR,
    p.earRVel,
    0.00018,
    cw,
    ch
  )
  if (manifest.ahogeZOrder === 'front') {
    drawOptionalPivotedLayer(
      ctx,
      images,
      manifest.layers.ahoge,
      manifest.pivots.ahoge,
      p.ahoge,
      p.ahogeVel,
      0.00028,
      cw,
      ch
    )
  }
  drawOptionalLayer(ctx, images, manifest.layers.foregroundTop, cw, ch)
  ctx.restore()
}

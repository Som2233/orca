import type React from 'react'
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import type { BotAvatarMotionState } from './avatar-motion-state'
import { BotAvatarMotionEngine, type LoadedAvatarRig } from './avatar-rig-renderer'
import { sharedAvatarMotionScheduler } from './avatar-motion-scheduler'

type BotAvatarMotionCanvasProps = {
  botKey: string
  rig: LoadedAvatarRig | null
  staticSrc: string | null
  motionState: BotAvatarMotionState
  interactive?: boolean
  showMotionBadge?: boolean
  className?: string
  style?: React.CSSProperties
}

function detectsExternalStatusBadge(container: HTMLElement, style?: React.CSSProperties): boolean {
  if (style?.maskImage) {
    return true
  }
  if (container.closest('[data-worktree-card-surface="true"]')) {
    return true
  }
  const parent = container.parentElement
  if (parent?.style.maskImage) {
    return true
  }
  return Boolean(parent?.parentElement?.querySelector('[data-worktree-card-status-slot]'))
}

export function BotAvatarMotionCanvas({
  botKey,
  rig,
  staticSrc,
  motionState,
  interactive = true,
  showMotionBadge,
  className,
  style
}: BotAvatarMotionCanvasProps): React.JSX.Element {
  const containerRef = useRef<HTMLSpanElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const staticImgRef = useRef<HTMLImageElement | null>(null)
  const engineRef = useRef<BotAvatarMotionEngine | null>(null)
  const rigRef = useRef<LoadedAvatarRig | null>(rig)

  useEffect(() => {
    rigRef.current = rig
  }, [rig])

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) {
      return
    }
    const engine = new BotAvatarMotionEngine(canvas, botKey)
    engineRef.current = engine
    const syncLayout = (): void => {
      const rect = container.getBoundingClientRect()
      const side = Math.max(rect.width, rect.height)
      if (side > 0) {
        engine.setSizeCss(side)
      }
      engine.setShowBadge(showMotionBadge ?? !detectsExternalStatusBadge(container, style))
    }
    syncLayout()
    const resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            syncLayout()
            sharedAvatarMotionScheduler.requestImmediatePaint(container)
          })
        : null
    resizeObserver?.observe(container)

    const unregister = sharedAvatarMotionScheduler.register({
      element: container,
      renderFrame: (nowSec, dt, pointer, reduced) => {
        engine.renderFrame(nowSec, dt, rigRef.current, staticImgRef.current, pointer, reduced)
      }
    })
    return () => {
      unregister()
      resizeObserver?.disconnect()
      engine.dispose()
      if (engineRef.current === engine) {
        engineRef.current = null
      }
    }
  }, [botKey, showMotionBadge, style])

  useEffect(() => {
    const engine = engineRef.current
    const container = containerRef.current
    if (!engine || !container) {
      return
    }
    engine.setShowBadge(showMotionBadge ?? !detectsExternalStatusBadge(container, style))
    engine.setState(motionState, performance.now() / 1000, rig)
    sharedAvatarMotionScheduler.requestImmediatePaint(container)
  }, [motionState, rig, staticSrc, showMotionBadge, style])

  const handleClick = (): void => {
    if (!interactive) {
      return
    }
    engineRef.current?.triggerWinkAndBounce(rigRef.current)
    if (containerRef.current) {
      sharedAvatarMotionScheduler.requestImmediatePaint(containerRef.current)
    }
  }

  return (
    <span
      ref={containerRef}
      aria-hidden={interactive ? undefined : true}
      data-avatar-motion-state={motionState}
      data-avatar-rig={rig ? 'true' : undefined}
      onClick={interactive ? handleClick : undefined}
      style={style}
      className={cn(
        'relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md',
        className
      )}
    >
      {!rig && staticSrc ? (
        <img
          ref={staticImgRef}
          aria-hidden
          src={staticSrc}
          alt=""
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ) : null}
      <canvas
        ref={canvasRef}
        aria-hidden
        className={rig ? 'block size-full' : 'pointer-events-none absolute inset-0 block size-full'}
      />
    </span>
  )
}

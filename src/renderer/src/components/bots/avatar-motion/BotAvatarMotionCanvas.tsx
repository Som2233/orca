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
  className?: string
  style?: React.CSSProperties
}

export function BotAvatarMotionCanvas({
  botKey,
  rig,
  staticSrc,
  motionState,
  interactive = true,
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
    const measure = (): void => {
      const rect = container.getBoundingClientRect()
      const side = Math.max(rect.width, rect.height)
      if (side > 0) {
        engine.setSizeCss(side)
      }
    }
    measure()
    const resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(() => {
            measure()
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
      if (engineRef.current === engine) {
        engineRef.current = null
      }
    }
  }, [botKey])

  useEffect(() => {
    const engine = engineRef.current
    const container = containerRef.current
    if (!engine || !container) {
      return
    }
    engine.setState(motionState, performance.now() / 1000, rig)
    sharedAvatarMotionScheduler.requestImmediatePaint(container)
  }, [motionState, rig, staticSrc])

  const handleClick = (): void => {
    if (!interactive) {
      return
    }
    engineRef.current?.triggerWinkAndBounce(rigRef.current)
  }

  return (
    <span
      ref={containerRef}
      aria-hidden
      data-avatar-motion-state={motionState}
      data-avatar-rig={rig ? 'true' : undefined}
      onClick={handleClick}
      style={style}
      className={cn(
        'relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md',
        className
      )}
    >
      {!rig && staticSrc ? (
        <img
          ref={staticImgRef}
          src={staticSrc}
          alt=""
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ) : null}
      <canvas
        ref={canvasRef}
        className={rig ? 'block size-full' : 'pointer-events-none absolute inset-0 block size-full'}
      />
    </span>
  )
}

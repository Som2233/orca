// Singleton low-power RAF + pointer + visibility + IntersectionObserver + reduced-motion scheduler.

export type SharedPointerState = {
  x: number
  y: number
  vx: number
  vy: number
  speed: number
  active: boolean
  lastMoveMs: number
}

export type AvatarMotionSubscriber = {
  element: HTMLElement
  renderFrame: (nowSec: number, dt: number, pointer: SharedPointerState, reduced: boolean) => void
}

type RegisteredEntry = {
  subscriber: AvatarMotionSubscriber
  visible: boolean
}

const POINTER_IDLE_TIMEOUT_MS = 4500

class AvatarMotionScheduler {
  private readonly entries = new Map<HTMLElement, RegisteredEntry>()
  private readonly pointer: SharedPointerState = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    lastMoveMs: 0
  }
  private rafId: number | null = null
  private lastFrameMs = 0
  private listening = false
  private reducedByMedia = false
  private motionDisabledByPreference = false
  private observer: IntersectionObserver | null = null
  private mediaQuery: MediaQueryList | null = null

  private readonly onPointerMove = (event: PointerEvent): void => {
    const now = performance.now()
    const dtSec = Math.max(8, now - (this.pointer.lastMoveMs || now - 16)) / 1000
    this.pointer.vx = (event.clientX - this.pointer.x) / dtSec
    this.pointer.vy = (event.clientY - this.pointer.y) / dtSec
    this.pointer.speed = Math.hypot(this.pointer.vx, this.pointer.vy)
    this.pointer.x = event.clientX
    this.pointer.y = event.clientY
    this.pointer.active = true
    this.pointer.lastMoveMs = now
  }

  private readonly onPointerClear = (): void => {
    this.pointer.active = false
    this.pointer.speed = 0
  }

  private readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      this.stopLoop()
    } else {
      this.syncLoopState()
    }
  }

  private readonly onReducedMotionChange = (event: MediaQueryListEvent): void => {
    this.reducedByMedia = event.matches
    this.drawStaticSnapshotForAll()
    this.syncLoopState()
  }

  private readonly tick = (nowMs: number): void => {
    this.rafId = null
    if (document.hidden || this.isReduced() || !this.hasVisibleEntries()) {
      return
    }
    const dt =
      this.lastFrameMs > 0
        ? Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000))
        : 1 / 60
    this.lastFrameMs = nowMs
    if (this.pointer.active && nowMs - this.pointer.lastMoveMs > POINTER_IDLE_TIMEOUT_MS) {
      this.pointer.active = false
    }
    this.pointer.speed *= Math.exp(-dt * 12)
    const nowSec = nowMs / 1000
    for (const entry of this.entries.values()) {
      if (entry.visible) {
        entry.subscriber.renderFrame(nowSec, dt, this.pointer, false)
      }
    }
    this.rafId = window.requestAnimationFrame(this.tick)
  }

  isReduced(): boolean {
    return this.reducedByMedia || this.motionDisabledByPreference
  }

  setMotionEnabled(enabled: boolean): void {
    this.motionDisabledByPreference = !enabled
    this.drawStaticSnapshotForAll()
    this.syncLoopState()
  }

  register(subscriber: AvatarMotionSubscriber): () => void {
    if (typeof window === 'undefined') {
      return () => {}
    }
    this.attachGlobalListeners()
    const entry: RegisteredEntry = { subscriber, visible: true }
    this.entries.set(subscriber.element, entry)
    this.observer?.observe(subscriber.element)
    // Paint an immediate frame so first render never flashes blank.
    subscriber.renderFrame(performance.now() / 1000, 1 / 60, this.pointer, this.isReduced())
    this.syncLoopState()
    return () => {
      this.observer?.unobserve(subscriber.element)
      this.entries.delete(subscriber.element)
      if (this.entries.size === 0) {
        this.detachGlobalListeners()
      } else {
        this.syncLoopState()
      }
    }
  }

  requestImmediatePaint(element: HTMLElement): void {
    const entry = this.entries.get(element)
    if (!entry) {
      return
    }
    entry.subscriber.renderFrame(performance.now() / 1000, 1 / 60, this.pointer, this.isReduced())
  }

  private hasVisibleEntries(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.visible) {
        return true
      }
    }
    return false
  }

  private drawStaticSnapshotForAll(): void {
    const nowSec = performance.now() / 1000
    const reduced = this.isReduced()
    for (const entry of this.entries.values()) {
      if (entry.visible) {
        entry.subscriber.renderFrame(nowSec, 1 / 60, this.pointer, reduced)
      }
    }
  }

  private syncLoopState(): void {
    if (
      typeof document === 'undefined' ||
      document.hidden ||
      this.isReduced() ||
      !this.hasVisibleEntries()
    ) {
      this.stopLoop()
      return
    }
    if (this.rafId === null) {
      this.lastFrameMs = 0
      this.rafId = window.requestAnimationFrame(this.tick)
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.lastFrameMs = 0
  }

  private attachGlobalListeners(): void {
    if (this.listening || typeof window === 'undefined') {
      return
    }
    this.listening = true
    window.addEventListener('pointermove', this.onPointerMove, { passive: true })
    window.addEventListener('pointerleave', this.onPointerClear, { passive: true })
    window.addEventListener('blur', this.onPointerClear, { passive: true })
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    if (typeof window.matchMedia === 'function') {
      this.mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
      this.reducedByMedia = this.mediaQuery.matches
      this.mediaQuery.addEventListener?.('change', this.onReducedMotionChange)
    }
    if (typeof IntersectionObserver === 'function') {
      this.observer = new IntersectionObserver(
        (records) => {
          for (const rec of records) {
            if (rec.target instanceof HTMLElement) {
              const entry = this.entries.get(rec.target)
              if (entry) {
                entry.visible = rec.isIntersecting
              }
            }
          }
          this.syncLoopState()
        },
        { rootMargin: '48px' }
      )
    }
  }

  private detachGlobalListeners(): void {
    this.stopLoop()
    if (!this.listening || typeof window === 'undefined') {
      return
    }
    this.listening = false
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerleave', this.onPointerClear)
    window.removeEventListener('blur', this.onPointerClear)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.mediaQuery?.removeEventListener?.('change', this.onReducedMotionChange)
    this.mediaQuery = null
    this.observer?.disconnect()
    this.observer = null
    this.pointer.active = false
  }
}

export const sharedAvatarMotionScheduler = new AvatarMotionScheduler()

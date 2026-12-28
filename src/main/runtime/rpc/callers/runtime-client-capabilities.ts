import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import {
  MAX_RUNTIME_CLIENT_CAPABILITIES,
  MAX_RUNTIME_CLIENT_CAPABILITY_LENGTH
} from '../../../../shared/rpc-contract/host-management/runtime-client-capabilities-params'

export function parseRuntimeClientCapabilities(value: unknown): readonly RuntimeCapability[] {
  if (!Array.isArray(value) || value.length > MAX_RUNTIME_CLIENT_CAPABILITIES) {
    return []
  }
  const capabilities = value.filter(
    (capability): capability is RuntimeCapability =>
      typeof capability === 'string' &&
      capability.length > 0 &&
      capability.length <= MAX_RUNTIME_CLIENT_CAPABILITY_LENGTH
  )
  return capabilities.length === value.length ? capabilities : []
}

/** Retains parent-socket CLI-agent provenance so capability overrides cannot escalate to human UI. */
export function preserveCliAgentCallerCapability(
  capabilities: readonly RuntimeCapability[],
  parentCapabilities: readonly RuntimeCapability[]
): readonly RuntimeCapability[] {
  if (
    !parentCapabilities.includes(CLI_AGENT_CALLER_CLIENT_CAPABILITY) ||
    capabilities.includes(CLI_AGENT_CALLER_CLIENT_CAPABILITY)
  ) {
    return capabilities
  }
  const capped =
    capabilities.length >= MAX_RUNTIME_CLIENT_CAPABILITIES
      ? capabilities.slice(0, MAX_RUNTIME_CLIENT_CAPABILITIES - 1)
      : capabilities
  return [...capped, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
}

/** Resolves per-binary-channel capabilities while preserving parent-socket CLI-agent provenance. */
export function resolveBinaryChannelCapabilities(
  requestedCapabilities: unknown,
  socketCapabilities: readonly RuntimeCapability[]
): readonly RuntimeCapability[] {
  const base = Array.isArray(requestedCapabilities)
    ? parseRuntimeClientCapabilities(requestedCapabilities)
    : socketCapabilities
  return preserveCliAgentCallerCapability(base, socketCapabilities)
}

/** A connection owns support evidence; stream encodings still use their opening snapshot. */
export class RuntimeClientCapabilities {
  private capabilities: readonly RuntimeCapability[] = []
  private readonly observers = new Set<(previous: readonly RuntimeCapability[]) => void>()

  get current(): readonly RuntimeCapability[] {
    return this.capabilities
  }

  replace(value: unknown): void {
    const next = parseRuntimeClientCapabilities(value)
    if (
      new Set(next).size === new Set(this.capabilities).size &&
      next.every((capability) => this.capabilities.includes(capability))
    ) {
      return
    }
    const previous = this.capabilities
    this.capabilities = next
    for (const observer of this.observers) {
      try {
        observer(previous)
      } catch (error) {
        console.warn('[runtime] capability observer failed', error)
      }
    }
  }

  dispose(): void {
    this.observers.clear()
  }

  observe(observer: (previous: readonly RuntimeCapability[]) => void): () => void {
    this.observers.add(observer)
    return () => {
      this.observers.delete(observer)
    }
  }
}

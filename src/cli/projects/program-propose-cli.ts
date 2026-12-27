import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import { StandingProgramManifestSchema } from '#shared/programs/standing-program-types'
import { getRequiredStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export const PROGRAM_HANDLERS: Record<string, CommandHandler> = {
  'program propose': async ({ flags, client, cwd, json }) => {
    const manifestPath = resolve(cwd, getRequiredStringFlag(flags, 'manifest-file'))
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(await readFile(manifestPath, 'utf8'))
    } catch (error) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Failed to read JSON manifest file ${manifestPath}: ${errorMessage(error)}`
      )
    }
    const validated = StandingProgramManifestSchema.safeParse(parsedJson)
    if (!validated.success) {
      throw new RuntimeClientError(
        'invalid_argument',
        validated.error.issues[0]?.message ?? 'Invalid StandingProgramManifest JSON.'
      )
    }
    const result = await client.call<{
      programId: string
      approvalId: string
      payloadDigest: string
      status: 'pending_owner_approval'
      expiresAt: number
    }>('program.propose', {
      ...callerChat(),
      manifest: validated.data
    })
    printResult(
      result,
      json,
      (value) =>
        `Submitted standing program proposal ${value.approvalId} for ${value.programId} (${value.status}).`
    )
  }
}

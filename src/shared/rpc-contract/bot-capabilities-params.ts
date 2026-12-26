import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalString } from './rpc-param-primitives'
import {
  isValidCliCommandName,
  isValidCliVersionArgs,
  isValidSkillSummaryKey,
  isValidSkillSummaryText,
  isValidVaultSkillId
} from '../bot-capabilities/bot-capabilities-sanitizers'
import { MAX_SKILL_SUMMARY_KEY_LENGTH } from '../bot-capabilities/bot-capabilities-types'

const BotTargetFields = {
  botId: OptionalString,
  callerSessionId: OptionalString
}

const CliCommandName = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine(isValidCliCommandName, 'CLI command must match ^[A-Za-z0-9][A-Za-z0-9._-]*$')
)

const VaultSkillId = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine(isValidVaultSkillId, 'Skill ID must be a safe folder name')
)

const SkillSummaryKey = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(MAX_SKILL_SUMMARY_KEY_LENGTH)
    .refine(isValidSkillSummaryKey, 'Invalid skill summary key')
)

const SkillSummaryText = lazyZodSchema(() =>
  z
    .string()
    .refine(isValidSkillSummaryText, 'Skill summary must be 1 to 200 single-line characters')
)

const CliVersionArgs = lazyZodSchema(() =>
  z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(4)
    .refine(isValidCliVersionArgs, 'Invalid version probe arguments')
)

const OptionalHttpUrl = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      try {
        const parsed = new URL(value)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch {
        return false
      }
    }, 'docsUrl must be an http or https URL')
    .optional()
)

export const BotCapabilitiesCliRegistryListParams = lazyZodSchema(() => z.object({}))

export const BotCapabilitiesCliRegistryAddParams = lazyZodSchema(() =>
  z.strictObject({
    command: CliCommandName,
    label: z.string().trim().min(1).max(128).optional(),
    description: z.string().trim().max(512).optional(),
    versionArgs: CliVersionArgs.optional(),
    docsUrl: OptionalHttpUrl
  })
)

export const BotCapabilitiesCliRegistryRemoveParams = lazyZodSchema(() =>
  z.strictObject({
    command: CliCommandName
  })
)

export const BotCapabilitiesCliListParams = lazyZodSchema(() =>
  z.object({
    ...BotTargetFields,
    refresh: z.boolean().optional()
  })
)

export const BotCapabilitiesCliMutateParams = lazyZodSchema(() =>
  z.strictObject({
    ...BotTargetFields,
    command: CliCommandName
  })
)

export const BotCapabilitiesCliProbeParams = lazyZodSchema(() =>
  z.strictObject({
    ...BotTargetFields,
    command: CliCommandName.optional(),
    refresh: z.boolean().optional()
  })
)

export const BotCapabilitiesSkillsVaultListParams = lazyZodSchema(() => z.object({}))

export const BotCapabilitiesSkillsListParams = lazyZodSchema(() =>
  z.object({
    ...BotTargetFields,
    includeBuiltins: z.boolean().optional(),
    refresh: z.boolean().optional()
  })
)

export const BotCapabilitiesSkillsDetailParams = lazyZodSchema(() =>
  z.strictObject({
    ...BotTargetFields,
    id: z.string().trim().min(1).max(512)
  })
)

export const BotCapabilitiesSkillsMountParams = lazyZodSchema(() =>
  z.strictObject({
    ...BotTargetFields,
    skillId: VaultSkillId,
    summary: SkillSummaryText.optional()
  })
)

export const BotCapabilitiesSkillsUnmountParams = lazyZodSchema(() =>
  z.strictObject({
    ...BotTargetFields,
    skillId: VaultSkillId
  })
)

export const BotCapabilitiesSkillsListSummariesParams = lazyZodSchema(() => z.object({}))

export const BotCapabilitiesSkillsSetSummaryParams = lazyZodSchema(() =>
  z.strictObject({
    callerSessionId: OptionalString,
    key: SkillSummaryKey,
    summary: SkillSummaryText
  })
)

export const BotCapabilitiesSkillsRemoveSummaryParams = lazyZodSchema(() =>
  z.strictObject({
    callerSessionId: OptionalString,
    key: SkillSummaryKey
  })
)

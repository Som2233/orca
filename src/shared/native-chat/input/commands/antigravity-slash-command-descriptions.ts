type SlashCommandTranslator = (key: string, fallback: string) => string

type AntigravitySlashCommandDescriptionCopy = Record<
  string,
  Record<string, (t: SlashCommandTranslator) => string>
>

// Match agy ACP built-ins by name and exact English so custom or reworded commands pass through.
const ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS: AntigravitySlashCommandDescriptionCopy = {
  goal: {
    'Run until the specified goal is completely finished.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityGoal',
        'Run until the specified goal is completely finished.'
      )
  },
  compact: {
    'Compact the conversation now (summarize history to free up the context window).': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityCompact',
        'Compact the conversation now (summarize history to free up the context window).'
      )
  },
  schedule: {
    'Run an instruction on a recurring schedule or as a one-time timer.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravitySchedule',
        'Run an instruction on a recurring schedule or as a one-time timer.'
      )
  },
  browser: {
    'Invoke a browser agent for web tasks.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityBrowser',
        'Invoke a browser agent for web tasks.'
      )
  },
  plan: {
    'Plan carefully before executing a task.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityPlan',
        'Plan carefully before executing a task.'
      )
  },
  'grill-me': {
    'Interview me to align on a plan.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityGrillMe',
        'Interview me to align on a plan.'
      )
  },
  teamwork: {
    'Invoke a team of agents to autonomously tackle large projects.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityTeamwork',
        'Invoke a team of agents to autonomously tackle large projects.'
      )
  },
  learn: {
    'Reflect on recent successes or corrections to capture reusable skills or rules.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityLearn',
        'Reflect on recent successes or corrections to capture reusable skills or rules.'
      )
  },
  boost: {
    'Invoke the Boost multi-agent orchestrator for complex tasks.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityBoost',
        'Invoke the Boost multi-agent orchestrator for complex tasks.'
      )
  },
  usage: {
    'Show session token usage and account quota': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityUsage',
        'Show session token usage and account quota'
      )
  },
  swarm: {
    'Coordinate parallel agents (Preview & Quota Heavy)': (t) =>
      t(
        'components.native-chat.swarm.slashDescriptionWithNote',
        'Coordinate parallel agents (Preview & Quota Heavy)'
      )
  }
}

const SWARM_PREVIEW_SUFFIX_RE = /\s*\(\s*preview\s*&\s*quota\s*heavy\s*\)/i

export function localizeAntigravitySlashCommandDescription(
  name: string,
  description: string | undefined,
  t: SlashCommandTranslator
): string | undefined {
  if (!description) {
    return undefined
  }
  const normalizedName = name.toLowerCase()
  const byDescription = Object.hasOwn(ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS, normalizedName)
    ? ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS[normalizedName]
    : undefined
  if (byDescription && Object.hasOwn(byDescription, description)) {
    return byDescription[description](t)
  }
  if (normalizedName === 'swarm') {
    const localizedNote = t(
      'components.native-chat.swarm.slashPreviewNote',
      '(Preview & Quota Heavy)'
    )
    const joiner = localizedNote.startsWith('（') ? '' : ' '
    if (SWARM_PREVIEW_SUFFIX_RE.test(description)) {
      const base = description.replace(SWARM_PREVIEW_SUFFIX_RE, '').trimEnd()
      return base ? `${base}${joiner}${localizedNote}` : localizedNote
    }
    return `${description.trimEnd()}${joiner}${localizedNote}`
  }
  return undefined
}

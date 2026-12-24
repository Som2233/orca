import type { BotCapabilitySkillEntry } from '../../../../../shared/bot-capabilities/bot-capabilities-types'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { base, stub } from '../bot-connectors-host-fixture'
import { BotCapabilitiesPanel } from './BotCapabilitiesPanel'
import { CapabilityDetailSheet } from './CapabilityDetailSheet'

const FIXTURE_CODE_REVIEW_SKILL: BotCapabilitySkillEntry = {
  id: 'own:code-review',
  name: 'code-review',
  description:
    'Comprehensive pull request review workflow covering security invariants, edge cases, and regression verification before merge.',
  shortDescription: 'Quick PR checklist for tests & invariants',
  matchedSummaryKey: 'code-review',
  source: 'bot-mounted',
  origin: 'bot-own',
  displayPath: '~/.orca/bots/alpha/skills/code-review',
  folderName: 'code-review',
  removable: true,
  mountedFromVault: true
}

const FIXTURE_SKILL_DETAIL = {
  id: FIXTURE_CODE_REVIEW_SKILL.id,
  name: FIXTURE_CODE_REVIEW_SKILL.name,
  description: FIXTURE_CODE_REVIEW_SKILL.description,
  shortDescription: FIXTURE_CODE_REVIEW_SKILL.shortDescription,
  matchedSummaryKey: FIXTURE_CODE_REVIEW_SKILL.matchedSummaryKey,
  displayPath: FIXTURE_CODE_REVIEW_SKILL.displayPath,
  content: [
    '---',
    'name: code-review',
    `description: ${FIXTURE_CODE_REVIEW_SKILL.description}`,
    'cli: git, jq',
    '---',
    '# Code Review Checklist',
    '',
    '1. Verify all invariants and edge cases.',
    '2. Confirm tests cover regression paths.',
    '3. Keep diffs focused and clean.'
  ].join('\n'),
  truncated: false,
  cliHints: [
    { command: 'git', present: true, resolvedPath: '~/bin/git' },
    { command: 'jq', present: false, resolvedPath: null }
  ]
}

function setupCapabilitiesFixture() {
  stub({ linearLinked: true, composio: false })
  const bot = { ...base, hostMcpServers: true }
  const runtimeApi = window.api.runtime
  const previousCall = runtimeApi.call.bind(runtimeApi)
  Reflect.set(runtimeApi, 'call', async (request: { method: string; params?: unknown }) => {
    switch (request.method) {
      case 'bots.tools.list':
        return {
          ok: true,
          result: {
            agent: bot.agent,
            hostMcpServers: true,
            hostMcpWorkspaceKey: `folder:${bot.folderWorkspaceId}`,
            own: [
              {
                name: 'docs-http',
                detail: 'https://mcp.example.com/v1/mcp?token=secret123',
                remote: true
              }
            ],
            inherited: [{ name: 'native-search' }]
          }
        }
      case 'bots.tools.problems':
        return { ok: true, result: { problems: {} } }
      case 'mcpServers.list':
        return {
          ok: true,
          result: {
            servers: [
              {
                id: 'host-srv-1',
                name: 'host-metrics',
                detail: 'https://metrics.example.com/mcp?api_key=leak',
                transport: 'http',
                remote: true,
                sharedProcess: false,
                agentsOff: [],
                workspaces: { later: true, on: [], off: [] }
              }
            ],
            agentFiles: { grok: false, cursor: false, droid: false, antigravity: false }
          }
        }
      case 'bots.capabilities.cli.list':
        return {
          ok: true,
          result: {
            entries: [
              {
                command: 'git',
                label: 'Git',
                description: 'Distributed version control',
                versionArgs: ['--version'],
                source: 'bot-mounted',
                present: true,
                resolvedPath: '~/bin/git',
                version: 'git version 2.47.0',
                versionProbeError: null,
                probedAt: 1,
                removable: true,
                registered: true
              },
              {
                command: 'jq',
                label: 'jq',
                description: 'Command-line JSON processor',
                versionArgs: ['--version'],
                source: 'bot-mounted',
                present: false,
                resolvedPath: null,
                version: null,
                versionProbeError: null,
                probedAt: null,
                removable: true,
                registered: true
              }
            ]
          }
        }
      case 'bots.capabilities.skills.list': {
        const params = request.params
        const includeBuiltins =
          params !== null &&
          typeof params === 'object' &&
          'includeBuiltins' in params &&
          params.includeBuiltins === true
        return {
          ok: true,
          result: {
            skills: [
              FIXTURE_CODE_REVIEW_SKILL,
              {
                id: 'passive:global-lint',
                name: 'global-lint',
                description: 'Global passive style check skill',
                source: 'global-passive',
                origin: 'global',
                displayPath: '~/.agents/skills/global-lint',
                removable: false
              }
            ],
            builtins: includeBuiltins
              ? [
                  {
                    id: 'builtin:orca-cli',
                    name: 'orca-cli',
                    description: 'Built-in Orca CLI reference skill',
                    source: 'builtin',
                    origin: 'orca-bundled',
                    displayPath: '~/.agents/skills/orca-cli',
                    removable: false
                  }
                ]
              : [],
            builtinCount: 5
          }
        }
      }
      case 'bots.capabilities.skills.detail':
        return { ok: true, result: FIXTURE_SKILL_DETAIL }
      case 'bots.capabilities.skills.setSummary':
        return { ok: true, result: { key: 'code-review', summary: 'Updated summary' } }
      case 'bots.capabilities.skills.removeSummary':
        return { ok: true, result: { key: 'code-review', removed: true } }
      default:
        return previousCall(request)
    }
  })
}

export const narrowSidebar = defineFixture({
  width: 380,
  setup: setupCapabilitiesFixture,
  render: () => (
    <ConfirmationDialogProvider>
      <BotCapabilitiesPanel bot={{ ...base, hostMcpServers: true }} />
    </ConfirmationDialogProvider>
  )
})

export const skillDetailSheet = defineFixture({
  width: 380,
  setup: setupCapabilitiesFixture,
  render: () => (
    <div className="h-[740px] w-[380px] bg-background">
      <CapabilityDetailSheet
        selected={{ kind: 'skill', item: FIXTURE_CODE_REVIEW_SKILL }}
        restrictedView={false}
        offline={false}
        probingCommand={null}
        removingKey={null}
        savingSummary={false}
        onClose={() => {}}
        onProbeCli={async () => null}
        onRemoveMcp={async () => false}
        onRemoveCli={async () => false}
        onRemoveSkill={async () => false}
        onSaveSkillSummary={async () => true}
        onClearSkillSummary={async () => true}
        loadSkillDetail={async () => FIXTURE_SKILL_DETAIL}
      />
    </div>
  )
})

export const sharedReadOnly = defineFixture({
  width: 380,
  setup: setupCapabilitiesFixture,
  render: () => (
    <ConfirmationDialogProvider>
      <BotCapabilitiesPanel bot={{ ...base, hostMcpServers: true }} readOnly isSharedBot />
    </ConfirmationDialogProvider>
  )
})

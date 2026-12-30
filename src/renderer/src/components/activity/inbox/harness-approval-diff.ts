// Plain-language before/after diff projection for security approval requests shown in Inbox (Module 2).
import type { SecurityApprovalCardItem } from '@/components/native-chat/bot-items/decision-card/security-approval-client'
import type { Translate } from '@/i18n/use-translate'

export type ApprovalHumanDiff = {
  title: string
  addedItems: string[]
  impactScope: string
}

/** Projects a security approval payload into plain-language before/after additions and impact scope. */
export function describeApprovalHumanDiff(
  approval: SecurityApprovalCardItem,
  t: Translate
): ApprovalHumanDiff {
  const card = approval.decisionCard
  const addedItems: string[] = []
  const rawTitle =
    (typeof card.title === 'string' && card.title.trim()) ||
    (typeof card.summary === 'string' && card.summary.trim()) ||
    null

  if (approval.approvalKind === 'skill_script_promotion') {
    const skillName =
      (typeof card.skillName === 'string' && card.skillName.trim()) ||
      (typeof card.workflowName === 'string' && card.workflowName.trim()) ||
      rawTitle ||
      t('activityInbox.harness.diff.newSkillFallback', 'Reusable workflow skill')
    addedItems.push(
      t('activityInbox.harness.diff.addSkill', 'Add reusable skill: {{name}}', {
        name: skillName
      })
    )
    if (typeof card.checkScriptContent === 'string' && card.checkScriptContent.trim()) {
      addedItems.push(
        t(
          'activityInbox.harness.diff.addAutoCheck',
          'Attach an automated verification check script for future runs'
        )
      )
    }
    return {
      title: rawTitle ?? t('activityInbox.harness.diff.skillTitle', 'Proposal to save a new skill'),
      addedItems,
      impactScope: t(
        'activityInbox.harness.diff.skillImpact',
        'Available to assistants after approval; existing skills and rules stay unchanged.'
      )
    }
  }

  if (approval.approvalKind === 'capability_bundle_apply') {
    const botLabel =
      (typeof card.botName === 'string' && card.botName.trim()) ||
      t('activityInbox.harness.diff.assistantFallback', 'Target assistant')
    if (typeof card.cliMode === 'string') {
      addedItems.push(
        t(
          'activityInbox.harness.diff.updateExecutionScope',
          'Update allowed command scope for {{name}}',
          { name: botLabel }
        )
      )
    }
    if (Array.isArray(card.addedTools) && card.addedTools.length > 0) {
      for (const tool of card.addedTools.slice(0, 4)) {
        if (typeof tool === 'string' && tool.trim()) {
          addedItems.push(
            t('activityInbox.harness.diff.addTool', 'Enable tool access: {{tool}}', {
              tool: tool.trim()
            })
          )
        }
      }
    }
    if (addedItems.length === 0) {
      addedItems.push(
        t(
          'activityInbox.harness.diff.updatePermissions',
          'Apply requested permission adjustments for {{name}}',
          { name: botLabel }
        )
      )
    }
    return {
      title:
        rawTitle ??
        t('activityInbox.harness.diff.capabilityTitle', 'Proposal to adjust assistant permissions'),
      addedItems,
      impactScope: t(
        'activityInbox.harness.diff.capabilityImpact',
        'Only updates permissions for this assistant. High-risk outbound actions still require your local confirmation.'
      )
    }
  }

  if (approval.approvalKind === 'standing_program_activate') {
    addedItems.push(
      t(
        'activityInbox.harness.diff.createProgram',
        'Activate long-term project with initial read-only trial guardrails'
      )
    )
    return {
      title:
        rawTitle ??
        t('activityInbox.harness.diff.programTitle', 'Confirm new long-term project setup'),
      addedItems,
      impactScope: t(
        'activityInbox.harness.diff.programImpact',
        'Starts in read-only trial mode first so assistants only observe and report before any write changes.'
      )
    }
  }

  const actionSummary =
    typeof card.actionSummary === 'string' && card.actionSummary.trim()
      ? card.actionSummary.trim()
      : (rawTitle ??
        t('activityInbox.harness.diff.highRiskAction', 'Requested sensitive operation'))
  addedItems.push(actionSummary)
  const impact =
    typeof card.impactScope === 'string' && card.impactScope.trim()
      ? card.impactScope.trim()
      : t(
          'activityInbox.harness.diff.m3Impact',
          'Single-use scoped permission; expires automatically after completion.'
        )
  return {
    title: rawTitle ?? t('activityInbox.harness.diff.m3Title', 'High-risk operation confirmation'),
    addedItems,
    impactScope: impact
  }
}

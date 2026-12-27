import type { TaskStatus } from './orchestration-records'

export type TaskVerificationStatus = 'unverified' | 'step1_passed' | 'verified' | 'rejected'

export type TaskMandateTier =
  | 'M1_READ_AND_REPORT'
  | 'M2_REVERSIBLE_ROUTINE'
  | 'M3_HIGH_IMPACT_GATED'

export type TaskPrimarySurfaceKind =
  | 'chat_only'
  | 'multi_mount_fs'
  | 'exclusive_resource'
  | 'git_worktree'

export type TaskRow = {
  id: string
  run_id: string
  parent_id: string | null
  created_by_terminal_handle: string | null
  created_by_pane_key: string | null
  created_by_process_incarnation: string | null
  created_by_run_generation: number | null
  task_title: string | null
  display_name: string | null
  spec: string
  status: TaskStatus
  deps: string
  result: string | null
  created_at: string
  completed_at: string | null
  verification_status: TaskVerificationStatus
  mandate_tier: TaskMandateTier
  primary_surface_kind: TaskPrimarySurfaceKind
  is_integration_node: number
  reassignment_count: number
}

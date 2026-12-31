import type { OrchestrationDb } from '../orchestration-db'

const CREATE_V59_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS bot_capability_bundles (
  bot_id                  TEXT PRIMARY KEY,
  cli_mode                TEXT NOT NULL DEFAULT 'isolated_workspace_shell'
    CHECK (cli_mode IN ('none','allowlist_hooked','isolated_workspace_shell')),
  max_mandate_tier        TEXT NOT NULL DEFAULT 'M2_REVERSIBLE_ROUTINE'
    CHECK (max_mandate_tier IN ('M1_READ_AND_REPORT','M2_REVERSIBLE_ROUTINE','M3_HIGH_IMPACT_GATED')),
  has_exclusive_resource  INTEGER NOT NULL DEFAULT 0,
  sla_tier                TEXT NOT NULL DEFAULT 'routine_ops'
    CHECK (sla_tier IN ('light','routine_ops','deep_work','heavy_batch')),
  bundle_json             TEXT NOT NULL,
  draft_bundle_json       TEXT,
  approval_status         TEXT NOT NULL DEFAULT 'pending_owner_approval'
    CHECK (approval_status IN ('pending_owner_approval','active','rejected')),
  approved_by_principal   TEXT,
  approved_at             TEXT,
  enabled                 INTEGER NOT NULL DEFAULT 1,
  updated_at              TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS program_manifests (
  program_id            TEXT PRIMARY KEY,
  scope_tag             TEXT NOT NULL,
  scope_key             TEXT NOT NULL,
  mounts_ref_json       TEXT NOT NULL,
  parent_item_number    INTEGER NOT NULL,
  phase                 TEXT NOT NULL CHECK (phase IN ('setup','observe','active','archived')),
  observe_started_at    TEXT,
  observe_min_days      INTEGER NOT NULL DEFAULT 7,
  manifest_json         TEXT NOT NULL,
  approved_by_owner_at  TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_program_manifests_scope ON program_manifests(scope_key, phase);

CREATE TABLE IF NOT EXISTS scope_anchor_bindings (
  anchor_type             TEXT NOT NULL CHECK (anchor_type IN ('ops_ticket','slack_thread','feishu_thread','telegram_topic','bot_item','linear_issue','github_pr','github_issue')),
  anchor_key              TEXT NOT NULL,
  program_id              TEXT,
  scope_key               TEXT,
  owner_principal         TEXT NOT NULL,
  allowed_principals_json TEXT NOT NULL,
  bound_mandate_tier      TEXT NOT NULL CHECK (bound_mandate_tier IN ('M1_READ_AND_REPORT','M2_REVERSIBLE_ROUTINE','M3_HIGH_IMPACT_GATED')),
  target_bot              TEXT NOT NULL,
  target_chat_id          TEXT NOT NULL,
  mounted_resources_json  TEXT,
  last_dispatch_id        TEXT,
  status                  TEXT NOT NULL CHECK (status IN ('active','handed_back','closed')),
  updated_at              TEXT NOT NULL,
  PRIMARY KEY (anchor_type, anchor_key)
);

CREATE TABLE IF NOT EXISTS cross_bot_watchdog_leases (
  ask_id                         TEXT PRIMARY KEY,
  dispatch_id                    TEXT,
  target_bot                     TEXT NOT NULL,
  target_chat_id                 TEXT NOT NULL,
  pane_key                       TEXT,
  orca_session_id                TEXT,
  bound_process_incarnation      TEXT,
  bound_turn_id                  TEXT,
  primary_surface_kind           TEXT NOT NULL CHECK (primary_surface_kind IN ('chat_only','multi_mount_fs','exclusive_resource','git_worktree')),
  mounted_resources_json         TEXT NOT NULL DEFAULT '{}',
  surface_lock_key               TEXT,
  lease_epoch                    INTEGER NOT NULL DEFAULT 1,
  tainted_external               INTEGER NOT NULL DEFAULT 0,
  sla_tier                       TEXT NOT NULL CHECK (sla_tier IN ('light','routine_ops','deep_work','heavy_batch')),
  sla_deadline_at                INTEGER NOT NULL,
  heartbeat_at                   INTEGER NOT NULL,
  expires_at                     INTEGER NOT NULL,
  nudge_count                    INTEGER NOT NULL DEFAULT 0,
  consecutive_same_cmd_failures  INTEGER NOT NULL DEFAULT 0,
  tool_steps_since_progress      INTEGER NOT NULL DEFAULT 0,
  last_failure_diff_fingerprint  TEXT,
  state                          TEXT NOT NULL CHECK (state IN ('active','nudged','paused_auth_challenge','interrupted','escalated','resolved','expired')),
  updated_at                     INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_watchdog_active_surface_lock
  ON cross_bot_watchdog_leases(surface_lock_key)
  WHERE surface_lock_key IS NOT NULL AND state IN ('active','nudged','paused_auth_challenge');

CREATE TABLE IF NOT EXISTS m3_capability_grants (
  grant_token                  TEXT PRIMARY KEY,
  grant_mode                   TEXT NOT NULL CHECK (grant_mode IN ('single_api','bounded_ui_lease')),
  dispatch_id                  TEXT NOT NULL,
  ask_id                       TEXT NOT NULL,
  target_bot                   TEXT NOT NULL,
  action_digest                TEXT,
  allowed_resource_key         TEXT,
  allowed_origins_json         TEXT,
  allowed_action_classes_json  TEXT,
  max_write_ops                INTEGER NOT NULL DEFAULT 1,
  used_write_ops               INTEGER NOT NULL DEFAULT 0,
  final_commit_gate            TEXT NOT NULL DEFAULT 'checkout_handoff_to_human'
    CHECK (final_commit_gate IN ('bounded_lease_only','checkout_handoff_to_human')),
  action_summary               TEXT NOT NULL,
  approved_by_principal        TEXT NOT NULL,
  issued_at                    INTEGER NOT NULL,
  expires_at                   INTEGER NOT NULL,
  consumed_at                  INTEGER,
  revoked_reason               TEXT
);
CREATE INDEX IF NOT EXISTS idx_m3_grants_dispatch ON m3_capability_grants(dispatch_id, expires_at);

CREATE TABLE IF NOT EXISTS owner_principal_aliases (
  platform                TEXT NOT NULL CHECK (platform IN ('orca','orca_paired_device','slack','feishu','telegram','github','linear')),
  immutable_principal_id  TEXT NOT NULL,
  is_verified_owner       INTEGER NOT NULL DEFAULT 0,
  approval_tier           TEXT NOT NULL DEFAULT 'notify_and_routing_only'
    CHECK (approval_tier IN ('local_high_assurance','notify_and_routing_only')),
  verification_method     TEXT NOT NULL,
  verified_at             TEXT NOT NULL,
  PRIMARY KEY (platform, immutable_principal_id)
);

CREATE TABLE IF NOT EXISTS outbox_send_intents (
  intent_id               TEXT PRIMARY KEY,
  proposer_session_id     TEXT NOT NULL,
  target_channel_anchor   TEXT NOT NULL,
  severity                TEXT NOT NULL CHECK (severity IN ('L0','L1','L2')),
  rendered_body           TEXT NOT NULL,
  tainted_external        INTEGER NOT NULL DEFAULT 0,
  m3_grant_token          TEXT,
  gate_status             TEXT NOT NULL CHECK (gate_status IN ('queued','pending_confirm','suppressed_l0','coalesced_l1','delivered','rejected_policy')),
  created_at              INTEGER NOT NULL,
  delivered_at            INTEGER
);
CREATE INDEX IF NOT EXISTS idx_outbox_intents_status ON outbox_send_intents(gate_status, created_at);
CREATE INDEX IF NOT EXISTS idx_outbox_intents_pending_confirm ON outbox_send_intents(created_at) WHERE gate_status = 'pending_confirm';

CREATE TABLE IF NOT EXISTS security_approval_requests (
  approval_id             TEXT PRIMARY KEY,
  approval_kind           TEXT NOT NULL CHECK (approval_kind IN ('capability_bundle_apply','m3_action_grant','skill_script_promotion','standing_program_activate')),
  target_ref_id           TEXT NOT NULL,
  payload_digest          TEXT NOT NULL,
  decision_card_json      TEXT NOT NULL,
  mirror_to_external_im   INTEGER NOT NULL DEFAULT 0 CHECK (mirror_to_external_im = 0),
  origin_session_id       TEXT,
  origin_message_id       TEXT,
  status                  TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  decided_by_caller_kind  TEXT CHECK (decided_by_caller_kind IN ('desktop','host_own_phone')),
  decided_at              INTEGER,
  expires_at              INTEGER NOT NULL,
  created_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_approvals_pending ON security_approval_requests(status, expires_at);
`

const V59_TASK_COLUMNS: readonly [string, string][] = [
  [
    'verification_status',
    "TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','step1_passed','verified','rejected'))"
  ],
  [
    'mandate_tier',
    "TEXT NOT NULL DEFAULT 'M1_READ_AND_REPORT' CHECK (mandate_tier IN ('M1_READ_AND_REPORT','M2_REVERSIBLE_ROUTINE','M3_HIGH_IMPACT_GATED'))"
  ],
  [
    'primary_surface_kind',
    "TEXT NOT NULL DEFAULT 'chat_only' CHECK (primary_surface_kind IN ('chat_only','multi_mount_fs','exclusive_resource','git_worktree'))"
  ],
  ['is_integration_node', 'INTEGER NOT NULL DEFAULT 0'],
  ['reassignment_count', 'INTEGER NOT NULL DEFAULT 0']
]

/** Install P1 harness control-plane tables, indexes, and additive task columns. */
export function migrateV59(this: OrchestrationDb, current: number): void {
  if (current >= 59) {
    return
  }
  this.db.exec(CREATE_V59_TABLES_SQL)
  if (!this.hasColumn('cross_bot_watchdog_leases', 'last_failure_diff_fingerprint')) {
    this.db.exec(
      'ALTER TABLE cross_bot_watchdog_leases ADD COLUMN last_failure_diff_fingerprint TEXT'
    )
  }
  if (!this.hasColumn('security_approval_requests', 'origin_session_id')) {
    this.db.exec('ALTER TABLE security_approval_requests ADD COLUMN origin_session_id TEXT')
  }
  if (!this.hasColumn('security_approval_requests', 'origin_message_id')) {
    this.db.exec('ALTER TABLE security_approval_requests ADD COLUMN origin_message_id TEXT')
  }
  const outboxDdlRow = this.db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbox_send_intents'")
    .get() as { sql?: string } | undefined
  if (typeof outboxDdlRow?.sql === 'string' && !outboxDdlRow.sql.includes("'pending_confirm'")) {
    this.db.exec(`
      CREATE TABLE outbox_send_intents_next (
        intent_id               TEXT PRIMARY KEY,
        proposer_session_id     TEXT NOT NULL,
        target_channel_anchor   TEXT NOT NULL,
        severity                TEXT NOT NULL CHECK (severity IN ('L0','L1','L2')),
        rendered_body           TEXT NOT NULL,
        tainted_external        INTEGER NOT NULL DEFAULT 0,
        m3_grant_token          TEXT,
        gate_status             TEXT NOT NULL CHECK (gate_status IN ('queued','pending_confirm','suppressed_l0','coalesced_l1','delivered','rejected_policy')),
        created_at              INTEGER NOT NULL,
        delivered_at            INTEGER
      );
      INSERT INTO outbox_send_intents_next
        (intent_id, proposer_session_id, target_channel_anchor, severity, rendered_body,
         tainted_external, m3_grant_token, gate_status, created_at, delivered_at)
      SELECT intent_id, proposer_session_id, target_channel_anchor, severity, rendered_body,
             tainted_external, m3_grant_token, gate_status, created_at, delivered_at
      FROM outbox_send_intents;
      DROP TABLE outbox_send_intents;
      ALTER TABLE outbox_send_intents_next RENAME TO outbox_send_intents;
      CREATE INDEX IF NOT EXISTS idx_outbox_intents_status ON outbox_send_intents(gate_status, created_at);
      CREATE INDEX IF NOT EXISTS idx_outbox_intents_pending_confirm ON outbox_send_intents(created_at) WHERE gate_status = 'pending_confirm';
    `)
  }
  this.db.exec(
    "CREATE INDEX IF NOT EXISTS idx_outbox_intents_pending_confirm ON outbox_send_intents(created_at) WHERE gate_status = 'pending_confirm'"
  )
  for (const [column, definition] of V59_TASK_COLUMNS) {
    if (!this.hasColumn('tasks', column)) {
      this.db.exec(`ALTER TABLE tasks ADD COLUMN ${column} ${definition}`)
    }
  }
}

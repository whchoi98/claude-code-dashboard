// Schemas mirror the live Claude Enterprise Analytics API shapes
// (verified against api.anthropic.com/v1/organizations/analytics/* in 2026-04).

export type Actor = { id: string; email_address: string }

export type ChatMetrics = {
  distinct_conversation_count: number
  message_count: number
  thinking_message_count: number
  distinct_projects_used_count: number
  distinct_projects_created_count: number
  distinct_artifacts_created_count: number
  distinct_skills_used_count: number
  connectors_used_count: number
  distinct_files_uploaded_count: number
  shared_conversations_viewed_count?: number
  distinct_shared_artifacts_viewed_count?: number
}

export type ToolAction = { accepted_count: number; rejected_count: number }

export type ClaudeCodeMetrics = {
  core_metrics: {
    distinct_session_count: number
    commit_count: number
    pull_request_count: number
    lines_of_code: { added_count: number; removed_count: number }
  }
  tool_actions: {
    edit_tool: ToolAction
    multi_edit_tool: ToolAction
    write_tool: ToolAction
    notebook_edit_tool: ToolAction
  }
}

export type OfficeAppMetrics = {
  distinct_session_count: number
  message_count: number
  skills_used_count: number
  distinct_skills_used_count: number
  connectors_used_count: number
  distinct_connectors_used_count: number
}

export type CoworkMetrics = {
  distinct_session_count: number
  action_count: number
  dispatch_turn_count: number
  message_count: number
  file_edit_count: number | null
  edit_tool_count: number | null
  multi_edit_tool_count: number | null
  write_tool_count: number | null
  notebook_edit_tool_count: number | null
  sessions_with_file_edits_count: number | null
  skills_used_count: number
  distinct_skills_used_count: number
  connectors_used_count: number
  distinct_connectors_used_count: number
  // Shipped 2026-08; absent upstream (older archive days / feature not
  // enabled for the org) → null. null means "no data", NOT zero activity.
  plugins_used_count?: number | null
  distinct_plugins_used_count?: number | null
  artifacts_created_count?: number | null
}

export type DesignMetrics = {
  distinct_session_count: number
  distinct_projects_used_count: number
  distinct_projects_created_count: number
  message_count: number
}

// Chat and Cowork unified (product `chat_cowork_unified`, 2026-10): users on
// the unified experience report most chat activity under `chat` and Cowork
// sessions under `sessions` here INSTEAD of chat_metrics / cowork_metrics.
// Omitted on deployments that don't offer it. Read through lib/unified.ts.
export type ChatCoworkUnifiedMetrics = {
  chat?: Partial<ChatMetrics> & { distinct_connectors_used_count?: number }
  sessions?: Partial<CoworkMetrics>
}

export type UserRecord = {
  user: Actor
  chat_metrics: ChatMetrics
  claude_code_metrics: ClaudeCodeMetrics
  office_metrics: {
    excel: OfficeAppMetrics
    powerpoint: OfficeAppMetrics
    word: OfficeAppMetrics
    outlook: OfficeAppMetrics
  }
  cowork_metrics: CoworkMetrics
  design_metrics: DesignMetrics
  chat_cowork_unified_metrics?: ChatCoworkUnifiedMetrics | null
  web_search_count: number
  // 2026-12: requests that ran under a project, chat or session tag (null when
  // tags are not available to the org, or the window is over 31 days), and
  // completed connector file transfers (counted from 2026-12-14; tool-call
  // content does not count, which leaves out Google Drive, Gmail and
  // Microsoft 365).
  claude_apps_tagged_request_count?: number | null
  connector_file_download_count?: number | null
  connector_file_upload_count?: number | null
  // Claude Tag (Claude in Slack, 2026-11): activity by a user who linked a
  // Claude account. OMITTED on deployments without Claude Tag reporting;
  // counters are null when the data could not be read. Slack users who have
  // not linked an account appear only in the summaries claude_tag_* counts.
  claude_tag_metrics?: { active_day_count: number | null; active_message_count: number | null } | null
  // Absolute last-active day (YYYY-MM-DD, independent of the query window).
  // Shipped 2026-08 — absent on older archive days → treat as unknown.
  last_activity_date?: string | null
}

export type Summary = {
  starting_at: string
  ending_at: string
  daily_active_user_count: number
  weekly_active_user_count: number
  monthly_active_user_count: number
  cowork_daily_active_user_count: number
  cowork_weekly_active_user_count: number
  cowork_monthly_active_user_count: number
  // Per-product active users. OMITTED (not 0) while the per-product
  // breakdown is not enabled for the org — absent means "unknown".
  claude_code_daily_active_user_count?: number
  claude_code_weekly_active_user_count?: number
  claude_code_monthly_active_user_count?: number
  chat_daily_active_user_count?: number
  chat_weekly_active_user_count?: number
  chat_monthly_active_user_count?: number
  claude_design_daily_active_user_count?: number
  claude_design_weekly_active_user_count?: number
  claude_design_monthly_active_user_count?: number
  office_agent_daily_active_user_count?: number
  office_agent_weekly_active_user_count?: number
  office_agent_monthly_active_user_count?: number
  science_daily_active_user_count?: number
  science_weekly_active_user_count?: number
  science_monthly_active_user_count?: number
  science_entitled_user_count?: number | null
  // Claude Tag (Claude in Slack): distinct SLACK users, including people who
  // have not linked a Claude account — can exceed daily_active_user_count and
  // assigned_seat_count. Null on unmeasured days and in group-scoped responses.
  claude_tag_daily_active_user_count?: number | null
  claude_tag_weekly_active_user_count?: number | null
  claude_tag_monthly_active_user_count?: number | null
  // Chat and Cowork unified. NOT additive with chat_* / cowork_*: a user can
  // be counted in both on a switch-over day — chart it as its own series.
  chat_cowork_unified_daily_active_user_count?: number
  chat_cowork_unified_weekly_active_user_count?: number
  chat_cowork_unified_monthly_active_user_count?: number
  assigned_seat_count: number
  pending_invite_count: number
  daily_adoption_rate: number
  weekly_adoption_rate: number
  monthly_adoption_rate: number
}

export type Skill = {
  skill_name: string
  // Readable name when skill_name is an opaque id (user/org/plugin skills).
  skill_display_name?: string | null
  distinct_user_count: number
  invocation_count?: number | null
  // private | organization | public (claude.ai only); null elsewhere.
  share_status?: 'private' | 'organization' | 'public' | null
  // Minor units of `currency` (cents). Null when spend reporting is off.
  estimated_overage_spend?: string | null
  attributed_list_price?: string | null
  currency?: string | null
  chat_metrics: { distinct_conversation_skill_used_count: number }
  claude_code_metrics: { distinct_session_skill_used_count: number }
  office_metrics: {
    excel: { distinct_session_skill_used_count: number }
    powerpoint: { distinct_session_skill_used_count: number }
    word?: { distinct_session_skill_used_count: number }
  }
  cowork_metrics: { distinct_session_skill_used_count: number }
  chat_cowork_unified_metrics?: {
    chat?: { distinct_conversation_skill_used_count?: number }
    sessions?: { distinct_session_skill_used_count?: number }
  } | null
}

export type Connector = {
  connector_name: string
  connector_display_name?: string | null
  distinct_user_count: number
  // Tool-call classification; null (never 0) while not reported for the org
  // or the surface. read + write + unclassified = the day's classified calls.
  read_call_count?: number | null
  write_call_count?: number | null
  unclassified_call_count?: number | null
  managed_auth_distinct_user_count?: number | null
  individual_auth_distinct_user_count?: number | null
  chat_metrics: { distinct_conversation_connector_used_count: number }
  claude_code_metrics: { distinct_session_connector_used_count: number }
  office_metrics: {
    excel: { distinct_session_connector_used_count: number }
    powerpoint: { distinct_session_connector_used_count: number }
    word?: { distinct_session_connector_used_count: number }
  }
  cowork_metrics: { distinct_session_connector_used_count: number }
  chat_cowork_unified_metrics?: {
    chat?: { distinct_conversation_connector_used_count?: number }
    sessions?: { distinct_session_connector_used_count?: number }
  } | null
}

export type Plugin = {
  plugin_name: string
  plugin_id?: string | null
  distinct_user_count: number
  install_count: number
  invocation_count: number
  claude_code_metrics: { distinct_session_plugin_used_count: number }
  cowork_metrics?: { distinct_session_plugin_used_count: number }
  // Flat on plugin rows (no chat/sessions split — plugins run in sessions).
  chat_cowork_unified_metrics?: { distinct_session_plugin_used_count?: number } | null
}

export type ChatProject = {
  project_id: string
  project_name: string
  distinct_user_count: number
  distinct_conversation_count: number
  message_count: number
  // Decimal strings in cents; null while spend reporting is off for the org,
  // absent on rows archived before the fields existed.
  estimated_overage_spend?: string | null
  attributed_list_price?: string | null
  currency?: string | null
  created_at: string
  created_by: Actor
}

// GET /v1/organizations/analytics/projects — a project in the new projects
// experience (id `chan_…`), one row per project and product. Classic projects
// (`claude_proj_…`) stay on ChatProject; an upgraded project appears on both
// endpoints under two ids that no field links.
export type SessionProject = {
  project_id: string
  // null for a private, deleted or unnamed project
  project_name: string | null
  // null for a deleted project
  project_status: 'active' | 'archived' | null
  product: 'claude_code' | 'chat_cowork_unified' | string | null
  distinct_user_count: number | null
  // null in date-range rollup mode
  distinct_session_count: number | null
  message_count: number | null
  estimated_overage_spend: string | null
  attributed_list_price: string | null
  currency: string | null
  created_at: string | null
  created_by: { type?: string; user_id?: string; email_address?: string | null } | null
}

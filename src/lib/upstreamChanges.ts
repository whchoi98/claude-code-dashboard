// Upstream counting changes that took effect on a known UTC day and were NOT
// applied to earlier days. A window that holds days on both sides of such a
// date adds up numbers counted two different ways, so the page says so
// (components/UpstreamChangeNote.tsx). A window entirely before or entirely
// after the date is internally consistent and gets no note.
//
// Sources: the Claude Platform release notes (2026-11-20, 2026-11-23) and the
// Analytics API guide's "Cowork connector calls in cloud sessions" section.
// Add an entry here when a release note says "does not recount earlier days".
export type ChangeSurface = 'chat' | 'cowork' | 'adoption'
export type UpstreamChange = { id: string; date: string; surfaces: ChangeSurface[] }

export const UPSTREAM_CHANGES: UpstreamChange[] = [
  // users.web_search_count now counts every search tool Claude uses in chats.
  { id: 'web_search', date: '2026-11-17', surfaces: ['chat'] },
  // connectors: managed_auth_/individual_auth_distinct_user_count undercount fixed.
  { id: 'connector_auth_users', date: '2026-11-19', surfaces: ['adoption'] },
  // Chat and Cowork unified: a chat is a session from the first Bash command /
  // file create / file edit of the UTC day — counts move between chat and sessions.
  { id: 'unified_sessions', date: '2026-11-20', surfaces: ['chat', 'cowork'] },
  // Same change, adoption side: non-Anthropic skill/plugin names are not
  // reported for chats the change reached.
  { id: 'unified_names', date: '2026-11-20', surfaces: ['adoption'] },
  // apps/chat/projects: messages sent after a chat moved into a Cowork cloud
  // session are counted.
  { id: 'classic_projects', date: '2026-11-20', surfaces: ['adoption'] },
  // connectors: distinct_user_count / unclassified_call_count include Cowork
  // cloud sessions; read/write calls can fall as some move to unclassified.
  { id: 'connector_cloud_usage', date: '2026-12-14', surfaces: ['adoption'] },
]

/** Changes for `surface` whose date falls strictly inside [startingDate, endingDate]. */
export function changesInWindow(surface: ChangeSurface, startingDate: string, endingDate: string, changes: UpstreamChange[] = UPSTREAM_CHANGES): UpstreamChange[] {
  if (!startingDate || !endingDate) return []
  return changes.filter((c) => c.surfaces.includes(surface) && startingDate < c.date && c.date <= endingDate)
}

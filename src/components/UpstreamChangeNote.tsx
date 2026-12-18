import { useT } from '../lib/i18n'
import { changesInWindow, type ChangeSurface } from '../lib/upstreamChanges'

/**
 * Neutral note for a window that spans an upstream counting change
 * (lib/upstreamChanges.ts): the days before and after the date were counted
 * differently and earlier days were not recounted, so a rise or fall across
 * that date is not a change in use. Renders nothing for a window that sits on
 * one side of every change.
 */
export function UpstreamChangeNote({ surface, startingDate, endingDate }: { surface: ChangeSurface; startingDate: string; endingDate: string }) {
  const t = useT()
  const changes = changesInWindow(surface, startingDate, endingDate)
  if (changes.length === 0) return null
  return (
    <div role="note" className="mb-4 rounded-lg border border-ink-100 bg-paper-muted px-3 py-2 text-[11px] text-ink-600">
      <p className="font-semibold">{t('upchange.title')}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {changes.map((c) => (
          <li key={c.id}>
            <span className="tabular-nums font-medium">{c.date}</span>
            {' '}
            {t(`upchange.${c.id}` as 'upchange.web_search')}
          </li>
        ))}
      </ul>
    </div>
  )
}

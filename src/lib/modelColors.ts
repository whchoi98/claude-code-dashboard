import { shortModel } from './format'

// Chart colors for model ids. The color belongs to the MODEL, never to its
// position in a chart: the Cost page draws the same models in a pie (sorted
// by spend), two stacks (sorted by id) and a per-user stack (sorted by the
// top users' spend), and an index-based palette painted one model three
// different colors.
//
// Family picks the hue, version picks one of three shades of it. The four
// base colors pass the all-pairs colorblind check on a white card (worst
// simulated ΔE 9.3, normal-vision ΔE 15.9, every base ≥ 3:1 on white). With
// the shades, 2 of the 54 cross-family pairs fall under that target, so a
// chart using these still needs its legend or direct labels.
const FAMILY_SHADES: Record<string, [string, string, string]> = {
  fable:  ['#D97757', '#E19279', '#98533D'],
  opus:   ['#5E4494', '#4B3676', '#382959'],
  sonnet: ['#1E7FB8', '#4B99C6', '#78B2D4'],
  haiku:  ['#8A6D1B', '#6E5716', '#534110'],
}
// Ids outside the four families (a new family name, a non-Claude row).
const OTHER_SHADES = ['#8A8474', '#55524A', '#B5AFA0']

const hash = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

type Parsed = { key: string; family: string | null; major: number; minor: number; step: number }

// `claude-fable-5-2`, `claude_fable_5_2`, a dated id and a `[1m]` variant are
// one model: same key, same color.
function parse(model: string): Parsed {
  const label = shortModel(model).replace(/\s*\[[^\]]*\]$/, '').toLowerCase()
  const family = label.match(/\b(fable|opus|sonnet|haiku)\b/)?.[1] ?? null
  const version = label.match(/(\d+)(?:\.(\d+))?/)
  const major = version ? Number(version[1]) : 0
  const minor = version ? Number(version[2] ?? 0) : 0
  // No table to keep current: consecutive releases land on different shades
  // (5.2/5.1, 5.5/5/4.6, 4.8/4.7/4.6/4.5) and the current release of every
  // family (fable 5.2, opus 5.5, sonnet 5.5, haiku 5.5) sits on its base.
  return { key: label, family, major, minor, step: (2 * major + minor) % 3 }
}

const colorOfParsed = (p: Parsed, step = p.step) =>
  p.family ? FAMILY_SHADES[p.family][step] : OTHER_SHADES[hash(p.key) % OTHER_SHADES.length]

/** The color of one model, read from its id alone. */
export function modelColor(model: string): string {
  return colorOfParsed(parse(model))
}

/**
 * Colors for the models drawn together on one page. Every model starts on
 * `modelColor()`. The shade rule repeats every third step, so two versions
 * of a family further apart can land on one shade (opus 5.5 and opus 4.7);
 * when both are on the page the newer keeps its shade and the older moves to
 * a shade of that family nobody uses. A family has three shades: a fourth
 * version on one page shares one. Build ONE scale from every model the page
 * shows and use it in all of its charts, so they agree.
 */
export function modelColorScale(models: Iterable<string>): (model: string) => string {
  const families = new Map<string, Map<string, Parsed>>()
  for (const m of models) {
    const p = parse(m)
    if (!p.family) continue
    const members = families.get(p.family) ?? new Map<string, Parsed>()
    members.set(p.key, p)
    families.set(p.family, members)
  }
  const assigned = new Map<string, string>()
  for (const members of families.values()) {
    const newestFirst = [...members.values()].sort((a, b) => b.major - a.major || b.minor - a.minor || a.key.localeCompare(b.key))
    const used = new Set<number>()
    for (const p of newestFirst) {
      const step = used.has(p.step) ? ([0, 1, 2].find((s) => !used.has(s)) ?? p.step) : p.step
      used.add(step)
      assigned.set(p.key, colorOfParsed(p, step))
    }
  }
  return (model) => {
    const p = parse(model)
    return assigned.get(p.key) ?? colorOfParsed(p)
  }
}

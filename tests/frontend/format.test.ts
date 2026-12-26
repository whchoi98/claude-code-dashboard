import { describe, expect, it } from 'vitest'
import { fmtCompact, shortModel } from '../../src/lib/format'
import { modelColor, modelColorScale } from '../../src/lib/modelColors'

describe('compact numbers', () => {
  it('scales through k, M and B', () => {
    expect(fmtCompact(950)).toBe('950')
    expect(fmtCompact(12_340)).toBe('12.3k')
    expect(fmtCompact(4_560_000)).toBe('4.6M')
    expect(fmtCompact(11_317_700_000)).toBe('11.3B')
    expect(fmtCompact(-2_500_000_000)).toBe('-2.5B')
    expect(fmtCompact(null)).toBe('—')
  })

  it('promotes values that round up to the next unit', () => {
    expect(fmtCompact(999_949)).toBe('999.9k')
    expect(fmtCompact(999_950)).toBe('1.0M')
    expect(fmtCompact(999_960)).toBe('1.0M')
    expect(fmtCompact(-999_960)).toBe('-1.0M')
    expect(fmtCompact(999_949_999)).toBe('999.9M')
    expect(fmtCompact(999_960_000)).toBe('1.0B')
  })
})

describe('model labels', () => {
  it('joins version digits with a dot in every id spelling', () => {
    expect(shortModel('claude-opus-4-7')).toBe('opus 4.7')
    expect(shortModel('claude_opus_4_7')).toBe('opus 4.7')
    expect(shortModel('claude-sonnet-5-5')).toBe('sonnet 5.5')
    expect(shortModel('global.anthropic.claude-sonnet-5-6')).toBe('sonnet 5.6')
    expect(shortModel('claude-haiku-4-5-20251001')).toBe('haiku 4.5')
    expect(shortModel('claude_3_5_haiku_20241022')).toBe('3.5 haiku')
    expect(shortModel('claude-opus-4')).toBe('opus 4')
    expect(shortModel('global.anthropic.claude-sonnet-5-5')).toBe('sonnet 5.5')
    expect(shortModel('us.anthropic.claude-sonnet-4-5-20250929-v1:0')).toBe('sonnet 4.5')
    expect(shortModel('us-gov.anthropic.claude-sonnet-4-5-20250929-v1:0')).toBe('sonnet 4.5')
    expect(shortModel('claude-sonnet-4-5-20250929[1m]')).toBe('sonnet 4.5 [1m]')
  })

  it('leaves ids that are not Claude models readable', () => {
    expect(shortModel('unspecified')).toBe('unspecified')
  })
})

describe('model colors', () => {
  // Ids as the cost API returned them on 2026-12-18.
  const live = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5',
    'claude-haiku-5-5', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001']

  it('gives one model one color in every spelling', () => {
    const c = modelColor('claude-fable-5-2')
    expect(modelColor('claude_fable_5_2')).toBe(c)
    expect(modelColor('claude-fable-5-2[1m]')).toBe(c)
    expect(modelColor('global.anthropic.claude-fable-5-2')).toBe(c)
    expect(modelColor('claude-haiku-4-5')).toBe(modelColor('claude_haiku_4_5_20251001'))
  })

  it('separates every model seen together in the cost data', () => {
    expect(new Set(live.map(modelColor)).size).toBe(live.length)
  })

  it('puts the current release of each family on the family base color', () => {
    expect(modelColor('claude-fable-5-2')).toBe('#D97757')
    expect(modelColor('claude-opus-5-5')).toBe('#5E4494')
    expect(modelColor('claude-sonnet-5-5')).toBe('#1E7FB8')
    expect(modelColor('claude-haiku-5-5')).toBe('#8A6D1B')
  })

  it('tells apart versions of a family that share a shade, on a page that shows both', () => {
    // 5.5 and 4.7 land on the same shade by rule; so do 5, 4.8 and 4.5.
    expect(modelColor('claude-opus-5-5')).toBe(modelColor('claude-opus-4-7'))
    const longWindow = ['claude-opus-5-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-5', 'claude-sonnet-4-5', 'claude-fable-5-2']
    const colorOf = modelColorScale(longWindow)
    expect(new Set(longWindow.map(colorOf)).size).toBe(longWindow.length)
    // the newer release keeps the color it has everywhere else
    expect(colorOf('claude-opus-5-5')).toBe(modelColor('claude-opus-5-5'))
    expect(colorOf('claude-sonnet-5')).toBe(modelColor('claude-sonnet-5'))
    // every spelling of one model resolves through the scale to one color
    expect(colorOf('claude_opus_4_7')).toBe(colorOf('claude-opus-4-7'))
    // a model the scale was not built with falls back to its own color
    expect(colorOf('claude-haiku-5-5')).toBe(modelColor('claude-haiku-5-5'))
  })

  it('does not move anything when nothing collides', () => {
    const colorOf = modelColorScale(live)
    expect(live.map(colorOf)).toEqual(live.map(modelColor))
  })

  it('keeps an unknown id on a neutral color that does not depend on chart order', () => {
    const c = modelColor('some-other-model')
    expect(['#8A8474', '#55524A', '#B5AFA0']).toContain(c)
    expect(modelColor('some-other-model')).toBe(c)
  })
})

import { describe, expect, it } from 'vitest'
import type { ShotsDocument } from './shot-document'
import { ASPECT_KEY, changedKeys, conflictingKeys, replay } from './shots-draft-merge'

const baseDoc = (): ShotsDocument => ({
  aspect_ratio: '9:16',
  shots: [1, 2, 3].map((index) => ({
    index,
    seconds: 6,
    image_urls: [`https://ex.com/${index}.png`],
    prompt: {
      global_settings: `组 ${index}`,
      timeline: [{ timestamps: [0, 6], prompt: `原 ${index} @Image1`, image_indexes: [1] }],
    },
  })),
})
const edit = (doc: ShotsDocument, index: number, body: string): ShotsDocument => ({
  ...doc,
  shots: doc.shots.map((s) =>
    s.index === index
      ? {
          ...s,
          prompt: {
            ...s.prompt,
            timeline: [{ timestamps: [0, 6], prompt: `${body} @Image1`, image_indexes: [1] }],
          },
        }
      : s,
  ),
})

describe('shots-draft-merge', () => {
  it('无冲突合并保留服务端更新，相同改法不判冲突；画幅/正文/换图各自判冲突并仅重放非冲突组', () => {
    const base = baseDoc()
    const latest = edit(base, 3, '服务端3')
    const mine = { ...edit(base, 1, '本地1'), aspect_ratio: '16:9' }
    const dirty = changedKeys(base, mine)
    expect(dirty).toEqual(new Set([1, ASPECT_KEY]))
    expect(conflictingKeys(base, latest, mine, dirty)).toEqual(new Set())
    expect(replay(latest, mine, dirty)).toEqual({
      ...edit(latest, 1, '本地1'),
      aspect_ratio: '16:9',
    })

    const same = { ...edit(base, 1, '同改'), aspect_ratio: '16:9' }
    expect(conflictingKeys(base, same, same, changedKeys(base, same))).toEqual(new Set())

    const server2 = { ...edit(edit(base, 1, '外1'), 2, '外2'), aspect_ratio: '1:1' }
    const localBase = edit(edit(base, 1, '我1'), 3, '我3')
    const local2: ShotsDocument = {
      ...localBase,
      aspect_ratio: '16:9',
      shots: localBase.shots.map((s) =>
        s.index === 2 ? { ...s, image_urls: ['https://ex.com/up.png'] } : s,
      ),
    }
    const dirty2 = changedKeys(base, local2)
    const conflicts = conflictingKeys(base, server2, local2, dirty2)
    expect(conflicts).toEqual(new Set([1, 2, ASPECT_KEY]))
    expect(replay(server2, local2, new Set([...dirty2].filter((k) => !conflicts.has(k))))).toEqual(
      edit(server2, 3, '我3'),
    )
  })
})

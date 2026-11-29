import { describe, expect, it } from 'vitest'
import type { Shot, ShotsDocument } from './shot-document'
import { ASPECT_KEY, changedKeys, conflictingKeys, replay } from './shots-draft-merge'

const initialDocument = (): ShotsDocument => ({
  aspect_ratio: '9:16',
  shots: [1, 2, 3].map((index) => ({
    index,
    seconds: 6,
    image_urls: [`https://example.com/frame-${index}.png`],
    prompt: {
      global_settings: `镜头组 ${index} 的全局设定`,
      timeline: [{ timestamps: [0, 6], prompt: `原镜头 ${index} @Image1`, image_indexes: [1] }],
    },
  })),
})

const withBody = (shot: Shot, body: string): Shot => ({
  ...shot,
  prompt: {
    ...shot.prompt,
    timeline: shot.prompt.timeline.map((item, position) =>
      position === 0 ? { ...item, prompt: `${body} @Image1` } : item,
    ),
  },
})

const changedBody = (document: ShotsDocument, index: number, body: string): ShotsDocument => ({
  ...document,
  shots: document.shots.map((shot) => (shot.index === index ? withBody(shot, body) : shot)),
})

describe('分镜草稿三方合并与冲突检测', () => {
  it('其它镜头组更新时无冲突，重放同时带回画幅与本地修改并保留服务端更新', () => {
    const base = initialDocument()
    const latest = changedBody(base, 3, '服务端更新第三组')
    const mine = { ...changedBody(base, 1, '本地更新第一组'), aspect_ratio: '16:9' }
    const dirty = changedKeys(base, mine)

    expect(dirty).toEqual(new Set([1, ASPECT_KEY]))
    expect(conflictingKeys(base, latest, mine, dirty)).toEqual(new Set())
    expect(replay(latest, mine, dirty)).toEqual({
      ...changedBody(latest, 1, '本地更新第一组'),
      aspect_ratio: '16:9',
    })
  })

  it('画幅与同组修改各自判冲突，删掉冲突键后只放弃冲突部分、续存不冲突的草稿', () => {
    const base = initialDocument()
    const latest = { ...changedBody(base, 1, '服务端第一组'), aspect_ratio: '1:1' }
    const mine = {
      ...changedBody(changedBody(base, 1, '我的第一组'), 2, '我的第二组'),
      aspect_ratio: '16:9',
    }
    const dirty = changedKeys(base, mine)
    const conflicts = conflictingKeys(base, latest, mine, dirty)

    expect(conflicts).toEqual(new Set([1, ASPECT_KEY]))
    const remaining = new Set([...dirty].filter((key) => !conflicts.has(key)))
    expect(replay(latest, mine, remaining)).toEqual(changedBody(latest, 2, '我的第二组'))
  })

  it('冲突期间继续改动另一组（正文或换图）也会与最新版本重新比较出新增冲突', () => {
    const base = initialDocument()
    const latest = changedBody(changedBody(base, 1, '外部第一组'), 2, '外部第二组')
    const mineWithUpload: ShotsDocument = {
      ...changedBody(base, 1, '我的第一组'),
      shots: changedBody(base, 1, '我的第一组').shots.map((shot) =>
        shot.index === 2
          ? { ...shot, image_urls: ['https://example.com/uploaded-2.png'] }
          : shot.index === 3
            ? withBody(shot, '不冲突第三组')
            : shot,
      ),
    }
    const dirty = changedKeys(base, mineWithUpload)

    expect(conflictingKeys(base, latest, mineWithUpload, dirty)).toEqual(new Set([1, 2]))
    expect(replay(latest, mineWithUpload, new Set([3]))).toEqual(
      changedBody(latest, 3, '不冲突第三组'),
    )
  })

  it('两边改成了同一份内容时不判冲突', () => {
    const base = initialDocument()
    const same = { ...changedBody(base, 1, '同样改法'), aspect_ratio: '16:9' }
    const dirty = changedKeys(base, same)

    expect(conflictingKeys(base, same, same, dirty)).toEqual(new Set())
  })
})

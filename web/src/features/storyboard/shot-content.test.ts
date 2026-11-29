import { describe, expect, it } from 'vitest'
import {
  adjacentFrame,
  contentAfterPickingFrame,
  formatTimecode,
  formatTimeRange,
  framePosition,
  frameUsage,
  promptLength,
  scriptSegments,
  segmentTimeRange,
  shotContents,
  timelineDuration,
} from './shot-content'
import type { Shot } from './shot-document'

const shot: Shot = {
  index: 1,
  seconds: 8,
  image_urls: ['1.png', '2.png', '3.png'],
  prompt: {
    global_settings: '人物跟住 @Image1。',
    timeline: [
      {
        timestamps: [0, 0.1 + 0.2],
        prompt: '走出门 @Image2，看向 @Image1。',
        image_indexes: [2, 1],
      },
      { timestamps: [0.1 + 0.2, 6], prompt: '只有旁白。', image_indexes: [] },
    ],
  },
}
const contents = shotContents(shot)
const byId = (id: string) => {
  const item = contents.find((c) => c.id === id)
  if (item === undefined) throw new Error(`缺少内容 ${id}`)
  return item
}

describe('shot-content', () => {
  it('段落/时间区间/字数与帧导航/位置/共用/选帧落点', () => {
    expect(scriptSegments(contents).map((i) => i.id)).toEqual(['global', 'scene:1', 'scene:2'])
    expect(segmentTimeRange(shot, byId('scene:1'))).toEqual({
      start: 0,
      end: 0.1 + 0.2,
      duration: 0.3,
    })
    expect(segmentTimeRange(shot, byId('scene:2'))?.duration).toBe(5.7)
    expect(segmentTimeRange(shot, byId('global'))).toBeUndefined()
    expect(timelineDuration(shot)).toBe(6)

    const frac: Shot = {
      ...shot,
      prompt: {
        ...shot.prompt,
        timeline: [
          { timestamps: [0, 1.6], prompt: '开场。', image_indexes: [] },
          { timestamps: [1.6, 3.4], prompt: '穿鞋。', image_indexes: [] },
        ],
      },
    }
    const r = segmentTimeRange(frac, byId('scene:2'))
    expect(r?.duration).toBe(1.8)
    expect(r === undefined ? undefined : formatTimeRange(r)).toBe('1.6s – 3.4s')
    expect([0, 1.6, 3.4 - 1.6, 0.1 + 0.2, 21.9].map(formatTimecode)).toEqual([
      '0.0s',
      '1.6s',
      '1.8s',
      '0.3s',
      '21.9s',
    ])
    expect(promptLength('人物跟住 @Image1。\n场景：停车场。')).toBe(14)
    expect(promptLength('  \n ')).toBe(0)

    const s1 = byId('scene:1')
    expect(adjacentFrame(s1, 2, 1)).toBe(1)
    expect(adjacentFrame(s1, 1, 1)).toBeUndefined()
    expect(adjacentFrame(s1, 1, -1)).toBe(2)
    expect(adjacentFrame(s1, 3, 1)).toBeUndefined()
    expect(adjacentFrame(byId('scene:2'), undefined, 1)).toBeUndefined()
    expect(framePosition(s1, 2)).toEqual({ count: 2, index: 1 })
    expect(framePosition(s1, 1)).toEqual({ count: 2, index: 2 })
    expect(framePosition(s1, 3)).toBeUndefined()
    expect([1, 2, 3].map((f) => frameUsage(contents, f))).toEqual([
      '全局设定、镜头 1 共用',
      '镜头 1',
      '未引用',
    ])
    expect(contentAfterPickingFrame(contents, 'scene:1', 1)).toBe('scene:1')
    expect(contentAfterPickingFrame(contents, 'scene:2', 2)).toBe('scene:1')
    expect(contentAfterPickingFrame(contents, 'scene:2', 1)).toBe('global')
    expect(contentAfterPickingFrame(contents, 'scene:1', 3)).toBe('unreferenced')
    expect(contentAfterPickingFrame(contents, 'unreferenced', 2)).toBe('scene:1')
    expect(contentAfterPickingFrame(contents, 'scene:1', 4)).toBeUndefined()
  })
})

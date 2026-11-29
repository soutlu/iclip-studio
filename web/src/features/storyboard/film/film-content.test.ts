import { describe, expect, it } from 'vitest'
import type { FilmFrame, FilmGroup, FilmSetting } from './film.api'
import { contentOfFrame, globalSettingsText, segmentFrames, settingSections } from './film-content'
import { regeneratePrompt } from './film-images'

const mkFrame = (node: string, number: number | null, url: string | null): FilmFrame => ({
  aspectRatio: '9:16',
  kind: 'generated',
  label: node,
  missing: [],
  node,
  number,
  prompt: null,
  url,
})
const mkSetting = (kind: FilmSetting['kind'], label: string | null, text: string): FilmSetting => ({
  images: [],
  kind,
  label,
  shared: false,
  target: `value:${text}`,
  text,
})
const mkShot = (text: string, view: string | null, start: number) => ({
  end: start + 2,
  lines: [],
  parts: [text],
  start,
  target: `shot:board:${start}`,
  view,
})

describe('film-content & regeneratePrompt', () => {
  it('segmentFrames / contentOfFrame 按列表编号去重提取，越界与未进列表编号不误匹配', () => {
    const group: FilmGroup = {
      aspectRatio: '9:16',
      frames: [
        mkFrame('a', 1, 'https://ex.com/a.png'),
        mkFrame('b', 2, 'https://ex.com/b.png'),
        mkFrame('c', 3, null),
        mkFrame('d', 4, 'https://ex.com/d.png'),
        mkFrame('e', null, null),
      ],
      index: 1,
      model: 'seedance',
      prompt: '',
      seconds: 6,
      settings: [
        mkSetting('element', '人物', '甲@Image1'),
        mkSetting('element', '产品', '乙@Image2、@Image4、@Image2'),
      ],
      shots: [
        mkShot('参考@Image3，正文', 'c', 0),
        mkShot('越界@Image9', null, 2),
        mkShot('用@Image1', null, 4),
        mkShot('正文', 'e', 6),
      ],
      video: 'v',
    }
    expect(segmentFrames(group, 'global')).toEqual([1, 2, 4])
    expect([1, 2, 3, 4].map((n) => segmentFrames(group, `scene:${n}`))).toEqual([[3], [], [1], [5]])
    expect(segmentFrames({ ...group, shots: [mkShot('参考@Image5', null, 0)] }, 'scene:1')).toEqual(
      [],
    )
    expect(contentOfFrame(group, 'global', 5)).toBe('scene:4')
  })

  it('settingSections / globalSettingsText 合并连续同名标题，无标题节不补标题；regeneratePrompt 去重编号', () => {
    const settings = [
      mkSetting('shooting', '拍摄与剪辑', '实拍。\n硬切。'),
      mkSetting('element', '产品', '黑鞋 @Image3。'),
      mkSetting('element', '产品', '沙鞋 @Image4。'),
      mkSetting('voice', '声音', '旁白。'),
    ]
    expect(settingSections(settings).map((s) => s.label)).toEqual(['拍摄与剪辑', '产品', '声音'])
    expect(globalSettingsText(settings)).toBe(
      '拍摄与剪辑：\n实拍。\n硬切。\n\n产品：\n黑鞋 @Image3。\n沙鞋 @Image4。\n\n声音：\n旁白。',
    )
    expect(
      globalSettingsText([
        mkSetting('shooting', null, '手持。'),
        mkSetting('element', '人物', '女生。'),
      ]),
    ).toBe('手持。\n\n人物：\n女生。')

    const orig = [
      { kind: 'image' as const, name: '女', url: 'https://ex.com/g.png' },
      { kind: 'text' as const, text: '坡面。' },
    ]
    expect(regeneratePrompt(orig, [...orig])).toBeUndefined()
    expect(
      regeneratePrompt(orig, [
        ...orig,
        { kind: 'image', name: '鞋', url: 'https://ex.com/s.png' },
        { kind: 'image', name: '女', url: 'https://ex.com/g.png' },
      ]),
    ).toEqual({
      referenceImageUrls: ['https://ex.com/g.png', 'https://ex.com/s.png'],
      text: '@Image1坡面。@Image2@Image1',
    })
  })
})

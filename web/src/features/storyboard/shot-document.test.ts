import { describe, expect, it } from 'vitest'
import {
  appendContentImage,
  decodeContentId,
  encodeContentId,
  insertContentReference,
  resolveShotSelection,
  shotContents,
  type ShotContentRef,
} from './shot-content'
import {
  extractImageIndexes,
  formatShotPrompt,
  parseShotsDocument,
  shotName,
  updateTimelinePrompt,
  validateShot,
  validateShotsDocument,
  type Shot,
  type ShotsDocument,
} from './shot-document'

const shot: Shot = {
  image_urls: ['a.png', 'b.png'],
  index: 1,
  prompt: {
    global_settings: '  参考锁定。\n剪辑：硬切。\n',
    timeline: [
      { timestamps: [0, 3.5], prompt: '  开场 @Image2，再看 @Image1。\n', image_indexes: [2, 1] },
      { timestamps: [4.25, 8.5], prompt: '走近鞋面 @Image1。', image_indexes: [1] },
      { timestamps: [8.5, 9], prompt: '只有旁白。', image_indexes: [] },
    ],
  },
  seconds: 6,
}
const doc: ShotsDocument = { aspect_ratio: '9:16', shots: [shot] }
const jShot = (over: Record<string, unknown>) =>
  JSON.stringify({ ...doc, shots: [{ ...shot, ...over }] })
const jItem = (over: Record<string, unknown>) =>
  jShot({ prompt: { ...shot.prompt, timeline: [{ ...shot.prompt.timeline[0], ...over }] } })
const withBody = (prompt: string, image_indexes: number[] = [], index = 2): Shot => ({
  ...shot,
  index,
  prompt: { ...shot.prompt, timeline: [{ timestamps: [0, 6], prompt, image_indexes }] },
})

describe('shot-document', () => {
  it('parseShotsDocument 支持多组/空图组，拒绝结构错/越界/悬空/不一致', () => {
    const s2 = { ...withBody('第二组 @Image1。', [1], 2), image_urls: ['other.png'] }
    const s3 = { ...withBody('纯动作。', [], 3), image_urls: [] }
    const multi: ShotsDocument = { ...doc, shots: [shot, s2, s3] }
    expect(parseShotsDocument(JSON.stringify(multi))).toEqual(multi)
    const empty = (gs: string, p: string, idx: number[]) =>
      jShot({
        image_urls: [],
        prompt: {
          global_settings: gs,
          timeline: [{ timestamps: [0, 6], prompt: p, image_indexes: idx }],
        },
      })
    const invalids = [
      '{ invalid',
      '[]',
      JSON.stringify({ aspect_ratio: '9:16' }),
      jItem({ timestamps: [0, 2, 3] }),
      jItem({ prompt: 1 }),
      jItem({ image_indexes: [0] }),
      jItem({ image_indexes: [3] }),
      jItem({ image_indexes: [1.5] }),
      jItem({ image_indexes: [1, 2] }),
      empty('@Image1', '无图', []),
      empty('设定', '@Image1', [1]),
    ]
    for (const bad of invalids) expect(parseShotsDocument(bad)).toBeNull()
  })

  it('结构化编辑、图片插入/关联与中文校验原因', () => {
    const next = updateTimelinePrompt(shot, 1, '  第二镜 @Image2、@Image2。\n')
    expect(next.prompt.timeline[0]).toBe(shot.prompt.timeline[0])
    expect(next.prompt.timeline[1]?.image_indexes).toEqual([2])
    const cleared = updateTimelinePrompt(shot, 0, '纯文字。')
    expect(cleared.prompt.timeline[0]?.image_indexes).toEqual([])
    expect(validateShot(cleared)).toBeUndefined()
    expect(extractImageIndexes('@Image02 @Image1 @Image2')).toEqual([2, 1])
    expect(validateShot(updateTimelinePrompt(shot, 1, ' \n'))).toContain('第 2 镜')
    expect(validateShot(updateTimelinePrompt(shot, 1, '人物 @Image9。'))).toContain('@Image9')
    expect(validateShotsDocument({ ...doc, shots: [] })).toBe('请至少保留 1 个镜头组')

    const badImg = { ...shot, image_urls: Array.from({ length: 31 }, (_, i) => `${i}.png`) }
    const badTs = {
      ...shot,
      prompt: {
        ...shot.prompt,
        timeline: [{ ...shot.prompt.timeline[0], timestamps: [0, '3.5'] }],
      },
    }
    expect(validateShot(badImg)).toBe('镜头组 1：参考图片最多 30 张')
    expect(validateShot({ ...shot, seconds: 31 })).toBe('镜头组 1：时长须为 4–30 秒的整数')
    expect(validateShot({ ...shot, prompt: { ...shot.prompt, timeline: [] } })).toBe(
      '镜头组 1：请至少保留 1 个镜头',
    )
    expect(validateShot({ ...shot, extra: true } as Shot)).toBe('镜头组 1：包含无法识别的内容')
    expect(validateShot(badTs as Shot)).toBe('镜头组 1 的第 1 镜：格式不正确')

    const body = shot.prompt.timeline[0]?.prompt ?? ''
    const ins = appendContentImage(shot, 'scene:1', 'new.png', { text: body, start: 2, end: 4 })
    expect(ins.image_urls).toEqual(['a.png', 'b.png', 'new.png'])
    expect(ins.prompt.timeline[0]?.prompt).toBe(`${body.slice(0, 2)}@Image3${body.slice(4)}`)
    const stale = appendContentImage(shot, 'scene:2', 'new.png', { text: '旧', start: 0, end: 1 })
    expect(stale.prompt.timeline[1]?.prompt).toBe('走近鞋面 @Image1。 @Image3')
    expect(insertContentReference(shot, 'scene:3', 2).prompt.timeline[2]?.image_indexes).toEqual([
      2,
    ])
    const first = appendContentImage(
      { ...withBody('纯文字。', [], 1), image_urls: [] },
      'scene:1',
      'first.png',
    )
    expect(first.image_urls).toEqual(['first.png'])
    expect(first.prompt.timeline[0]?.prompt).toBe('纯文字。 @Image1')
  })

  it('formatShotPrompt、shotName、内容 id 编解码与 resolveShotSelection', () => {
    const orig = updateTimelinePrompt(shot, 0, '  原文 @Image02。\n')
    expect(formatShotPrompt(orig)).toBe(
      `根据下面的全局设定要求和镜头描述生成一段写实视频。\n\n${orig.prompt.global_settings}\n\n镜头：\n0–3.5秒   原文 @Image02。\n\n4.25–8.5秒 走近鞋面 @Image1。\n8.5–9秒 只有旁白。\n不要生成字幕，不要生成背景音乐。`,
    )
    const timed: Shot = {
      ...shot,
      prompt: {
        ...shot.prompt,
        timeline: [{ timestamps: [1.0004, 2.0006], prompt: '一。', image_indexes: [] }],
      },
    }
    expect(formatShotPrompt(timed).split('\n')).toContain('1–2.001秒 一。')
    expect(shotName(withBody('硬切，走向镜头 @Image2，停下。第二句。\n第二段', [2]))).toBe(
      '硬切，走向镜头，停下',
    )
    expect(shotName(withBody('\n  \n收尾镜头'))).toBe('收尾镜头')
    expect(shotName(withBody('@Image1 @Image2', [1, 2], 3))).toBe('镜头组 3')

    const refs: ShotContentRef[] = [
      { kind: 'global' },
      { kind: 'unreferenced' },
      { kind: 'scene', scene: 3 },
    ]
    for (const ref of refs) expect(decodeContentId(encodeContentId(ref))).toEqual(ref)
    for (const bad of ['', 'scene:0', 'scene:01', 'scene:x', 'Global', 'scene:1 '])
      expect(decodeContentId(bad)).toBeUndefined()

    const contents = shotContents(shot)
    const pick = (content?: string, frame?: number) => {
      const s = resolveShotSelection(contents, { content, frame })
      return [s.content.id, s.frame]
    }
    expect(pick('scene:1', 1)).toEqual(['scene:1', 1])
    expect(pick('scene:1')).toEqual(['scene:1', 2])
    expect(pick('scene:1', 3)).toEqual(['scene:1', 2])
    expect(pick('scene:9', 1)).toEqual(['global', undefined])
    expect(pick('scene:3')).toEqual(['scene:3', undefined])
  })
})

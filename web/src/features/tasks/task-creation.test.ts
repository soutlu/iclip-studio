import { describe, expect, it } from 'vitest'
import { zTaskInputsOutput } from '@/shared/api/generated/zod.gen'
import { buildTaskCreationDraft } from './task-creation'

const U = 'https://assets.example.com'

describe('buildTaskCreationDraft', () => {
  it('仅组装约定字段并按顺序去重附媒体，不修改原需求单；纯媒体无空段，无有效内容返回 null', () => {
    const t = {
      id: '46d82b9c-7456-43f6-bab0-67fb7525dafe',
      title: '需求单名称',
      inputs: zTaskInputsOutput.parse({
        creative_requirement: '  保留原文。\n\n口播：Hello!  \n',
        products: [
          { image_oss_urls: [`${U}/p1.png`], name: '名', style_no: 'S1' },
          { image_oss_urls: [`${U}/p2.png`, `${U}/p1.png`], style_no: 'S2' },
        ],
        reference_image_oss_urls: {
          model: [`${U}/p2.png`, `${U}/m.png`],
          outfit: [`${U}/o.png`],
          prop: [],
        },
        reference_video_oss_url: `${U}/ref.mp4`,
        video_spec: {
          aspect_ratio: '9:16',
          duration_seconds: 25,
          platform: '不发',
          resolution: '1080p',
        },
      }),
    }
    const snap = structuredClone(t)
    const draft = buildTaskCreationDraft(t)
    expect(draft).toMatchObject({ taskId: t.id, title: t.title })
    expect(draft?.content).toEqual([
      {
        type: 'text',
        text: `请基于以下创作要求和参考素材开始创作，用中文回复。\n\n## 创作要求\n- 目标画幅：9:16\n- 目标时长：25 秒\n- 分辨率：1080p\n\n## 需求描述\n${t.inputs.creative_requirement}`,
      },
      { source: { kind: 'url', url: `${U}/p1.png` }, type: 'image' },
      { source: { kind: 'url', url: `${U}/p2.png` }, type: 'image' },
      { source: { kind: 'url', url: `${U}/m.png` }, type: 'image' },
      { source: { kind: 'url', url: `${U}/ref.mp4` }, type: 'video' },
    ])
    expect(t).toEqual(snap)

    Object.assign(t.inputs.video_spec, {
      aspect_ratio: null,
      duration_seconds: null,
      resolution: '',
    })
    t.inputs.creative_requirement = ''
    const mediaOnly = buildTaskCreationDraft(t)
    expect(mediaOnly?.content[0]).toEqual({
      text: '请基于以下创作要求和参考素材开始创作，用中文回复。',
      type: 'text',
    })
    expect(mediaOnly?.content).toHaveLength(5)

    t.inputs.video_spec.resolution = '  '
    t.inputs.creative_requirement = '  \n'
    t.inputs.products = t.inputs.products.map((p) => ({ ...p, image_oss_urls: [] }))
    t.inputs.reference_image_oss_urls.model = []
    t.inputs.reference_video_oss_url = null
    expect(buildTaskCreationDraft(t)).toBeNull()
  })
})

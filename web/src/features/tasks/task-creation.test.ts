import { describe, expect, it } from 'vitest'
import { buildTaskCreationDraft } from './task-creation'
import type { Task } from './tasks.api'

const U = 'https://assets.example.com'

const product = (styleNo: string, overrides: Partial<Task['products'][number]> = {}) => ({
  brand: { id: 2, name: 'DREAM PAIRS' },
  color: 'Black',
  coverUrl: `${U}/${styleNo}-cover.webp`,
  ct: { code: 'DPC', name: 'Dream Pairs Comfort' },
  imageUrls: [],
  styleNo,
  ...overrides,
})

const base = {
  country: 'US',
  deliveryType: 'finished_video',
  description: '通勤场景穿搭，突出鞋面质感。\n\n结尾留品牌字幕。',
  durationSeconds: 15,
  id: '46d82b9c-7456-43f6-bab0-67fb7525dafe',
  number: 10087,
  platform: 'TikTok',
  productionMethod: 'ai',
  products: [product('SDFA24014W')],
  referenceUrls: ['https://example.com/ref-1', 'https://example.com/ref-2'],
  title: '20261216-Q4-DREAM PAIRS-SDFA24014W-TikTok-10087-US',
} satisfies Parameters<typeof buildTaskCreationDraft>[0]

const textOf = (task: Parameters<typeof buildTaskCreationDraft>[0]) =>
  buildTaskCreationDraft(task).content[0]

describe('buildTaskCreationDraft', () => {
  it('文字依次是商品、规格、需求描述、参考链接，标题与单号跟着需求单', () => {
    const draft = buildTaskCreationDraft(base)
    expect(draft).toMatchObject({ taskId: base.id, title: base.title })
    expect(draft.content).toEqual([
      {
        type: 'text',
        text: [
          '请基于以下需求单开始创作，用中文回复。',
          '## 商品\n- SDFA24014W，颜色 Black',
          '## 规格\n- 交付类型：成片\n- 投放平台：TikTok\n- 目标国家：美国（US）\n- 视频时长：15 秒\n- 制作方式：AI',
          `## 需求描述\n${base.description}`,
          '## 参考链接\n- https://example.com/ref-1\n- https://example.com/ref-2',
        ].join('\n\n'),
      },
    ])
  })

  it('没填的段跳过：无颜色、无平台、无时长、空描述、无参考链接；不认识的国家只写代码', () => {
    expect(
      textOf({
        ...base,
        country: 'ZA',
        deliveryType: 're_edit',
        description: '  \n',
        durationSeconds: null,
        platform: null,
        productionMethod: 'live',
        products: [product('SDFA24014W', { color: '' })],
        referenceUrls: [],
      }),
    ).toEqual({
      type: 'text',
      text: [
        '请基于以下需求单开始创作，用中文回复。',
        '## 商品\n- SDFA24014W',
        '## 规格\n- 交付类型：二次剪辑\n- 目标国家：ZA\n- 制作方式：实拍',
      ].join('\n\n'),
    })
  })

  it('图片是各款的全部产品图，按商品顺序去重，不带系统封面；草稿没有标题时用编号', () => {
    const draft = buildTaskCreationDraft({
      ...base,
      products: [
        product('SDFA24014W', { imageUrls: [`${U}/a1.webp`, `${U}/a2.webp`] }),
        product('SDKB2307W', { imageUrls: [] }),
        product('SBLS2407M', { color: 'Brown', imageUrls: [`${U}/c1.webp`, `${U}/a1.webp`] }),
      ],
      title: null,
    })
    expect(draft.title).toBe('#10087')
    expect(draft.content.slice(1)).toEqual(
      [`${U}/a1.webp`, `${U}/a2.webp`, `${U}/c1.webp`].map((url) => ({
        source: { kind: 'url', url },
        type: 'image',
      })),
    )
    expect(JSON.stringify(draft.content)).not.toContain('cover')
    expect(draft.content[0]).toMatchObject({
      text: expect.stringContaining(
        '## 商品\n- SDFA24014W，颜色 Black\n- SDKB2307W，颜色 Black\n- SBLS2407M，颜色 Brown',
      ),
    })
  })
})

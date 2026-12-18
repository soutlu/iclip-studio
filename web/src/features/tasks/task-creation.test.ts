import { describe, expect, it } from 'vitest'
import { buildTaskCreationDraft, type TaskCreationDraft } from './task-creation'
import type { Task } from './tasks.api'

type DraftInput = Parameters<typeof buildTaskCreationDraft>[0]

const U = 'https://assets.example.com'
const STORED = 'https://oss.example.com/references'

const product = (styleNo: string, overrides: Partial<Task['products'][number]> = {}) => ({
  brand: { id: 2, name: 'DREAM PAIRS' },
  color: 'Black',
  coverUrl: `${U}/${styleNo}-cover.webp`,
  ct: { code: 'DPC', name: 'Dream Pairs Comfort' },
  imageUrls: [],
  styleNo,
  ...overrides,
})

const reference = (
  status: Task['references'][number]['status'],
  url: string,
  error: string | null = null,
): Task['references'][number] => ({
  durationMs: status === 'ready' ? 12000 : null,
  error,
  id: crypto.randomUUID(),
  sizeBytes: status === 'ready' ? 2048 : null,
  sourceUrl: status === 'ready' ? 'https://www.tiktok.com/@shop/video/1' : url,
  status,
  url,
})

const person = { avatarUrl: null, departments: [], id: crypto.randomUUID(), name: '治理者' }
const delivery = (version: number, feedback: string | null): Task['deliveries'][number] => ({
  deliveredAt: '2026-12-10T08:00:00Z',
  feedback,
  id: crypto.randomUUID(),
  outcome: feedback === null ? null : 'changes_requested',
  producer: person,
  resolvedAt: feedback === null ? null : '2026-12-11T08:00:00Z',
  resolvedBy: feedback === null ? null : person,
  url: `https://example.com/delivery-${version}`,
  version,
  video: null,
})

const base = {
  country: 'US',
  deliveries: [],
  deliveryType: 'finished_video',
  description: '通勤场景穿搭，突出鞋面质感。\n\n结尾留品牌字幕。',
  durationSeconds: 15,
  id: '46d82b9c-7456-43f6-bab0-67fb7525dafe',
  number: 10087,
  platform: 'TikTok',
  productionMethod: 'ai',
  products: [product('SDFA24014W')],
  references: [
    reference('link', 'https://example.com/ref-1'),
    reference('link', 'https://example.com/ref-2'),
  ],
  stage: 'producing',
  title: '20261216_DREAM PAIRS_SDFA24014W_TikTok_10087_US',
} satisfies DraftInput

const SPECS =
  '## 规格\n- 交付类型：成片\n- 投放平台：TikTok\n- 目标国家：美国（US）\n- 视频时长：15 秒\n- 制作方式：AI'

const textIn = ({ content: [first] }: TaskCreationDraft) =>
  first?.type === 'text' ? first.text : ''
const textOf = (task: DraftInput) => textIn(buildTaskCreationDraft(task))

describe('buildTaskCreationDraft', () => {
  it('文字依次是商品、规格、需求描述、参考链接，标题与单号跟着需求单', () => {
    const draft = buildTaskCreationDraft(base)
    expect(draft).toMatchObject({ taskId: base.id, title: base.title })
    expect(draft.content).toEqual([
      {
        type: 'text',
        text: [
          '请基于以下需求单开始创作，用中文回复。',
          '## 商品\n- SDFA24014W，颜色 Black，未提供产品图',
          SPECS,
          `## 需求描述\n${base.description}`,
          '## 参考链接\n- https://example.com/ref-1\n- https://example.com/ref-2',
        ].join('\n\n'),
      },
    ])
  })

  it('没填的段跳过：无颜色、无平台、无时长、空描述、无参考项；不认识的国家只写代码', () => {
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
        references: [],
      }),
    ).toBe(
      [
        '请基于以下需求单开始创作，用中文回复。',
        '## 商品\n- SDFA24014W，未提供产品图',
        '## 规格\n- 交付类型：二次剪辑\n- 目标国家：ZA\n- 制作方式：实拍',
      ].join('\n\n'),
    )
  })

  it('已转存的参考项按顺序作为视频附件排在产品图之后，不在文字里列；其余照状态列在参考链接里', () => {
    const draft = buildTaskCreationDraft({
      ...base,
      products: [product('SDFA24014W', { imageUrls: [`${U}/a1.webp`] })],
      references: [
        reference('ready', `${STORED}/v1.mp4`),
        reference('link', 'https://example.com/ref-link'),
        reference('pending', 'https://www.tiktok.com/@shop/video/2'),
        reference('ready', `${STORED}/v2.mp4`),
        reference('failed', 'https://www.instagram.com/reel/3', 'TikHub 返回 404'),
      ],
    })
    expect(draft.content.slice(1)).toEqual([
      { source: { kind: 'url', url: `${U}/a1.webp` }, type: 'image' },
      { source: { kind: 'url', url: `${STORED}/v1.mp4` }, type: 'video' },
      { source: { kind: 'url', url: `${STORED}/v2.mp4` }, type: 'video' },
    ])
    const text = textIn(draft)
    expect(
      text.endsWith(
        [
          '\n\n## 参考链接',
          '- https://example.com/ref-link',
          '- https://www.tiktok.com/@shop/video/2（正在转存，暂时无法拆解）',
          '- https://www.instagram.com/reel/3（转存失败，暂时无法拆解）',
        ].join('\n'),
      ),
    ).toBe(true)
    expect(text).not.toContain(STORED)
    expect(text).not.toContain('TikHub 返回 404')
  })

  it('参考项全部已转存时不出现参考链接段', () => {
    const draft = buildTaskCreationDraft({
      ...base,
      references: [reference('ready', `${STORED}/v1.mp4`)],
    })
    expect(textIn(draft)).not.toContain('## 参考链接')
    expect(draft.content.slice(1)).toEqual([
      { source: { kind: 'url', url: `${STORED}/v1.mp4` }, type: 'video' },
    ])
  })

  it('待修改的单在开场句后带最新一版的修改意见', () => {
    expect(
      textOf({
        ...base,
        deliveries: [delivery(1, '节奏太慢'), delivery(2, '鞋面再亮一点。\n结尾加价格。')],
        references: [],
        stage: 'changes_requested',
      }),
    ).toBe(
      [
        '请根据以下需求单和第 2 版的修改意见进行创作，用中文回复。',
        '## 修改意见（第 2 版）\n鞋面再亮一点。\n结尾加价格。',
        '## 商品\n- SDFA24014W，颜色 Black，未提供产品图',
        SPECS,
        `## 需求描述\n${base.description}`,
      ].join('\n\n'),
    )
  })

  it.each([
    ['待重交', 'delivery_withdrawn', [delivery(1, '节奏太慢')]],
    ['进行中', 'producing', [delivery(1, '节奏太慢')]],
    ['待修改但最新一版意见为空', 'changes_requested', [delivery(1, '节奏太慢'), delivery(2, ' ')]],
  ] as const)('%s的单不带修改意见', (_, stage, deliveries) => {
    const text = textOf({ ...base, deliveries: [...deliveries], stage })
    expect(text.startsWith('请基于以下需求单开始创作，用中文回复。\n\n## 商品\n')).toBe(true)
    expect(text).not.toContain('修改意见')
    expect(text).not.toContain('节奏太慢')
  })

  it('产品图按商品顺序去重编号，商品行写明对应哪几张，共用的图复用编号，没有图的写明；不带系统封面；草稿没有标题时用编号', () => {
    const draft = buildTaskCreationDraft({
      ...base,
      products: [
        product('SDFA24014W', { imageUrls: [`${U}/a1.webp`, `${U}/a2.webp`] }),
        product('SDKB2307W', { imageUrls: [] }),
        product('SBLS2407M', { color: 'Brown', imageUrls: [`${U}/c1.webp`, `${U}/a1.webp`] }),
      ],
      references: [],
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
        '## 商品\n- SDFA24014W，颜色 Black，对应产品图 1、2\n- SDKB2307W，颜色 Black，未提供产品图\n- SBLS2407M，颜色 Brown，对应产品图 3、1\n\n## 规格',
      ),
    })
  })

  it('多款商品、四种参考状态、待修改一起出现时的完整开场内容', () => {
    const draft = buildTaskCreationDraft({
      ...base,
      deliveries: [delivery(1, '换个开头'), delivery(2, '鞋面再亮一点，结尾加价格。')],
      products: [
        product('SDFA24014W', { imageUrls: [`${U}/a1.webp`, `${U}/a2.webp`] }),
        product('SBLS2407M', { color: 'Brown', imageUrls: [`${U}/a2.webp`, `${U}/c1.webp`] }),
        product('SDKB2307W', { color: '' }),
      ],
      references: [
        reference('ready', `${STORED}/v1.mp4`),
        reference('link', 'https://example.com/ref-link'),
        reference('pending', 'https://www.tiktok.com/@shop/video/2'),
        reference('failed', 'https://www.instagram.com/reel/3', 'TikHub 返回 404'),
      ],
      stage: 'changes_requested',
    })
    expect(draft.content).toEqual([
      {
        type: 'text',
        text: [
          '请根据以下需求单和第 2 版的修改意见进行创作，用中文回复。',
          '## 修改意见（第 2 版）\n鞋面再亮一点，结尾加价格。',
          '## 商品\n- SDFA24014W，颜色 Black，对应产品图 1、2\n- SBLS2407M，颜色 Brown，对应产品图 2、3\n- SDKB2307W，未提供产品图',
          SPECS,
          `## 需求描述\n${base.description}`,
          '## 参考链接\n- https://example.com/ref-link\n- https://www.tiktok.com/@shop/video/2（正在转存，暂时无法拆解）\n- https://www.instagram.com/reel/3（转存失败，暂时无法拆解）',
        ].join('\n\n'),
      },
      { source: { kind: 'url', url: `${U}/a1.webp` }, type: 'image' },
      { source: { kind: 'url', url: `${U}/a2.webp` }, type: 'image' },
      { source: { kind: 'url', url: `${U}/c1.webp` }, type: 'image' },
      { source: { kind: 'url', url: `${STORED}/v1.mp4` }, type: 'video' },
    ])
  })
})

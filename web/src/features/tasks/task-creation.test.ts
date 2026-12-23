import { describe, expect, it } from 'vitest'
import type { ComposerPart } from '@/shared/ui/composer'
import { taskCreationMessage, taskRevisionMessage } from './task-creation'
import type { Task } from './tasks.api'

type Input = Pick<
  Task,
  | 'country'
  | 'deliveries'
  | 'description'
  | 'durationSeconds'
  | 'id'
  | 'platform'
  | 'products'
  | 'references'
  | 'stage'
>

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
): Task['references'][number] => ({
  durationMs: status === 'ready' ? 12000 : null,
  error: status === 'failed' ? '无法下载' : null,
  id: crypto.randomUUID(),
  sizeBytes: status === 'ready' ? 2048 : null,
  sourceUrl: status === 'ready' ? 'https://www.tiktok.com/@shop/video/1' : url,
  status,
  url,
})

const person = { avatarUrl: null, departments: [], id: crypto.randomUUID(), name: '治理者' }
const delivery = (
  version: number,
  feedback: string | null,
  video: Task['deliveries'][number]['video'] = null,
): Task['deliveries'][number] => ({
  deliveredAt: '2026-12-10T08:00:00Z',
  feedback,
  id: crypto.randomUUID(),
  outcome: feedback === null ? null : 'changes_requested',
  producer: person,
  resolvedAt: feedback === null ? null : '2026-12-11T08:00:00Z',
  resolvedBy: feedback === null ? null : person,
  url: null,
  version,
  video,
})

const V2_VIDEO = {
  durationMs: 15000,
  fileName: '夏季通勤_V2.mp4',
  sizeBytes: 4096,
  url: 'https://oss.example.com/deliveries/9f1c.mp4',
}

const base: Input = {
  country: 'US',
  deliveries: [],
  description: '通勤场景穿搭，突出鞋面质感。\n\n结尾留品牌字幕。',
  durationSeconds: 15,
  id: '46d82b9c-7456-43f6-bab0-67fb7525dafe',
  platform: 'TikTok',
  products: [
    product('SDFA24014W', { imageUrls: [`${U}/a.jpg`, `${U}/b.jpg`, `${U}/a.jpg`] }),
    product('SDKB2307W', { color: 'Brown', imageUrls: [`${U}/b.jpg`] }),
  ],
  references: [
    reference('ready', `${STORED}/ref-1.mp4`),
    reference('link', 'https://example.com/ref-link'),
    reference('pending', 'https://www.tiktok.com/@shop/video/2'),
    reference('failed', 'https://www.tiktok.com/@shop/video/3'),
    reference('ready', `${STORED}/ref-2.mp4`),
  ],
  stage: 'producing',
}

const changesRequested: Input = {
  ...base,
  deliveries: [delivery(1, '节奏太慢'), delivery(2, '  换成户外场景\n', V2_VIDEO)],
  stage: 'changes_requested',
}

/** 附件的 attId 每次随机，比对时只看类型、名字和地址。 */
const view = (parts: readonly ComposerPart[] | null) => {
  if (parts === null) throw new Error('没有组装出消息')
  return parts.map((part) =>
    part.kind === 'text'
      ? part.text
      : { kind: part.media.kind, name: part.media.name, url: part.media.url },
  )
}
const image = (name: string) => ({ kind: 'image', name, url: `${U}/${name}` })
const video = (url: string, name = url.slice(url.lastIndexOf('/') + 1)) => ({
  kind: 'video',
  name,
  url,
})

const SPECS = '视频规格\n- 投放平台：TikTok\n- 目标市场：美国\n- 视频时长：15 秒'
const DESCRIPTION = '通勤场景穿搭，突出鞋面质感。\n\n结尾留品牌字幕。'
const PRODUCTS_AND_REFERENCES = [
  image('a.jpg'),
  image('b.jpg'),
  '\n\n产品二（Brown）\n',
  image('b.jpg'),
  '\n\n参考视频\n',
  video(`${STORED}/ref-1.mp4`),
  video(`${STORED}/ref-2.mp4`),
]
const REVISION_OPENING = '请根据以下修改意见调整视频，其他内容保持不变，用中文回复。'

describe('taskCreationMessage', () => {
  it('首次创作：开场、创作要求、规格、各款产品图与已转存的参考视频图文穿插', () => {
    expect(view(taskCreationMessage(base))).toEqual([
      `请根据以下要求创作视频，用中文回复。\n\n创作要求\n${DESCRIPTION}\n\n${SPECS}\n\n产品一（Black）\n`,
      ...PRODUCTS_AND_REFERENCES,
    ])
  })

  it('待修改：修改意见与上一版视频在原始创作要求之前，取最后一版', () => {
    expect(view(taskCreationMessage(changesRequested))).toEqual([
      `${REVISION_OPENING}\n\n修改意见\n换成户外场景\n\n上一版视频\n`,
      video(V2_VIDEO.url, '夏季通勤_V2.mp4'),
      `\n\n原始创作要求\n${DESCRIPTION}\n\n${SPECS}\n\n产品一（Black）\n`,
      ...PRODUCTS_AND_REFERENCES,
    ])
  })

  it('最后一版意见为空或不是待修改时按首次创作组装', () => {
    const blank = { ...changesRequested, deliveries: [delivery(1, '节奏太慢'), delivery(2, ' ')] }
    const withdrawn = { ...changesRequested, stage: 'delivery_withdrawn' as const }
    for (const task of [blank, withdrawn]) {
      expect(view(taskCreationMessage(task))).toEqual(view(taskCreationMessage(base)))
    }
  })

  it('只有一款写「产品」；颜色为空或不限颜色时不加括号；没有产品图时写明', () => {
    const one = {
      ...base,
      products: [product('A1', { imageUrls: [`${U}/a.jpg`] })],
      references: [],
    }
    expect(view(taskCreationMessage(one)).slice(-2)).toEqual([
      expect.stringMatching(/\n\n产品（Black）\n$/),
      image('a.jpg'),
    ])

    const plain = {
      ...base,
      products: [product('A1', { color: ' ' }), product('A2', { color: '不限颜色' })],
      references: [],
    }
    expect(view(taskCreationMessage(plain))).toEqual([
      expect.stringMatching(/\n\n产品一\n未提供产品图\n\n产品二\n未提供产品图$/),
    ])
  })

  it('同一款的各个颜色共用一个序号，只有一款时都写「产品」', () => {
    const black = product('A1', { imageUrls: [`${U}/a.jpg`] })
    const brown = product('A1', { color: 'Brown', imageUrls: [`${U}/b.jpg`] })
    const other = product('A2', { imageUrls: [`${U}/c.jpg`] })
    const mixed = { ...base, products: [black, other, brown], references: [] }
    expect(view(taskCreationMessage(mixed))).toEqual([
      expect.stringMatching(/\n\n产品一（Black）\n$/),
      image('a.jpg'),
      '\n\n产品一（Brown）\n',
      image('b.jpg'),
      '\n\n产品二（Black）\n',
      image('c.jpg'),
    ])

    const single = { ...base, products: [black, brown], references: [] }
    expect(view(taskCreationMessage(single))).toEqual([
      expect.stringMatching(/\n\n产品（Black）\n$/),
      image('a.jpg'),
      '\n\n产品（Brown）\n',
      image('b.jpg'),
    ])
  })

  it('没有需求描述、平台、时长和已转存参考视频时整段或整行省略，查不到的国家写代码', () => {
    const sparse = {
      ...base,
      country: 'ZZ',
      description: '  ',
      durationSeconds: null,
      platform: null,
      products: [product('A1', { imageUrls: [`${U}/a.jpg`] })],
      references: [reference('link', 'https://example.com/ref'), reference('pending', 'x')],
    }
    expect(view(taskCreationMessage(sparse))).toEqual([
      '请根据以下要求创作视频，用中文回复。\n\n视频规格\n- 目标市场：ZZ\n\n产品（Black）\n',
      image('a.jpg'),
    ])
  })
})

describe('taskRevisionMessage', () => {
  it('只有开场、修改意见和上一版视频', () => {
    expect(view(taskRevisionMessage(changesRequested))).toEqual([
      `${REVISION_OPENING}\n\n修改意见\n换成户外场景\n\n上一版视频\n`,
      video(V2_VIDEO.url, '夏季通勤_V2.mp4'),
    ])
  })

  it('最后一版没有视频时省略「上一版视频」', () => {
    const noVideo = { ...changesRequested, deliveries: [delivery(1, '换成户外场景')] }
    expect(view(taskRevisionMessage(noVideo))).toEqual([
      `${REVISION_OPENING}\n\n修改意见\n换成户外场景`,
    ])
  })

  it('没有修改意见时为 null', () => {
    expect(taskRevisionMessage(base)).toBeNull()
    expect(
      taskRevisionMessage({
        ...changesRequested,
        deliveries: [delivery(1, ''), delivery(2, null)],
      }),
    ).toBeNull()
  })
})

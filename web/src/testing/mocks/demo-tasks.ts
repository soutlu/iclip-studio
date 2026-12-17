import sampleVideoUrl from '../fixtures/sample-video.mp4?no-inline'
import apparelImage from './assets/apparel.webp'
import backpackImage from './assets/backpack.webp'
import loafersImage from './assets/loafers.webp'
import type { MockConversation } from './conversations'
import { mockAuthUser, mockGovernor, mockUsers } from './handlers'
import { seedDemoPublication, type DemoPublication } from './publications'
import {
  addMockTask,
  mockDelivery,
  mockDeliveryFileName,
  mockTaskUser,
  setMockStyleCover,
  submitMockTask,
  type MockTask,
} from './tasks'

type Person = 'me' | 'governor' | '小王' | '周宁' | '孙悦'

/** 一版交付：视频（扩展名、时长秒数、大小 MB），文件名按交付规则由标题与版本号生成；没有视频就只有交付链接。 */
type DemoVersion = {
  video?: { ext: '.mp4' | '.mov'; seconds: number; mb: number }
  /** 有没有交付链接；没有视频时一定有。 */
  link?: boolean
  /** 下单人给这一版的结论；不写就是还没有结论（只能是最新一版）。 */
  outcome?: 'accepted' | 'changes_requested'
  feedback?: string
}

type DemoTask = {
  status: MockTask['status']
  creator: Person
  producer?: Person
  products: readonly { styleNo: string; color: string; image?: string }[]
  /** 相对今天的天数；不写就是没定期望交付日。 */
  due?: number
  description?: string
  fields?: Partial<
    Pick<MockTask, 'country' | 'deliveryType' | 'durationSeconds' | 'platform' | 'productionMethod'>
  >
  /** 挂到这张单上的已有对话，主人须是制作人。 */
  conversations?: readonly string[]
  /** 各版交付，按版本号升序；需求单的状态与最后一版的结论对得上。 */
  versions?: readonly DemoVersion[]
  /** 验收通过的那一版发布到 TikTok 的情况，见 `seedDemoPublication`。 */
  publication?: DemoPublication
}

const DEMO_TASKS: readonly DemoTask[] = [
  {
    status: 'producing',
    creator: 'governor',
    producer: 'me',
    products: [{ styleNo: 'SBLS2407M', color: 'Black', image: loafersImage }],
    due: 3,
    description: '复刻参考片的运镜和光线，以开箱、皮革细节与上脚展示突出乐福鞋的轻便和质感。',
    fields: { platform: 'TikTok', durationSeconds: 15 },
    conversations: ['乐福鞋 · 完全复刻'],
  },
  {
    status: 'producing',
    creator: '小王',
    producer: 'me',
    products: [
      { styleNo: 'SDLS26012W', color: 'Beige', image: apparelImage },
      { styleNo: 'SDFA24014W', color: 'White' },
    ],
    due: -2,
    description: '制作亚麻衬衫面料短片，采用自然光与面料特写，缩短开场，保留松弛的穿搭氛围。',
    fields: {
      country: 'GB',
      deliveryType: 'raw_footage',
      platform: 'Instagram',
      productionMethod: 'live',
    },
    conversations: ['夏季亚麻系列广告', '亚麻衬衫二剪'],
  },
  {
    status: 'producing',
    creator: 'me',
    producer: '小王',
    products: [{ styleNo: 'SDKB2307W', color: 'Brown', image: apparelImage }],
    due: 7,
    description: '为秋季新品制作上新短片，展示柔软面料、日常穿搭与门店陈列，整体色调温暖自然。',
    fields: { country: 'DE', deliveryType: 'remix', platform: 'Amazon', durationSeconds: 30 },
    conversations: ['小王 · 秋季新品短片', '小王 · 通勤鞋开箱'],
  },
  {
    status: 'delivered',
    creator: 'me',
    producer: 'governor',
    products: [{ styleNo: 'NMUMHB2505', color: 'Grey', image: backpackImage }],
    due: 1,
    description: '秋冬企划样片，先出门店陈列参考，再出 20 秒竖屏成片。',
    fields: { platform: 'TikTok', durationSeconds: 20 },
    conversations: ['治理者 · 秋冬企划样片', '治理者 · 门店陈列参考'],
    versions: [{ link: true }],
  },
  {
    status: 'producing',
    creator: 'governor',
    producer: 'me',
    products: [{ styleNo: 'SBWS2510M', color: 'Navy', image: apparelImage }],
    due: 12,
    description: '根据商品参考图先整理 8 个镜头的文字分镜，明确景别、运镜和面料细节。',
    fields: { deliveryType: 're_edit', platform: 'YouTube' },
    conversations: ['无图分镜草稿'],
  },
  {
    status: 'accepted',
    creator: '周宁',
    producer: 'me',
    products: [{ styleNo: 'DWUMSB2520', color: 'Black', image: backpackImage }],
    due: -1,
    description: '用白天通勤与城市夜景展示背包的大容量和防泼水细节，制作 15 秒竖屏短片。',
    fields: { platform: 'TikTok', durationSeconds: 15 },
    conversations: ['夜景延时素材生成', '通勤背包短视频', '产品宣传片 · 分镜生成中'],
    versions: [
      {
        video: { ext: '.mp4', seconds: 15, mb: 38.6 },
        outcome: 'changes_requested',
        feedback:
          '片头 3 秒节奏偏慢，夜景那段再靠前一点；侧袋的特写不够清楚，补一个近景。\n字幕换成品牌字体。',
      },
      { video: { ext: '.mp4', seconds: 15, mb: 41.2 }, outcome: 'accepted' },
    ],
    publication: 'data',
  },
  {
    status: 'submitted',
    creator: 'governor',
    products: [{ styleNo: 'SDPU26016W', color: 'Pink' }],
    due: 10,
    description: '春季粉色系上新，突出鞋面材质与上脚效果。',
    fields: { platform: '抖音', country: 'CN' },
  },
  {
    status: 'submitted',
    creator: '小王',
    products: [
      { styleNo: 'SDLS26012W', color: 'Black', image: apparelImage },
      { styleNo: 'SDFA24014W', color: 'Beige', image: apparelImage },
      { styleNo: 'NMUMHB2505', color: 'Olive' },
    ],
    due: 5,
    description: '三款合拍一条穿搭合集，每款各占一段，结尾放全家福。',
    fields: { deliveryType: 'remix', platform: 'Facebook', durationSeconds: 45 },
  },
  // 已验收、投放 TikTok、还没发布，有发布权限的人（治理者）可以发布
  {
    status: 'accepted',
    creator: 'me',
    producer: 'governor',
    products: [{ styleNo: 'SBLS2407M', color: 'Tan', image: loafersImage }],
    due: 4,
    description: '浅棕色乐福鞋的通勤穿搭短片。',
    fields: { platform: 'TikTok', country: 'CA', durationSeconds: 15 },
    versions: [{ video: { ext: '.mp4', seconds: 15, mb: 36.4 }, outcome: 'accepted' }],
  },
  {
    status: 'withdrawn',
    creator: 'me',
    products: [{ styleNo: 'SDKB2307W', color: 'Black' }],
    due: 2,
    description: '靴款雪地实拍，因档期取消。',
    fields: { productionMethod: 'live', country: 'JP' },
  },
  {
    status: 'withdrawn',
    creator: '孙悦',
    products: [{ styleNo: 'SDPU26016W', color: 'White', image: loafersImage }],
    due: 6,
    description: '大促预热素材，活动取消后撤回。',
    fields: { deliveryType: 'raw_footage', platform: '官网' },
  },
  {
    status: 'delivered',
    creator: 'me',
    producer: '周宁',
    products: [{ styleNo: 'DWUMSB2520', color: 'Grey' }],
    due: -5,
    description: '背包开箱素材，10 秒竖屏，突出拉链顺滑和内部分层。',
    fields: { deliveryType: 'raw_footage', durationSeconds: 10 },
    versions: [
      {
        video: { ext: '.mp4', seconds: 10, mb: 24.3 },
        outcome: 'changes_requested',
        feedback: '开箱前 3 秒太拖，直接从拉开拉链开始；内部分层的镜头再多给两秒。',
      },
      {
        video: { ext: '.mp4', seconds: 10, mb: 22.8 },
        outcome: 'changes_requested',
        feedback:
          '节奏好多了。结尾全景停留太短，延长到 2 秒；字幕换成品牌字体，颜色别用纯白。\n另外第 6 秒有一帧跳色，麻烦检查一下。',
      },
      { video: { ext: '.mov', seconds: 11, mb: 31.5 } },
    ],
  },
  {
    status: 'producing',
    creator: '孙悦',
    producer: '周宁',
    products: [{ styleNo: 'SBWS2510M', color: 'Grey', image: loafersImage }],
    due: 8,
    description: '商务鞋款的场景短片，办公室与通勤两个场景。',
    fields: { platform: 'Amazon', country: 'FR' },
  },
  { status: 'draft', creator: 'me', products: [{ styleNo: 'SDLS26012W', color: '' }] },
  {
    status: 'draft',
    creator: 'me',
    products: [
      { styleNo: 'NMUMHB2505', color: 'Black', image: backpackImage },
      { styleNo: 'DWUMSB2520', color: '' },
    ],
    due: 9,
    description: '户外系列的组合短片，还在整理参考。',
    fields: { platform: 'TikTok' },
  },
  { status: 'draft', creator: 'governor', products: [{ styleNo: 'SBLS2407M', color: 'Black' }] },
  // 测试用户既不是下单人也不是制作人的已交付单；排在最后，不改前面各单的编号
  {
    status: 'delivered',
    creator: '孙悦',
    producer: '小王',
    products: [{ styleNo: 'SDFA24014W', color: 'Olive', image: loafersImage }],
    due: -3,
    description: '平底鞋的街拍穿搭混剪，节奏轻快，结尾给出价格信息。',
    fields: { deliveryType: 'remix', platform: 'TikTok', country: 'GB', durationSeconds: 20 },
    versions: [{ link: true }],
  },
  // 以下三张已验收、投放 TikTok，演示发布的其余情况；接在最后，不改前面各单的编号
  {
    status: 'accepted',
    creator: 'governor',
    producer: 'me',
    products: [{ styleNo: 'DWUMSB2520', color: 'Ivory', image: backpackImage }],
    due: -6,
    description: '雪地实拍的背包户外短片，保留自然光。',
    fields: { platform: 'TikTok', country: 'CA', productionMethod: 'live', durationSeconds: 15 },
    versions: [{ video: { ext: '.mp4', seconds: 14, mb: 33.1 }, outcome: 'accepted' }],
    publication: 'partial',
  },
  {
    status: 'accepted',
    creator: 'me',
    producer: '周宁',
    products: [{ styleNo: 'SDFA24014W', color: 'Beige', image: loafersImage }],
    due: -1,
    description: '芭蕾平底鞋的斑马线街拍，保留自然步态。',
    fields: { platform: 'TikTok', productionMethod: 'live', durationSeconds: 15 },
    versions: [{ video: { ext: '.mp4', seconds: 14, mb: 29.7 }, outcome: 'accepted' }],
    publication: 'pending',
  },
  {
    status: 'accepted',
    creator: 'me',
    producer: 'governor',
    products: [{ styleNo: 'SBWS2510M', color: 'Black', image: apparelImage }],
    due: -2,
    description: '商务鞋款的通勤穿搭短片，突出鞋面光泽。',
    fields: { platform: 'TikTok', durationSeconds: 15 },
    versions: [{ video: { ext: '.mp4', seconds: 15, mb: 35.2 }, outcome: 'accepted' }],
    publication: 'failed',
  },
]

const DAY = 86_400_000

const dateAfter = (days: number) => {
  const day = new Date(Date.now() + days * DAY)
  return [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0'),
  ].join('-')
}

const accountOf = (person: Person) => {
  if (person === 'me') return mockAuthUser
  if (person === 'governor') return mockGovernor
  const user = mockUsers.find((one) => one.displayName === person)
  if (user === undefined) throw new Error(`演示需求单找不到用户「${person}」`)
  return user
}

/**
 * 演示需求单：各种状态、有图没图、多款商品、不同下单人和制作人都有；交付过的单带各版交付与结论，标了
 * `publication` 的单验收通过的那一版按它记一条发布；进行中和交付过的单挂上制作人的已有对话。
 */
export function seedDemoTasks(conversations: readonly MockConversation[]) {
  const absolute = (image: string) => new URL(image, window.location.origin).href
  setMockStyleCover('SDFA24014W', absolute(apparelImage))
  setMockStyleCover('SDPU26016W', absolute(loafersImage))
  setMockStyleCover('DWUMSB2520', absolute(backpackImage))

  for (const [index, demo] of DEMO_TASKS.entries()) {
    const creator = mockTaskUser(accountOf(demo.creator))
    const createdAt = new Date(Date.now() - (DEMO_TASKS.length - index) * DAY)
    const task: MockTask = addMockTask('', {
      claimedAt: null,
      createdAt: createdAt.toISOString(),
      creator,
      deadline: demo.due === undefined ? null : dateAfter(demo.due),
      description: demo.description ?? '',
      producer: null,
      products: demo.products.map((item) => ({
        brand: null,
        color: item.color,
        coverUrl: null,
        ct: null,
        imageUrls: item.image === undefined ? [] : [absolute(item.image)],
        styleNo: item.styleNo,
      })),
      status: 'draft',
      submittedAt: null,
      updatedAt: createdAt.toISOString(),
      ...demo.fields,
    })
    task.title = null
    if (demo.status === 'draft') continue

    submitMockTask(task, createdAt)
    const later = (hours: number) => new Date(createdAt.getTime() + hours * 3600_000).toISOString()
    if (demo.status === 'withdrawn') {
      Object.assign(task, { status: 'withdrawn', updatedAt: later(2), withdrawnAt: later(2) })
    }
    if (demo.producer !== undefined) {
      const producer = mockTaskUser(accountOf(demo.producer))
      Object.assign(task, {
        claimedAt: later(3),
        producer,
        status: 'producing',
        updatedAt: later(3),
      })
      // 每一版交付后过 4 小时下单人给结论，下一版在结论之后一天内交
      task.deliveries = (demo.versions ?? []).map((version, order) => {
        const deliveredAt = later(20 + order * 24)
        const resolvedAt = later(24 + order * 24)
        const number = order + 1
        return mockDelivery({
          deliveredAt,
          feedback: version.feedback ?? null,
          outcome: version.outcome ?? null,
          producer,
          resolvedAt: version.outcome === undefined ? null : resolvedAt,
          resolvedBy: version.outcome === undefined ? null : creator,
          url:
            version.link === true
              ? `https://drive.example.com/deliveries/${task.number}/v${number}`
              : null,
          version: number,
          video:
            version.video === undefined
              ? null
              : {
                  durationMs: version.video.seconds * 1000,
                  fileName: mockDeliveryFileName(
                    task.title ?? '',
                    number,
                    `成片${version.video.ext}`,
                  ),
                  sizeBytes: Math.round(version.video.mb * 1024 * 1024),
                  url: absolute(sampleVideoUrl),
                },
        })
      })
      const last = task.deliveries.at(-1)
      if (demo.status !== 'producing' && last !== undefined) {
        Object.assign(task, {
          status: demo.status,
          updatedAt: last.resolvedAt ?? last.deliveredAt,
        })
        if (demo.publication !== undefined) {
          if (last.outcome !== 'accepted' || last.resolvedAt === null) {
            throw new Error(`演示需求单 #${task.number} 的发布要挂在验收通过的版本上`)
          }
          seedDemoPublication({
            acceptedAt: last.resolvedAt,
            deliveryId: last.id,
            kind: demo.publication,
            taskId: task.id,
          })
        }
      }
    }
    attach(task, demo.conversations ?? [], conversations)
  }
}

function attach(
  task: MockTask,
  titles: readonly string[],
  conversations: readonly MockConversation[],
) {
  for (const title of titles) {
    const conversation = conversations.find((one) => one.title === title)
    if (conversation === undefined) {
      throw new Error(`演示需求单 #${task.number} 找不到要关联的对话「${title}」`)
    }
    if (conversation.ownerUserId !== task.producer?.id) {
      throw new Error(`对话「${title}」的主人不是需求单 #${task.number} 的制作人`)
    }
    conversation.taskId = task.id
    conversation.lastRunId ??= `demo-run-${conversation.id}`
    if (!conversation.activity.busy && conversation.activity.lastTurnReason === null) {
      conversation.activity.lastTurnReason = 'completed'
    }
  }
}

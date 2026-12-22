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
  setMockTransfer,
  submitMockTask,
  type MockTask,
} from './tasks'

type Person = 'me' | 'governor' | '小王' | '周宁' | '孙悦'

/** 一版交付：视频（扩展名、时长秒数、大小 MB），文件名按交付规则由标题与版本号生成；没有视频就只有交付链接。 */
type DemoVersion = {
  video?: { ext: '.mp4' | '.mov'; seconds: number; mb: number }
  /** 有没有交付链接；没有视频时一定有。 */
  link?: boolean
  /**
   * 这一版的结论：验收通过、提修改意见由下单人给，撤回由制作人给；不写就是还没有结论（只能是最新一版）。
   */
  outcome?: 'accepted' | 'changes_requested' | 'withdrawn'
  feedback?: string
}

type DemoReference = {
  url: string
  transfer?:
    | { status: 'ready'; seconds: number }
    | { status: 'pending'; seconds: number }
    | { status: 'failed'; error: string }
}

// 演示里正在转存的参考视频，单被单独读到之后过这么久转存好
const DEMO_TRANSFER_MS = 6000

// 演示需求描述很长的单：多段、带一个长链接
const LONG_DESCRIPTION = [
  '这条片子用于春季粉色系尖头高跟鞋的站外首发，投放在抖音信息流和品牌号主页置顶，目标人群是二十五到三十五岁、通勤与约会场景兼顾的城市女性。整体基调要轻盈、干净、有一点点俏皮，但不能做成甜腻的少女风。请先通读下面的分镜要求与素材规范，有任何拿不准的地方直接在需求单里留言，不要按自己的理解先拍再说，返工成本会很高。',
  '一、开场（0 到 3 秒）。第一个镜头必须在一秒内看到鞋，建议用俯拍桌面的方式，鞋放在浅灰色亚麻桌布上，旁边可以点缀一束干花和一支口红，但道具不要抢镜。镜头从鞋尖缓慢推近到鞋面的车线细节，速度要匀，不要用变速。画面右上角预留品牌字标的位置，字标由后期统一加，拍摄时那块区域保持干净。',
  '二、上脚展示（3 到 10 秒）。模特穿浅色直筒西装裤，裤脚刚好盖到脚踝，露出鞋面的弧线。拍三组动作：从地铁站台走过来的侧面跟拍、在写字楼玻璃门前停下转身、坐在咖啡馆的高脚凳上交叉双腿。每组至少拍三条，景别以中景和近景为主，脚部特写至少保留两条。注意鞋跟落地的声音要清楚，这条片子的音效设计会用到它。',
  '三、细节与卖点（10 到 18 秒）。需要依次给出三个卖点的画面：一是鞋垫的回弹，用手指按压后松开的特写；二是鞋跟的防滑纹路，鞋底朝上平放，侧光打出纹理；三是后跟的防磨内衬，手指沿内衬轻轻划过。每个卖点配一行短字幕，字幕文案见附件，字体用品牌字体，字号与上一次春季上新的片子保持一致，颜色不要用纯白，用米白。',
  '四、收尾（18 到 25 秒）。回到开场的桌面，鞋子旁边多了一个打开的鞋盒，镜头拉远露出整张桌子，最后定格在鞋盒侧面的品牌标志上，停留不少于一点五秒。结尾的口播只有一句，由后期配音，拍摄时不需要模特开口。整条片子的节奏是前快后慢，剪辑点尽量落在鞋跟落地的声音上。',
  '五、色彩与光线。整体偏暖，但粉色不能偏橘，以实物为准，拍摄前请先用色卡校准，并把校准照片随素材一起交付。室内场景用自然光为主，补光只用柔光箱，不要出现明显的硬阴影。户外场景尽量选在上午十点前或下午四点后，避开正午顶光。',
  '六、交付规范。成片交付竖版九比十六，分辨率不低于一零八零乘一九二零，帧率二十五，码率不低于十五兆。另外请把所有可用的原始素材按场景分文件夹打包，文件名带上场景编号与机位，方便后续做二次剪辑和投放素材的批量变体。字幕需要单独交付一份无字幕版本。',
  '七、参考与素材。上一季的品牌视觉规范、字体文件、字幕文案以及三条对标参考片都放在下面这个共享文件夹里，链接有效期到月底，请尽早下载：https://drive.example.com/share/brand-assets/2026-spring/pink-pointed-heels/reference-pack-v3?folder=storyboard-and-guidelines&access=team-video-production&expires=2026-12-31T23%3A59%3A59%2B08%3A00',
  '八、时间安排。请在认领后两个工作日内先交一版粗剪给我确认节奏，粗剪可以不调色、不加字幕；确认后再进入精剪。期望交付日是最后期限，如果拍摄档期有变化请第一时间在这里说明，不要等到最后一天。',
  '九、注意事项。模特的指甲、首饰和包都要提前和我确认，颜色不能和鞋面撞色；画面里不要出现其他品牌的标志，包括咖啡杯、手机壳和背景里的招牌，实在避不开的请在后期打码或裁掉。如果用 AI 生成补充镜头，请在交付时标明是哪几秒，方便法务审核，也方便我们在发布时勾选对应的声明。所有镜头里的鞋都必须是这一款的实物，不能用相近款式代替。',
  '以上要求如果和对标参考片有冲突，以这里写的为准。谢谢配合，有问题随时找我。',
].join('\n\n')

type DemoTask = {
  status: MockTask['status']
  creator: Person
  producer?: Person
  products: readonly { styleNo: string; color: string; image?: string }[]
  /** 相对今天的天数；不写就是没定期望交付日。 */
  due?: number
  description?: string
  /** 不写的取 `baseMockTask` 的默认业务线。 */
  fields?: Partial<
    Pick<
      MockTask,
      | 'businessLine'
      | 'country'
      | 'deliveryType'
      | 'durationSeconds'
      | 'platform'
      | 'productionMethod'
    >
  >
  /** 挂到这张单上的已有对话，主人须是制作人。 */
  conversations?: readonly string[]
  /**
   * 参考项：不写 `transfer` 的是普通链接；`ready` 已转存（存的是演示视频），`pending` 在单被单独读到之后几秒
   * 转存好，`failed` 写着失败原因、可以重试。
   */
  references?: readonly DemoReference[]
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
    products: [{ styleNo: 'SBLS2407M', color: '不限颜色', image: loafersImage }],
    due: 3,
    description: '复刻参考片的运镜和光线，以开箱、皮革细节与上脚展示突出乐福鞋的轻便和质感。',
    fields: { platform: 'TikTok', durationSeconds: 15 },
    conversations: ['乐福鞋 · 完全复刻'],
    // 参考项的四种情况都在这张单上：测试用户是制作人，可以重试
    references: [
      {
        url: 'https://www.tiktok.com/@loafer.daily/video/7400000000000000001',
        transfer: { status: 'ready', seconds: 15 },
      },
      {
        url: 'https://www.instagram.com/reel/C9demoReel01/',
        transfer: { status: 'pending', seconds: 12 },
      },
      {
        url: 'https://www.tiktok.com/@loafer.daily/video/7400000000000000002',
        transfer: { status: 'failed', error: '链接已失效或不是视频' },
      },
      { url: 'https://drive.example.com/share/loafer-moodboard' },
    ],
    // 待修改：两版都被提了修改意见
    versions: [
      {
        video: { ext: '.mp4', seconds: 15, mb: 34.8 },
        outcome: 'changes_requested',
        feedback: '开箱那段光线偏冷，和参考片差得有点远；皮革细节的特写再多给一秒。',
      },
      {
        video: { ext: '.mp4', seconds: 16, mb: 36.1 },
        outcome: 'changes_requested',
        feedback: '光线好多了。成片超了 1 秒，结尾上脚的镜头剪短一点；字幕换成品牌字体。',
      },
    ],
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
    fields: {
      businessLine: 'amz',
      country: 'DE',
      deliveryType: 'remix',
      platform: 'Amazon',
      durationSeconds: 30,
    },
    conversations: ['小王 · 秋季新品短片', '小王 · 通勤鞋开箱'],
  },
  {
    status: 'delivered',
    creator: 'me',
    producer: 'governor',
    products: [{ styleNo: 'NMUMHB2505', color: '不限颜色', image: backpackImage }],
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
    // 待重交：制作人撤回了刚交的一版
    versions: [{ link: true, outcome: 'withdrawn' }],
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
    description: LONG_DESCRIPTION,
    fields: { businessLine: 'jf', platform: '抖音', country: 'CN', durationSeconds: 25 },
  },
  {
    status: 'submitted',
    creator: '小王',
    products: [
      { styleNo: 'SDLS26012W', color: 'Black', image: apparelImage },
      { styleNo: 'SDFA24014W', color: 'Beige', image: apparelImage },
      { styleNo: 'NMUMHB2505', color: '不限颜色' },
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
    products: [{ styleNo: 'SBLS2407M', color: '不限颜色', image: loafersImage }],
    due: 4,
    description: '浅棕色乐福鞋的通勤穿搭短片。',
    fields: { platform: 'TikTok', country: 'CA', durationSeconds: 15 },
    versions: [{ video: { ext: '.mp4', seconds: 15, mb: 36.4 }, outcome: 'accepted' }],
  },
  // 已认领、还没开始制作，下单人可以撤回或删除
  {
    status: 'producing',
    creator: 'me',
    producer: '周宁',
    products: [{ styleNo: 'SDKB2307W', color: 'Black' }],
    due: 2,
    description: '靴款雪地实拍。',
    fields: { productionMethod: 'live', country: 'JP' },
  },
  {
    status: 'submitted',
    creator: '孙悦',
    products: [{ styleNo: 'SDPU26016W', color: 'White', image: loafersImage }],
    due: 6,
    description: '大促预热素材。',
    fields: { businessLine: 'jf', deliveryType: 'raw_footage', platform: 'DTC' },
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
      // 交上去发现跳色没修干净，制作人自己撤回
      { video: { ext: '.mov', seconds: 11, mb: 31.2 }, outcome: 'withdrawn' },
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
    fields: { businessLine: 'amz', platform: 'Amazon', country: 'FR' },
  },
  // 还没选业务线的草稿，提交前要补选
  {
    status: 'draft',
    creator: 'me',
    products: [{ styleNo: 'SDLS26012W', color: 'Beige' }],
    fields: { businessLine: null },
  },
  {
    status: 'draft',
    creator: 'me',
    products: [
      { styleNo: 'NMUMHB2505', color: '不限颜色', image: backpackImage },
      { styleNo: 'DWUMSB2520', color: '' },
    ],
    due: 9,
    description: '户外系列的组合短片，还在整理参考。',
    fields: { platform: 'TikTok' },
  },
  { status: 'draft', creator: 'governor', products: [{ styleNo: 'SBLS2407M', color: '不限颜色' }] },
  // 测试用户既不是下单人也不是制作人的待验收单；排在最后，不改前面各单的编号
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
  // 已验收、已排期发布，接在最后，不改前面各单的编号
  {
    status: 'accepted',
    creator: 'me',
    producer: '周宁',
    products: [{ styleNo: 'SDLS26012W', color: 'Black', image: loafersImage }],
    due: 2,
    description: '黑色乐福鞋的工作日穿搭短片，三个场景各 5 秒。',
    fields: { platform: 'TikTok', durationSeconds: 15 },
    versions: [{ video: { ext: '.mp4', seconds: 15, mb: 32.6 }, outcome: 'accepted' }],
    publication: 'scheduled',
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
      referenceUrls: (demo.references ?? []).map((reference) => reference.url),
      status: 'draft',
      submittedAt: null,
      updatedAt: createdAt.toISOString(),
      ...demo.fields,
    })
    task.title = null
    for (const { transfer, url } of demo.references ?? []) {
      if (transfer === undefined) continue
      setMockTransfer(task, url, {
        durationMs: transfer.status === 'failed' ? null : transfer.seconds * 1000,
        error: transfer.status === 'failed' ? transfer.error : null,
        sizeBytes: null,
        status: transfer.status,
        storedUrl: absolute(sampleVideoUrl),
        ...(transfer.status === 'pending' ? { settleAfterMs: DEMO_TRANSFER_MS } : {}),
      })
    }
    if (demo.status === 'draft') continue

    submitMockTask(task, createdAt)
    const later = (hours: number) => new Date(createdAt.getTime() + hours * 3600_000).toISOString()
    if (demo.producer !== undefined) {
      const producer = mockTaskUser(accountOf(demo.producer))
      const started = demo.conversations !== undefined || demo.versions !== undefined
      Object.assign(task, {
        claimedAt: later(3),
        producer,
        startedAt: started ? later(4) : null,
        status: 'producing',
        updatedAt: later(3),
      })
      // 每一版交付后过 4 小时有结论（撤回是制作人，其余是下单人），下一版在结论之后一天内交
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
          resolvedBy:
            version.outcome === undefined
              ? null
              : version.outcome === 'withdrawn'
                ? producer
                : creator,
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

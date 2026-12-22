import { http, HttpResponse } from 'msw'
import type { z } from 'zod'
import {
  zPublishIn,
  type zPublicationOut,
  type zWholeFilmOut,
} from '@/shared/api/generated/zod.gen'
import { PERMISSION } from '@/shared/auth/permissions'
import { formatBusinessDate } from '@/shared/lib/date-time'
import {
  TIKTOK_MAX_VIDEO_BYTES,
  TIKTOK_MAX_VIDEO_SIZE,
  targetsTikTok,
} from '@/shared/publications/tiktok'
import type { mockAuthUser } from './auth-user'
import { mockTasks } from './tasks'

export type MockPublication = z.output<typeof zPublicationOut>
type Values = MockPublication['daily'][number]['values']
type Performance = NonNullable<z.output<typeof zWholeFilmOut>['performance']>
type Snapshot = { day: string; capturedAt: string; values: Values }

/** 发布记录的桩，读接口的规则照后端；`daily` 由造数据时给的快照算好存着。 */
export const mockPublications: MockPublication[] = []

/**
 * 经发布接口记下的记录到点出结果的时刻（毫秒）：立即发布的过几秒，定时的到排期时间；到点后再读即为已发布。
 * 造数据加的记录不在这里，状态保持不变。
 */
const settleAt = new Map<string, number>()
const SETTLE_MS = 3000

/** 定时发布的记录先是发布中（视频在传、帖子在建），到这个时刻（毫秒）才变成已排期，与后端一致。 */
const bookedAt = new Map<string, number>()

export const resetMockPublications = () => {
  mockPublications.length = 0
  settleAt.clear()
  bookedAt.clear()
}

/** 可以发布到的 TikTok 账号（虚构）。 */
const MOCK_CHANNELS = [
  { avatarUrl: null, id: 'mock-channel-iris', name: 'iris_1017_' },
  { avatarUrl: null, id: 'mock-channel-urban', name: 'urban.pack.daily' },
]

const settle = (now: number) => {
  for (const item of mockPublications) {
    const booked = bookedAt.get(item.id)
    if (booked !== undefined && booked <= now) {
      bookedAt.delete(item.id)
      Object.assign(item, { status: 'scheduled' })
    }
    const due = settleAt.get(item.id)
    if (due === undefined || due > now) continue
    settleAt.delete(item.id)
    Object.assign(item, {
      externalUrl: `https://www.tiktok.com/@${item.account}/video/${String(due).padStart(19, '7')}`,
      publishedAt: new Date(due).toISOString(),
      status: 'published',
    })
  }
}

const ADDITIVE = ['views', 'reactions', 'comments', 'shares', 'reach', 'totalTimeWatched'] as const

/** 造数据用：按后端的规则把累计值快照排成 `daily`，最新一份作为 `metrics`。 */
const withSnapshots = (
  publication: Omit<MockPublication, 'daily' | 'metrics'>,
  snapshots: readonly Snapshot[],
): MockPublication => {
  const daily = snapshots.map((snapshot, index) => {
    const previous = snapshots[index - 1]
    const added: Values = {}
    for (const key of ADDITIVE) {
      const now = snapshot.values[key]
      const before = previous === undefined ? 0 : previous.values[key]
      if (now !== undefined && before !== undefined) {
        added[key] = Number((now - before).toFixed(4))
      }
    }
    return {
      added,
      capturedAt: snapshot.capturedAt,
      day: snapshot.day,
      since: previous?.day ?? null,
      values: snapshot.values,
    }
  })
  const last = snapshots.at(-1)
  return {
    ...publication,
    daily,
    metrics: last === undefined ? null : { capturedAt: last.capturedAt, values: last.values },
  }
}

/** 加一条发布记录；`snapshots` 按日期升序给累计值。 */
export const addMockPublication = (
  fields: Pick<MockPublication, 'deliveryId' | 'taskId' | 'status'> &
    Partial<Omit<MockPublication, 'daily' | 'metrics'>>,
  snapshots: readonly Snapshot[] = [],
): MockPublication => {
  const publication = withSnapshots(
    {
      account: 'iris_1017_',
      aiGenerated: true,
      caption:
        'Commute by day, city lights by night. Room for everything, rain or shine. #backpack',
      error: null,
      externalUrl: null,
      id: crypto.randomUUID(),
      platform: 'tiktok',
      publishedAt: null,
      scheduledAt: null,
      ...fields,
    },
    snapshots,
  )
  mockPublications.push(publication)
  return publication
}

/** 这一版交付是否已发布；需求单的细分状态用，读之前先让到点的记录出结果。 */
export const mockDeliveryPublished = (deliveryId: string) => {
  settle(Date.now())
  return mockPublications.some(
    (item) => item.status === 'published' && item.deliveryId === deliveryId,
  )
}

/** 各账号平时的播放（虚构）；没列出的账号视频太少，算不出倍数。 */
const USUAL_VIEWS: Partial<Record<string, number>> = { iris_1017_: 1000 }

/** 这一版交付在资料库里的播放数据；没有发布或还没有播放时为 null。 */
export const mockFilmPerformance = (deliveryId: string): Performance | null => {
  const publication = mockPublications.find(
    (item) => item.status === 'published' && item.deliveryId === deliveryId,
  )
  const views = publication?.metrics?.values.views
  if (publication === undefined || views === undefined) return null
  const usual = USUAL_VIEWS[publication.account]
  return { multiple: usual === undefined ? null : views / usual, views }
}

/** 这一版交付有没有正在发布、已排期或已发布的记录；撤回交付的守卫用。 */
export const mockHasLivePublication = (deliveryId: string) =>
  mockPublications.some((item) => item.status !== 'failed' && item.deliveryId === deliveryId)

const fail = (detail: string, status = 422) => HttpResponse.json({ detail }, { status })

const MIN_SCHEDULE_LEAD_MS = 15 * 60_000

/**
 * 发布记录的读接口，以及经 Buffer 发布的三个接口（账号、发布、取消排期），规则照后端：发布与取消要
 * `publications:publish`。
 */
export const publicationHandlers = (activeUser: () => typeof mockAuthUser) => {
  const forbidden = () =>
    activeUser().permissions.includes(PERMISSION.publicationsPublish)
      ? null
      : fail('没有发布权限', 403)

  return [
    http.get('*/api/publications', ({ request }) => {
      const params = new URL(request.url).searchParams
      const taskId = params.get('taskId')
      const deliveryIds = params.getAll('deliveryId')
      if ((taskId === null) === (deliveryIds.length === 0)) {
        return fail('taskId 与 deliveryId 须给且只给一项')
      }
      if (deliveryIds.length > 100) return fail('deliveryId 一次最多 100 个')
      settle(Date.now())
      const items = mockPublications.filter((item) =>
        taskId === null ? deliveryIds.includes(item.deliveryId) : item.taskId === taskId,
      )
      return HttpResponse.json({ items })
    }),

    http.get(
      '*/api/publishing/channels',
      () => forbidden() ?? HttpResponse.json({ items: MOCK_CHANNELS }),
    ),

    http.post('*/api/publications', async ({ request }) => {
      const denied = forbidden()
      if (denied !== null) return denied
      const parsed = zPublishIn.safeParse(await request.json())
      if (!parsed.success) return fail('发布内容不合格')
      const { aiGenerated, caption, channelId, deliveryId, scheduledAt = null } = parsed.data
      if (caption.length > 2200) return fail('文案最长 2200 个字')
      if (scheduledAt !== null && Date.parse(scheduledAt) < Date.now() + MIN_SCHEDULE_LEAD_MS) {
        return fail('定时发布时间须晚于当前至少 15 分钟')
      }
      const task = mockTasks.find((item) => item.deliveries.some(({ id }) => id === deliveryId))
      const delivery = task?.deliveries.find(({ id }) => id === deliveryId)
      if (task === undefined || delivery === undefined) return fail('交付版本不存在', 404)
      if (!targetsTikTok(task.platform)) {
        return fail('只有投放平台为 TikTok 的需求单可以发布到 TikTok', 409)
      }
      if (delivery.video === null) return fail('该版本没有视频，不能发布', 409)
      if (delivery.outcome !== 'accepted') return fail('只有验收通过的版本可以发布', 409)
      if (delivery.video.sizeBytes > TIKTOK_MAX_VIDEO_BYTES) {
        return fail(`视频超过 ${TIKTOK_MAX_VIDEO_SIZE}，不能发布到 TikTok`, 409)
      }
      const existing = mockPublications.find((item) => item.deliveryId === deliveryId)
      if (existing !== undefined && existing.status !== 'failed') {
        return fail('该版本正在发布、已排期或已发布，不能再次发布', 409)
      }
      const channel = MOCK_CHANNELS.find((item) => item.id === channelId)
      if (channel === undefined) return fail('所选 TikTok 账号不可用，请重新选择')

      // 失败过的这一版复用那条记录，换上这次的内容
      const publication: MockPublication = {
        account: channel.name,
        aiGenerated,
        caption,
        daily: [],
        deliveryId,
        error: null,
        externalUrl: null,
        id: existing?.id ?? crypto.randomUUID(),
        metrics: null,
        platform: 'tiktok',
        publishedAt: null,
        scheduledAt,
        status: 'publishing',
        taskId: task.id,
      }
      if (existing === undefined) mockPublications.push(publication)
      else Object.assign(existing, publication)
      if (scheduledAt !== null) bookedAt.set(publication.id, Date.now() + SETTLE_MS)
      settleAt.set(
        publication.id,
        scheduledAt === null ? Date.now() + SETTLE_MS : Date.parse(scheduledAt),
      )
      return HttpResponse.json({ publication }, { status: 201 })
    }),

    http.post('*/api/publications/:publicationId/cancel', ({ params }) => {
      const denied = forbidden()
      if (denied !== null) return denied
      const index = mockPublications.findIndex((item) => item.id === params['publicationId'])
      const publication = mockPublications[index]
      if (publication === undefined) return fail('发布记录不存在', 404)
      if (publication.status !== 'scheduled') return fail('只有已排期的发布可以取消', 409)
      mockPublications.splice(index, 1)
      settleAt.delete(publication.id)
      bookedAt.delete(publication.id)
      return new HttpResponse(null, { status: 204 })
    }),
  ]
}

const DAY_MS = 86_400_000
const HOUR_MS = 3600_000

/** 演示发布的几种情况，见 `seedDemoPublication`。 */
export type DemoPublication = 'data' | 'partial' | 'pending' | 'failed' | 'scheduled'

/** 每天新增的播放，按天轮着取。 */
const VIEW_GAINS = [1820, 2490, 1810, 1360, 1570, 1910, 1520, 1240, 980, 1130, 860, 720, 640, 590]

/**
 * 发布后一小时取第一份，之后每天一份，取到现在为止；按每天的新增播放累加。`partial` 只有播放、点赞、评论，
 * 播放是 `data` 的 40 倍；`data` 的第 5 份没有取到，留空，分享第 1 份还取不到。
 */
const demoSnapshots = (published: number, kind: 'data' | 'partial'): Snapshot[] => {
  const snapshots: Snapshot[] = []
  let views = 0
  for (let index = 0; published + HOUR_MS + index * DAY_MS <= Date.now(); index += 1) {
    const capturedAt = published + HOUR_MS + index * DAY_MS
    views += (VIEW_GAINS[index % VIEW_GAINS.length] ?? 0) * (kind === 'partial' ? 40 : 1)
    if (kind === 'data' && index === 4) continue
    const counts = {
      comments: Math.round(views * 0.0069),
      reactions: Math.round(views * 0.083),
      views,
    }
    snapshots.push({
      capturedAt: new Date(capturedAt).toISOString(),
      day: formatBusinessDate(new Date(capturedAt)),
      values:
        kind === 'partial'
          ? counts
          : {
              ...counts,
              averageTimeWatched: 8.8,
              engagementRate: 10.1,
              reach: Math.round(views * 0.79),
              totalTimeWatched: Number(((views * 8.8) / 60).toFixed(1)),
              ...(index === 0 ? {} : { shares: Math.round(views * 0.0115) }),
            },
    })
  }
  return snapshots
}

/**
 * 演示用：给一版验收通过的交付记一条发布，验收后一小时发出。只有验收通过的版本能发布，一版最多一条发布记录。
 * `data` 每天有数据；`partial` 是新账号上播放很高的一条，平台只给了部分指标；`pending` 平台还没给数据；
 * `failed` 发布失败，可以重新发布；`scheduled` 已排期，两天后的整点发出（造数据的记录不会到点自己变成已发布），可以取消排期。
 */
export const seedDemoPublication = ({
  acceptedAt,
  deliveryId,
  kind,
  taskId,
}: {
  /** 这一版验收通过的时刻。 */
  acceptedAt: string
  deliveryId: string
  kind: DemoPublication
  taskId: string
}) => {
  if (kind === 'failed') {
    addMockPublication({
      account: 'urban.pack.daily',
      aiGenerated: false,
      caption: 'Office to evening, one pair does it all. #workwear',
      deliveryId,
      error: 'TikTok 账号授权已过期，请在 Buffer 重新连接后再发布',
      status: 'failed',
      taskId,
    })
    return
  }
  if (kind === 'scheduled') {
    addMockPublication({
      caption: 'Soft leather, all-day comfort. Your new weekday loafers. #loafers',
      deliveryId,
      scheduledAt: new Date(Math.ceil((Date.now() + 2 * DAY_MS) / HOUR_MS) * HOUR_MS).toISOString(),
      status: 'scheduled',
      taskId,
    })
    return
  }
  const published = Date.parse(acceptedAt) + HOUR_MS
  const account = kind === 'partial' ? 'urban.pack.daily' : 'iris_1017_'
  addMockPublication(
    {
      account,
      deliveryId,
      externalUrl: `https://www.tiktok.com/@${account}/video/${String(published).padStart(19, '7')}`,
      publishedAt: new Date(published).toISOString(),
      status: 'published',
      taskId,
    },
    kind === 'pending' ? [] : demoSnapshots(published, kind),
  )
}

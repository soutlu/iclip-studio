import { http, HttpResponse } from 'msw'
import type { z } from 'zod'
import { zPublishIn, type zPublicationOut } from '@/shared/api/generated/zod.gen'
import { PERMISSION } from '@/shared/auth/permissions'
import {
  TIKTOK_MAX_VIDEO_BYTES,
  TIKTOK_MAX_VIDEO_SIZE,
  targetsTikTok,
} from '@/shared/publications/tiktok'
import type { mockAuthUser } from './auth-user'
import { mockTasks } from './tasks'

export type MockPublication = z.output<typeof zPublicationOut>
type Values = MockPublication['daily'][number]['values']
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

/** 这一版交付有没有正在发布或已发布的记录；撤回交付的守卫用。 */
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

// 照后端按北京时间（UTC+8）归日
const dayOffset = (base: Date, days: number) =>
  new Date(base.getTime() + days * 86_400_000 + 8 * 3600_000).toISOString().slice(0, 10)

/**
 * 演示用：一版验收通过的交付已发布，有 7 天数据。只有验收通过的版本能发布，一版最多一条发布记录。
 */
export const seedDemoPublication = ({
  deliveryId,
  taskId,
}: {
  deliveryId: string
  taskId: string
}) => {
  // 一周前发布，之后每天取一次，最后一份在三小时前
  const published = new Date(Date.now() - 7 * 86_400_000 - 3 * 3600_000)
  const views = [1820, 4310, 6120, 7480, 9050, 10_960, 12_480]
  addMockPublication(
    {
      deliveryId,
      externalUrl: 'https://www.tiktok.com/@iris_1017_/video/7449000000000000001',
      publishedAt: published.toISOString(),
      status: 'published',
      taskId,
    },
    views
      .map((total, index) => {
        const capturedAt = new Date(published.getTime() + (index + 1) * 86_400_000)
        // 第 5 天没有取到数据，留空；分享在第 1 天还取不到
        return {
          capturedAt: capturedAt.toISOString(),
          day: dayOffset(published, index + 1),
          values: {
            averageTimeWatched: 8.8,
            comments: Math.round(total * 0.0069),
            engagementRate: 10.1,
            reach: Math.round(total * 0.79),
            reactions: Math.round(total * 0.083),
            totalTimeWatched: Number(((total * 8.8) / 60).toFixed(1)),
            views: total,
            ...(index === 0 ? {} : { shares: Math.round(total * 0.0115) }),
          },
        }
      })
      .filter((_, index) => index !== 4),
  )
}

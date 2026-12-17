import { http, HttpResponse } from 'msw'
import type { z } from 'zod'
import type { zPublicationOut } from '@/shared/api/generated/zod.gen'

export type MockPublication = z.output<typeof zPublicationOut>
type Values = MockPublication['daily'][number]['values']
type Snapshot = { day: string; capturedAt: string; values: Values }

/** 发布记录的桩，读接口的规则照后端；`daily` 由造数据时给的快照算好存着。 */
export const mockPublications: MockPublication[] = []

export const resetMockPublications = () => {
  mockPublications.length = 0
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
  fields: Pick<MockPublication, 'deliveryVideoId' | 'taskId' | 'status'> &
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
      ...fields,
    },
    snapshots,
  )
  mockPublications.push(publication)
  return publication
}

/** 这些交付视频里有没有正在发布或已发布的；撤回交付的守卫用。 */
export const mockHasLivePublication = (videoIds: readonly string[]) =>
  mockPublications.some(
    (item) => item.status !== 'failed' && videoIds.includes(item.deliveryVideoId),
  )

const fail = (detail: string) => HttpResponse.json({ detail }, { status: 422 })

export const publicationHandlers = [
  http.get('*/api/publications', ({ request }) => {
    const params = new URL(request.url).searchParams
    const taskId = params.get('taskId')
    const videoIds = params.getAll('deliveryVideoId')
    if ((taskId === null) === (videoIds.length === 0)) {
      return fail('taskId 与 deliveryVideoId 须给且只给一项')
    }
    if (videoIds.length > 100) return fail('deliveryVideoId 一次最多 100 个')
    const items = mockPublications.filter((item) =>
      taskId === null ? videoIds.includes(item.deliveryVideoId) : item.taskId === taskId,
    )
    return HttpResponse.json({ items })
  }),
]

// 照后端按北京时间（UTC+8）归日
const dayOffset = (base: Date, days: number) =>
  new Date(base.getTime() + days * 86_400_000 + 8 * 3600_000).toISOString().slice(0, 10)

/**
 * 演示用：已交付演示单上的视频依次是「已发布、有 7 天数据」「已发布、暂无数据」「正在发布」「发布失败」，其余未发布。
 * `videos` 按这个顺序给（交付视频与所属单 id）。
 */
export const seedDemoPublications = (videos: readonly { taskId: string; videoId: string }[]) => {
  const [data, pending, publishing, failed] = videos
  if (data !== undefined) {
    // 一周前发布，之后每天取一次，最后一份在三小时前
    const published = new Date(Date.now() - 7 * 86_400_000 - 3 * 3600_000)
    const views = [1820, 4310, 6120, 7480, 9050, 10_960, 12_480]
    addMockPublication(
      {
        deliveryVideoId: data.videoId,
        externalUrl: 'https://www.tiktok.com/@iris_1017_/video/7449000000000000001',
        publishedAt: published.toISOString(),
        status: 'published',
        taskId: data.taskId,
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
  if (pending !== undefined) {
    addMockPublication({
      deliveryVideoId: pending.videoId,
      externalUrl: 'https://www.tiktok.com/@iris_1017_/video/7449000000000000002',
      publishedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
      status: 'published',
      taskId: pending.taskId,
    })
  }
  if (publishing !== undefined) {
    addMockPublication({
      deliveryVideoId: publishing.videoId,
      status: 'publishing',
      taskId: publishing.taskId,
    })
  }
  if (failed !== undefined) {
    addMockPublication({
      deliveryVideoId: failed.videoId,
      error: '账号连接已断开',
      status: 'failed',
      taskId: failed.taskId,
    })
  }
}

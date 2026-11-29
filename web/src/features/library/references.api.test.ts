import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { ApiError } from '@/shared/api/client'
import { server } from '@/testing/mocks/server'
import {
  createReference,
  nearestTestAspectRatio,
  referenceRefetchInterval,
  type ReferenceDetail,
  type TestVideo,
} from './references.api'

const ID = '5ef00000-0000-4000-8000-000000000043'

const detailOf = (overrides: Partial<ReferenceDetail> = {}): ReferenceDetail => ({
  breakdownStatus: 'completed',
  canEdit: true,
  createdAt: '2026-09-23T11:00:00Z',
  document: '# 拆解',
  errorCode: null,
  id: ID,
  tagError: null,
  tagIds: [],
  tagStatus: 'completed',
  testVideo: null,
  updatedAt: '2026-09-23T11:00:00Z',
  userName: 'tester',
  version: 1,
  videoUrl: 'https://assets.example.com/a.mp4',
  ...overrides,
})

describe('createReference', () => {
  const reference = detailOf({ breakdownStatus: 'pending', document: null, tagStatus: null })

  it.each([
    [201, true],
    [200, false],
  ])('按上传 id 建行；%i 表示 created=%s', async (status, created) => {
    let body: unknown
    server.use(
      http.post('*/api/references/videos', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(reference, { status })
      }),
    )

    await expect(createReference('f40a7a4b-90ec-438b-8bf0-9bde53a290fc')).resolves.toEqual({
      created,
      reference,
    })
    expect(body).toEqual({ uploadId: 'f40a7a4b-90ec-438b-8bf0-9bde53a290fc' })
  })
})

describe('nearestTestAspectRatio', () => {
  it.each([
    [720 / 1280, '9:16'],
    [1080 / 1920, '9:16'],
    [0.6, '9:16'],
    [0.7, '3:4'],
    [1, '1:1'],
    [1.4, '4:3'],
    [1920 / 1080, '16:9'],
    [2.39, '16:9'],
  ] as const)('宽高比 %f 取 %s', (ratio, expected) => {
    expect(nearestTestAspectRatio(ratio)).toBe(expected)
  })
})

describe('referenceRefetchInterval', () => {
  const runningTestVideo: TestVideo = {
    createdAt: '2026-09-23T12:00:00Z',
    errorMessage: null,
    jobId: '5ef00000-0000-4000-8000-000000009001',
    stale: false,
    status: 'running',
    url: null,
  }

  it.each([
    ['拆解中', detailOf({ breakdownStatus: 'running' }), null, 5000],
    ['打标排队中', detailOf({ tagStatus: 'pending' }), null, 5000],
    ['打标进行中', detailOf({ tagStatus: 'running' }), null, 5000],
    ['试生成进行中', detailOf({ testVideo: runningTestVideo }), null, 5000],
    [
      '打标和试生成都已完成',
      detailOf({ testVideo: { ...runningTestVideo, status: 'completed' } }),
      null,
      false,
    ],
    ['打标失败', detailOf({ tagStatus: 'failed' }), null, false],
    ['尚未读取', undefined, null, false],
    ['404 停止轮询', detailOf({ breakdownStatus: 'running' }), new ApiError(404, '不存在'), false],
  ] as const)('%s → %s', (_label, data, error, expected) => {
    expect(referenceRefetchInterval(data, error)).toBe(expected)
  })
})

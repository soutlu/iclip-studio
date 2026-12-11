import { http, HttpResponse } from 'msw'
import type {
  VideoModelGroupIn,
  VideoModelGroupOut,
  VideoModelsOut,
} from '@/shared/api/generated/types.gen'
import { VIDEO_CLIP_MODELS, VIDEO_MODELS } from '../video-models'
import { mockModelGroups } from './model-providers'

const DEFAULT_GROUP = 'default'
const ENHANCE_MODELS = ['mock-enhance']

type Allocation = Omit<VideoModelGroupOut, 'group'>

// 默认组分到全部模型，出片与 e2e 照旧能生成；ecom 留空，演示「所在组还没有分配视频模型」
const initialAllocations = (): Map<string, Allocation> =>
  new Map([
    [
      DEFAULT_GROUP,
      {
        defaultModel: VIDEO_MODELS.default,
        enhanceModel: 'mock-enhance',
        models: VIDEO_MODELS.items,
      },
    ],
    [
      'mkt',
      {
        defaultModel: 'vendor-a-seedance-2-5',
        enhanceModel: 'mock-enhance',
        models: ['vendor-a-seedance-2-5-flash', 'vendor-a-seedance-2-5'],
      },
    ],
    ['ecom', { defaultModel: null, enhanceModel: null, models: [] }],
  ])

let allocations = initialAllocations()

export const resetMockVideoModelGroups = () => {
  allocations = initialAllocations()
}

const groupOut = (group: string): VideoModelGroupOut => ({
  group,
  ...(allocations.get(group) ?? { defaultModel: null, enhanceModel: null, models: [] }),
})

const refusalOf = ({ defaultModel, enhanceModel, models }: VideoModelGroupIn) => {
  const unknown = models.find((model) => !VIDEO_MODELS.items.includes(model))
  if (unknown !== undefined) return `视频模型 ${unknown} 未接入`
  if (new Set(models).size !== models.length) return '视频模型不能重复'
  if (models.length > 0 && defaultModel === null) return '选了视频模型时须指定默认模型'
  if (defaultModel !== null && !models.includes(defaultModel)) return '默认模型须是所选视频模型之一'
  if (enhanceModel !== null && !ENHANCE_MODELS.includes(enhanceModel))
    return `视频超分模型 ${enhanceModel} 未接入，可选模型：${ENHANCE_MODELS.join('、')}`
  return undefined
}

/**
 * 「设置 → 视频模型」两个接口，以及按当前登录用户所在组回答的 `/generations/video-models`。
 * `groupOf` 返回当前用户的配置组（`null` 为默认组）。须排在 `/generations/:jobId` 之类的通配路由之前。
 */
export const videoModelGroupHandlers = (groupOf: () => string | null) => [
  http.get('*/api/generations/video-model-groups', () =>
    HttpResponse.json({
      enhanceModels: ENHANCE_MODELS,
      groups: [DEFAULT_GROUP, ...mockModelGroups].map(groupOut),
      models: VIDEO_MODELS.items,
    }),
  ),

  http.put<{ group: string }>(
    '*/api/generations/video-model-groups/:group',
    async ({ params, request }) => {
      if (!allocations.has(params.group))
        return HttpResponse.json({ detail: `没有配置组 ${params.group}` }, { status: 404 })
      const body = (await request.json()) as VideoModelGroupIn
      const refusal = refusalOf(body)
      if (refusal !== undefined) return HttpResponse.json({ detail: refusal }, { status: 422 })
      const order = (model: string) => VIDEO_MODELS.items.indexOf(model)
      allocations.set(params.group, {
        ...body,
        models: [...body.models].sort((a, b) => order(a) - order(b)),
      })
      return HttpResponse.json(groupOut(params.group))
    },
  ),

  http.get('*/api/generations/video-models', () => {
    const { defaultModel, models } = groupOut(groupOf() ?? DEFAULT_GROUP)
    const items = defaultModel === null ? [] : models
    const answer: VideoModelsOut = {
      clipModels: VIDEO_CLIP_MODELS.filter((clip) => items.includes(clip.id)),
      default: defaultModel,
      draftModels: VIDEO_MODELS.draftModels.filter((model) => items.includes(model)),
      items,
    }
    return HttpResponse.json(answer)
  }),
]

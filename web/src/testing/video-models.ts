import type { VideoClipModelOut, VideoModelsOut } from '@/shared/api/generated/types.gen'

export const VIDEO_CLIP_MODELS: VideoClipModelOut[] = [
  {
    id: 'vendor-a-seedance-2-5-flash',
    maxReferenceImages: 10,
    image: { minSeconds: 4, maxSeconds: 30, defaultSeconds: 5 },
    edit: { minSeconds: 4, maxSeconds: 30 },
  },
  {
    id: 'vendor-a-seedance-2-5',
    maxReferenceImages: 30,
    image: { minSeconds: 4, maxSeconds: 30, defaultSeconds: 5 },
    edit: { minSeconds: 4, maxSeconds: 30 },
  },
  {
    id: 'happywan',
    maxReferenceImages: 30,
    image: { minSeconds: 2, maxSeconds: 45, defaultSeconds: 5 },
    edit: { minSeconds: 2, maxSeconds: 45 },
  },
  {
    id: 'wan3.0-video-prime',
    maxReferenceImages: 10,
    image: { minSeconds: 2, maxSeconds: 30, defaultSeconds: 5 },
    edit: { minSeconds: 1, maxSeconds: 15 },
  },
]

export const VIDEO_MODELS: VideoModelsOut = {
  default: 'vendor-a-seedance-2-5',
  items: VIDEO_CLIP_MODELS.map((model) => model.id),
  clipModels: VIDEO_CLIP_MODELS,
  draftModels: ['vendor-a-seedance-2-5'],
}

import { useMemo, useState } from 'react'
import type { VideoClipModelOut } from '@/shared/api/generated/types.gen'
import { UNASSIGNED_MODELS_TEXT, useVideoModels } from '@/shared/api/video-models'
import type { ClipGenerationMode } from './clip-generation'
import { pickGenerationModel } from './video-editor.api'

type GenerationSettings = {
  modelsQuery: ReturnType<typeof useVideoModels>
  mode: ClipGenerationMode
  setMode: (mode: ClipGenerationMode) => void
  models: readonly VideoClipModelOut[]
  chosen: { model: VideoClipModelOut; imageSeconds: number } | undefined
  /** 没有模型可用时不能生成的原因：所在组还没有分配视频模型，或当前方式没有可用模型。 */
  modelBlock: string | undefined
  setModel: (modelId: string) => void
  setImageSeconds: (seconds: number) => void
}

export const useGenerationSettings = (): GenerationSettings => {
  const modelsQuery = useVideoModels()
  const available = modelsQuery.data
  const [mode, setMode] = useState<ClipGenerationMode>('edit')
  const [wantedModel, setWantedModel] = useState<string>()
  const [wantedSeconds, setWantedSeconds] = useState<number>()
  const models = useMemo(
    () => (available?.clipModels ?? []).filter((item) => mode === 'image' || item.edit !== null),
    [available, mode],
  )
  const modelId = pickGenerationModel(
    models.map((item) => item.id),
    wantedModel,
    available?.default ?? undefined,
  )
  const model = models.find((item) => item.id === modelId)
  return {
    modelsQuery,
    mode,
    setMode,
    models,
    chosen:
      model === undefined
        ? undefined
        : { model, imageSeconds: wantedSeconds ?? model.image.defaultSeconds },
    modelBlock:
      available?.default === null
        ? UNASSIGNED_MODELS_TEXT
        : model === undefined
          ? '暂无可用的视频模型'
          : undefined,
    setModel: setWantedModel,
    setImageSeconds: setWantedSeconds,
  }
}

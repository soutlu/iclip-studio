import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import type { App } from '@modelcontextprotocol/ext-apps/react'
import { useRef, useState, type ReactNode } from 'react'
import { type LightboxGallery, type LightboxMedia, MediaLightbox } from '@/shared/ui/media-lightbox'
import { type CardRuntime, CardRuntimeContext } from './card-runtime-context'
import { modelContextText, withResult } from './model-context'

type CardRuntimeProviderProps = {
  app: App
  host: McpUiHostContext
  children: ReactNode
}

/**
 * 卡片的宿主能力：放大层只在宿主切到全屏后打开，关闭时切回内嵌，宿主自己退出全屏时同步关闭；
 * 操作结果按编号汇总，每次整份发给模型（宿主只保留最后一次），同步失败只记一条警告；
 * 没提交的修改意见按编号与版本存在内存里，卡片关掉即丢。
 */
export function CardRuntimeProvider({ app, children, host }: CardRuntimeProviderProps) {
  const [media, setMedia] = useState<LightboxMedia | LightboxGallery | null>(null)
  const fullscreen = host.displayMode === 'fullscreen'
  const [wasFullscreen, setWasFullscreen] = useState(fullscreen)
  if (wasFullscreen !== fullscreen) {
    setWasFullscreen(fullscreen)
    if (!fullscreen) setMedia(null)
  }
  const resultsRef = useRef<ReadonlyMap<number, string>>(new Map())
  // 放在运行时这一层：查询卡的行收起时详情整个卸载，意见仍要留着
  const feedbackRef = useRef(new Map<string, string>())
  const capabilities = app.getHostCapabilities()

  const runtime: CardRuntime = {
    app,
    canExpand: host.availableDisplayModes?.includes('fullscreen') === true,
    canOpenLinks: capabilities?.openLinks !== undefined,
    expand: (next) => {
      app.requestDisplayMode({ mode: 'fullscreen' }).then(
        ({ mode }) => {
          if (mode === 'fullscreen') setMedia(next)
        },
        (error: unknown) => console.warn('宿主没有切到全屏', error),
      )
    },
    openLink: (url) => {
      app.openLink({ url }).then(
        ({ isError }) => {
          if (isError === true) console.warn('宿主没有打开链接', url)
        },
        (error: unknown) => console.warn('宿主没有打开链接', error),
      )
    },
    recordResult: (number, line) => {
      resultsRef.current = withResult(resultsRef.current, number, line)
      if (capabilities?.updateModelContext === undefined) return
      const text = modelContextText(resultsRef.current)
      app
        .updateModelContext({ content: [{ text, type: 'text' }] })
        .catch((error: unknown) => console.warn('卡片操作结果没有同步给模型', error))
    },
    feedbackOf: (number, version) => feedbackRef.current.get(`${number}:${version}`) ?? '',
    keepFeedback: (number, version, text) => {
      const key = `${number}:${version}`
      if (text === '') feedbackRef.current.delete(key)
      else feedbackRef.current.set(key, text)
    },
  }

  return (
    <CardRuntimeContext value={runtime}>
      {children}
      <MediaLightbox
        media={media}
        onClose={() => {
          setMedia(null)
          app
            .requestDisplayMode({ mode: 'inline' })
            .catch((error: unknown) => console.warn('宿主没有切回内嵌', error))
        }}
      />
    </CardRuntimeContext>
  )
}

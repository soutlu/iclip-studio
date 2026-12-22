import { useState } from 'react'
import { Icon } from '@/shared/icons'

type LoadOlderProps = {
  hasMore: boolean
  loading: boolean
  onLoad: () => Promise<void>
}

export function LoadOlder({ hasMore, loading, onLoad }: LoadOlderProps) {
  const [failed, setFailed] = useState(false)
  if (!hasMore) return null

  const load = () => {
    setFailed(false)
    onLoad().catch(() => setFailed(true))
  }

  return (
    <div className="flex justify-center">
      <button
        className="flex ui-state cursor-pointer items-center gap-1 rounded-full border-[0.5px] border-chat-hairline px-3 py-1.5 text-body-sm text-chat-secondary-text ui-focus disabled:cursor-default"
        disabled={loading}
        onClick={load}
        type="button"
      >
        {loading ? (
          <Icon className="animate-spin" decorative name="loading" size="sm" />
        ) : (
          <Icon decorative name="collapse" size="sm" />
        )}
        {loading ? '正在加载更早的消息' : failed ? '加载失败，请点击重试' : '加载更早的消息'}
      </button>
    </div>
  )
}

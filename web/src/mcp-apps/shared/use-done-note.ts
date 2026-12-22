import { useEffect, useEffectEvent, useState } from 'react'

const DONE_MS = 4200

/** 处理完之后在底部留几秒的一句话。 */
export function useDoneNote() {
  const [note, setNote] = useState<{ text: string } | null>(null)
  const dismiss = useEffectEvent(() => setNote(null))
  useEffect(() => {
    if (note === null) return
    const timer = setTimeout(() => dismiss(), DONE_MS)
    return () => clearTimeout(timer)
  }, [note])
  return { show: (text: string) => setNote({ text }), text: note?.text ?? null }
}

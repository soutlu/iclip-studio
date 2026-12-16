import { useState } from 'react'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import {
  decideConsent,
  isRequestGone,
  useConsentRequest,
  type ConsentDecision,
} from '../consent.api'
import { ConsentTitle } from './consent-title'

type Progress =
  | { kind: 'idle' }
  | { kind: 'deciding'; decision: ConsentDecision }
  | { kind: 'decided'; decision: ConsentDecision }
  | { kind: 'failed' }
  | { kind: 'gone' }

const DECIDED: Record<ConsentDecision, string> = {
  approve: '已授权，可以关闭此页面并回到客户端',
  deny: '已拒绝授权，可以关闭此页面并回到客户端',
}

type ConsentRequestProps = {
  requestId: string
  userName: string
}

export function ConsentRequest({ requestId, userName }: ConsentRequestProps) {
  const request = useConsentRequest(requestId)
  const [progress, setProgress] = useState<Progress>({ kind: 'idle' })

  const decide = async (decision: ConsentDecision) => {
    setProgress({ kind: 'deciding', decision })
    try {
      const { redirectUrl } = await decideConsent(requestId, decision)
      setProgress({ kind: 'decided', decision })
      window.location.assign(redirectUrl)
    } catch (error) {
      setProgress(isRequestGone(error) ? { kind: 'gone' } : { kind: 'failed' })
    }
  }

  if (progress.kind === 'decided') return <ConsentTitle>{DECIDED[progress.decision]}</ConsentTitle>
  if (request.isPending) return null
  if (progress.kind === 'gone' || isRequestGone(request.error))
    return <ConsentTitle>授权请求已失效，请回到客户端重新连接</ConsentTitle>
  if (request.isError) return <ConsentTitle>暂时无法读取授权请求，请刷新页面重试</ConsentTitle>

  const deciding = progress.kind === 'deciding' ? progress.decision : null
  return (
    <>
      <div className="flex flex-col items-center gap-1.5">
        <ConsentTitle>
          「{request.data.clientName ?? '未命名客户端'}」请求访问 iClip 账号
        </ConsentTitle>
        <p className="text-body text-on-surface-variant">同意后，它可以查看当前账号创建的需求单</p>
      </div>
      <div className="flex flex-col items-center gap-1 text-body-sm text-on-surface-variant">
        <p>当前账号：{userName}</p>
        <p>授权后返回：{request.data.redirectHost}</p>
      </div>
      {progress.kind === 'failed' ? <InlineAlert message="操作失败，请重试" /> : null}
      <div className="flex items-center gap-2">
        <Button
          disabled={deciding !== null}
          loading={deciding === 'approve'}
          onClick={() => void decide('approve')}
          size="md"
          variant="inverted"
        >
          同意
        </Button>
        <Button
          disabled={deciding !== null}
          loading={deciding === 'deny'}
          onClick={() => void decide('deny')}
          size="md"
          variant="outlined"
        >
          拒绝
        </Button>
      </div>
    </>
  )
}

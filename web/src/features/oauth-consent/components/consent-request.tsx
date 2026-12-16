import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import {
  type ConsentDecision,
  type ConsentRequestData,
  decideConsent,
  isRequestGone,
} from '../consent.api'
import { forgetSignInHere, signedInHere } from '../signed-in-here'
import { clientLabel } from './client-label'
import { ConsentTitle } from './consent-title'

type Progress =
  | { kind: 'idle' }
  | { kind: 'finishing' }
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
  request: ConsentRequestData
  userName: string
}

export function ConsentRequest({ requestId, request, userName }: ConsentRequestProps) {
  // 刚在本页为这条请求登录、且结果只发回本机客户端时，登录框已说明登录即允许，不再多问一次。
  // 进页面时已登录的访问者没看过那句说明，必须自己点「允许」。
  const [finishesOnArrival] = useState(() => request.returnsToThisDevice && signedInHere(requestId))
  const [progress, setProgress] = useState<Progress>(
    finishesOnArrival ? { kind: 'finishing' } : { kind: 'idle' },
  )
  const finishedRef = useRef(false)

  const submit = useCallback(
    async (decision: ConsentDecision) => {
      try {
        const { redirectUrl } = await decideConsent(requestId, decision)
        setProgress({ kind: 'decided', decision })
        window.location.assign(redirectUrl)
      } catch (error) {
        setProgress(isRequestGone(error) ? { kind: 'gone' } : { kind: 'failed' })
      }
    },
    [requestId],
  )

  useEffect(() => {
    if (!finishesOnArrival || finishedRef.current) return
    finishedRef.current = true
    forgetSignInHere()
    void submit('approve')
  }, [finishesOnArrival, submit])

  const decide = (decision: ConsentDecision) => {
    setProgress({ kind: 'deciding', decision })
    void submit(decision)
  }

  if (progress.kind === 'decided') return <ConsentTitle>{DECIDED[progress.decision]}</ConsentTitle>
  if (progress.kind === 'gone')
    return <ConsentTitle>授权请求已失效，请回到客户端重新连接</ConsentTitle>
  if (progress.kind === 'finishing')
    return <p className="text-body text-on-surface-variant">正在完成授权…</p>

  const deciding = progress.kind === 'deciding' ? progress.decision : null
  return (
    <>
      <div className="flex flex-col items-center gap-1.5">
        <ConsentTitle>允许{clientLabel(request)}访问 iClip 需求单？</ConsentTitle>
        <p className="text-body text-on-surface-variant">
          允许后，它可以查看 {userName} 创建的需求单
        </p>
      </div>
      <p className="text-body-sm text-on-surface-variant">
        {request.returnsToThisDevice
          ? '授权结果只发回这台电脑上的应用'
          : `授权结果将发往 ${request.redirectHost}`}
      </p>
      {progress.kind === 'failed' ? <InlineAlert message="操作失败，请重试" /> : null}
      <div className="flex items-center gap-2">
        <Button
          disabled={deciding !== null}
          loading={deciding === 'approve'}
          onClick={() => decide('approve')}
          size="md"
          variant="inverted"
        >
          允许
        </Button>
        <Button
          disabled={deciding !== null}
          loading={deciding === 'deny'}
          onClick={() => decide('deny')}
          size="md"
          variant="outlined"
        >
          拒绝
        </Button>
      </div>
    </>
  )
}

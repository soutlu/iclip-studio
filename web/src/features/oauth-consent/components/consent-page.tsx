import { type ComponentType, useEffect, useRef } from 'react'
import { userDisplayName, useUser } from '@/shared/auth'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { isRequestGone, useConsentRequest } from '../consent.api'
import { useConsentDecision } from '../use-consent-decision'
import { connectionTarget } from './connection-target'
import { type BrandMarkComponent, ConsentScreen } from './consent-screen'
import { RemoteConfirm } from './remote-confirm'

export type LoginPanelComponent = ComponentType<{ ssoErrorCode?: string | undefined }>

type OAuthConsentPageProps = {
  requestId: string
  /** 飞书登录失败回到本页时带回的错误码。 */
  ssoErrorCode?: string | undefined
  LoginPanel: LoginPanelComponent
  BrandMark: BrandMarkComponent
}

export function OAuthConsentPage(props: OAuthConsentPageProps) {
  const framed = window.self !== window.top

  return (
    <main
      aria-live="polite"
      className="flex min-h-dvh flex-col items-center justify-center bg-background px-6 py-10 text-on-background"
    >
      {framed ? (
        <ConsentScreen
          BrandMark={props.BrandMark}
          description="请在浏览器中直接打开"
          remote={false}
          status="warning"
          title="授权页不能嵌在其他页面里"
        />
      ) : (
        <Consent key={props.requestId} {...props} />
      )}
    </main>
  )
}

function Consent({ requestId, ssoErrorCode, LoginPanel, BrandMark }: OAuthConsentPageProps) {
  const user = useUser()
  const request = useConsentRequest(requestId)
  const { retryRedirect, state, submit } = useConsentDecision(requestId)

  // 结果只发回本机客户端时登录即授权，不再多问一次。
  // 发往别的主机时必须本人确认：客户端可以自行注册，否则一条链接就能把已登录账号的授权送到别人的站点。
  const localRequest = user.data && request.data?.returnsToThisDevice ? request.data : null
  const autoApprovedRef = useRef(false)
  useEffect(() => {
    if (localRequest === null || autoApprovedRef.current) return
    autoApprovedRef.current = true
    void submit(localRequest, 'approve')
  }, [localRequest, submit])

  // 有了结果就只看结果：之后登录用户或请求查询再变化（例如窗口回到前台时重新读取失败），都不能把结果屏换掉。
  if (
    state.kind === 'redirecting' ||
    state.kind === 'redirect_stalled' ||
    state.kind === 'denied'
  ) {
    const decided = state.request
    const target = connectionTarget(decided)
    const remote = !decided.returnsToThisDevice
    if (state.kind === 'redirecting')
      return (
        <ConsentScreen
          BrandMark={BrandMark}
          remote={remote}
          status="pending"
          title={`正在返回 ${target}…`}
        />
      )
    if (state.kind === 'redirect_stalled')
      return (
        <ConsentScreen
          BrandMark={BrandMark}
          description={`请回到 ${target} 确认连接状态`}
          remote={remote}
          status="pending"
          title="授权已完成"
        >
          <Button
            className="w-full"
            leadingIcon="refresh"
            onClick={() => retryRedirect(state.redirectUrl, decided)}
            variant="outlined"
          >
            重试跳转
          </Button>
        </ConsentScreen>
      )
    return (
      <ConsentScreen
        BrandMark={BrandMark}
        description="可以直接关闭此页面"
        remote={remote}
        status="failed"
        title="已取消连接"
      />
    )
  }

  if (state.kind === 'gone' || isRequestGone(request.error))
    return (
      <ConsentScreen
        BrandMark={BrandMark}
        description="连接链接已过期或已使用，请回到客户端重新发起"
        remote={false}
        status="pending"
        title="本次连接链接已失效"
      />
    )
  if (request.isError || user.isError)
    return (
      <ConsentScreen
        BrandMark={BrandMark}
        description="请刷新页面重试"
        remote={false}
        status="warning"
        title="暂时无法读取授权请求"
      />
    )
  if (request.isPending || user.isPending) return null

  const remote = !request.data.returnsToThisDevice
  const target = connectionTarget(request.data)

  if (!user.data)
    return (
      <ConsentScreen
        BrandMark={BrandMark}
        description="使用飞书或账号密码继续"
        remote={remote}
        status="pending"
        title={`连接到 ${target}`}
      >
        <LoginPanel ssoErrorCode={ssoErrorCode} />
      </ConsentScreen>
    )

  if (remote)
    return (
      <ConsentScreen
        BrandMark={BrandMark}
        description="允许该客户端查看和管理本账号的视频需求单，包括查询商品信息、创建和修改草稿、正式提交、撤回和删除需求单、验收交付内容、提交修改意见，以及为认领的需求单交付视频。实际可执行的操作取决于账号权限。"
        remote
        status="warning"
        title="允许外部站点连接 iClip？"
      >
        <RemoteConfirm
          account={{
            avatarUrl: user.data.avatarUrl,
            email: user.data.email,
            name: userDisplayName(user.data),
          }}
          deciding={state.kind === 'submitting' ? state.decision : null}
          failed={state.kind === 'failed'}
          onDecide={(decision) => void submit(request.data, decision)}
          redirectHost={request.data.redirectHost}
        />
      </ConsentScreen>
    )

  if (state.kind === 'failed')
    return (
      <ConsentScreen
        BrandMark={BrandMark}
        remote={false}
        status="warning"
        title={`连接到 ${target}`}
      >
        <InlineAlert className="justify-center" message="连接失败，请重试" />
        <Button
          className="w-full"
          onClick={() => void submit(request.data, 'approve')}
          variant="inverted"
        >
          重试
        </Button>
      </ConsentScreen>
    )
  return (
    <ConsentScreen
      BrandMark={BrandMark}
      description="正在完成授权…"
      remote={false}
      status="pending"
      title={`连接到 ${target}`}
    />
  )
}

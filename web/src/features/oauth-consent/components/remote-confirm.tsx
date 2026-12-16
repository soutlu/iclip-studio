import { useLogout } from '@/shared/auth'
import { Icon } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { UserAvatar } from '@/shared/ui/user-avatar'
import type { ConsentDecision } from '../consent.api'

type RemoteConfirmProps = {
  account: { name: string; email: string; avatarUrl: string }
  redirectHost: string
  /** 正在提交的决定；提交期间两个按钮都不可用。 */
  deciding: ConsentDecision | null
  failed: boolean
  onDecide: (decision: ConsentDecision) => void
}

/** 外部站点确认屏的操作区：当前账号、发往的主机，以及「取消」「确认并允许」。 */
export function RemoteConfirm({
  account,
  redirectHost,
  deciding,
  failed,
  onDecide,
}: RemoteConfirmProps) {
  // 退出后登录用户变为空，页面回到同一个授权请求的登录屏。
  const logout = useLogout()
  const busy = deciding !== null || logout.isPending

  return (
    <>
      <div className="flex items-center gap-3 rounded-md border border-hairline bg-surface-container-low py-2 pr-2 pl-3">
        <UserAvatar avatarUrl={account.avatarUrl} name={account.name} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-body font-medium text-on-surface">{account.name}</p>
          {account.email ? (
            <p className="truncate text-body-sm text-on-surface-variant">{account.email}</p>
          ) : null}
        </div>
        <Button
          disabled={busy}
          loading={logout.isPending}
          onClick={() => logout.mutate()}
          size="md"
          variant="ghost"
        >
          切换账号
        </Button>
      </div>
      {logout.isError ? <InlineAlert message="切换账号失败，请重试" /> : null}
      <p className="flex gap-2 rounded-md bg-warning-container px-3 py-2.5 text-body-sm text-on-warning-container">
        <span className="flex h-4 shrink-0 items-center">
          <Icon decorative name="warning" size="sm" />
        </span>
        <span className="min-w-0 wrap-anywhere">{`授权结果将发往 ${redirectHost}，请确认地址可信`}</span>
      </p>
      {failed ? <InlineAlert message="操作失败，请重试" /> : null}
      <div className="grid grid-cols-[5fr_7fr] gap-3">
        <Button
          disabled={busy}
          loading={deciding === 'deny'}
          onClick={() => onDecide('deny')}
          variant="outlined"
        >
          取消
        </Button>
        <Button
          disabled={busy}
          loading={deciding === 'approve'}
          onClick={() => onDecide('approve')}
          variant="inverted"
        >
          确认并允许
        </Button>
      </div>
    </>
  )
}

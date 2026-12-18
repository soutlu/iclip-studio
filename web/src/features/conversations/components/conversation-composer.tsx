import { useEffect, useRef, useState } from 'react'
import { hasPermission, PERMISSION, useUser } from '@/shared/auth'
import type { PromptContentPart } from '@/shared/transcript/vendor'
import type { ComposerHandle, ComposerPart, ComposerSubmission } from '@/shared/ui/composer'
import { ComposerConnectorsButton, type McpConnectionsScope } from '@/shared/mcp-connections'
import { StyleImagePicker } from '@/shared/style-images'
import { Composer, composerParts } from '@/shared/ui/composer'
import { ContextUsageIndicator } from './context-usage-indicator'

type ComposerEditing = {
  content: readonly PromptContentPart[]
}

type ConversationComposerProps = {
  onSend: (parts: ComposerSubmission['parts']) => Promise<void>
  busy?: boolean
  awaitingApproval?: boolean
  contextTokens: number | undefined
  maxContextTokens: number | undefined
  onStop?: (() => void) | undefined
  editing?: ComposerEditing | undefined
  onCancelEdit?: (() => void) | undefined
  placeholder?: string | undefined
  onSendError: (error: unknown) => void
  /** 给了就在「+」旁放连接器按钮，列这段对话运行会连的、使用自有账户的服务。 */
  connections?: McpConnectionsScope | undefined
  /** 每给一组新的内容，就用它整体替换输入框里的内容，不发送。 */
  prefill?: readonly ComposerPart[] | undefined
}

const submissionOf = (parts: readonly ComposerPart[]): ComposerSubmission => ({
  media: parts.flatMap((part) => (part.kind === 'media' ? [part.media] : [])),
  parts,
  text: parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join(''),
})

export function ConversationComposer({
  awaitingApproval = false,
  busy = false,
  contextTokens,
  editing,
  maxContextTokens,
  onCancelEdit,
  onSend,
  connections,
  onSendError,
  onStop,
  placeholder = '继续输入…',
  prefill,
}: ConversationComposerProps) {
  const composerRef = useRef<ComposerHandle>(null)
  const [sending, setSending] = useState(false)
  const [currentParts, setCurrentParts] = useState<readonly ComposerPart[]>([])
  const { data: user } = useUser()
  const canUpload = hasPermission(user, PERMISSION.uploadsWrite)

  useEffect(() => {
    const handle = composerRef.current
    if (handle === null) return
    if (editing === undefined) {
      handle.clear()
      return
    }
    handle.restore(submissionOf(composerParts(editing.content)))
    handle.focus()
  }, [editing])

  // 排在上面之后：挂载时上面会先清空输入框
  useEffect(() => {
    if (prefill === undefined) return
    composerRef.current?.clear()
    composerRef.current?.append(prefill)
  }, [prefill])

  const send = async (submission: ComposerSubmission) => {
    composerRef.current?.clear()
    setSending(true)
    try {
      await onSend(submission.parts)
    } catch (error) {
      composerRef.current?.restore(submission)
      onSendError(error)
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      {editing === undefined ? null : (
        <div className="mb-2 flex items-center justify-between rounded-sm border-[0.5px] border-chat-hairline bg-top-layer px-3 py-1.5 text-body-sm text-chat-secondary-text">
          <span>正在修改上一条消息</span>
          <button
            className="cursor-pointer ui-focus ui-motion-s hover:text-chat-message-text"
            onClick={onCancelEdit}
            type="button"
          >
            取消
          </button>
        </div>
      )}
      <Composer
        addControl={
          canUpload
            ? (openFilePicker) => (
                <StyleImagePicker
                  composer={composerRef}
                  onUpload={openFilePicker}
                  parts={currentParts}
                />
              )
            : undefined
        }
        attachmentsEnabled={canUpload}
        busy={busy}
        dense
        leading={
          connections === undefined ? undefined : <ComposerConnectorsButton scope={connections} />
        }
        onChange={setCurrentParts}
        onStop={onStop}
        onSubmit={(submission) => void send(submission)}
        placeholder={awaitingApproval ? '等待上方确认，也可先输入后续指令' : placeholder}
        ref={composerRef}
        sending={sending}
        trailing={
          contextTokens !== undefined && maxContextTokens !== undefined && maxContextTokens > 0 ? (
            <ContextUsageIndicator max={maxContextTokens} used={contextTokens} />
          ) : undefined
        }
      />
    </>
  )
}

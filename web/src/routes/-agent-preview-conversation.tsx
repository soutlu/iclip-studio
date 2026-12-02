import { useCallback, useState } from 'react'
import type { PreviewConversationProps } from '@/features/agent-config'
import { ConversationTimeline, RunTrace } from '@/features/conversations'
import { WorkspaceFilesView } from '@/features/workspace'
import { useWorkspaceFileWatch } from '@/shared/workbench'

export function AgentPreviewConversation({
  agentId,
  beforeSend,
  draft,
  onViewChange,
  openPreview,
  placeholder,
  previewId,
  shown,
  view,
}: PreviewConversationProps) {
  const [file, setFile] = useState<string>()
  const openFile = useCallback(
    (path: string) => {
      setFile(path)
      onViewChange('files')
    },
    [onViewChange],
  )
  useWorkspaceFileWatch(shown ? previewId : null)

  return (
    <ConversationTimeline
      beforeSend={beforeSend}
      connections={previewId === null ? { agentId, draft } : { conversationId: previewId }}
      conversationId={previewId}
      inlineSendError
      openConversation={openPreview}
      openFile={openFile}
      overlay={
        view === 'trace' ? (
          <RunTrace conversationId={previewId} />
        ) : view === 'files' && shown ? (
          <WorkspaceFilesView
            className="h-full px-5 pt-4 pb-8"
            conversationId={previewId}
            onRead={setFile}
            reading={file}
          />
        ) : undefined
      }
      placeholder={placeholder}
    />
  )
}

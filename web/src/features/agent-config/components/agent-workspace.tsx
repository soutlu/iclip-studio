import { useQueryClient } from '@tanstack/react-query'
import { useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react'
import { errorMessageOf, UserFacingError } from '@/shared/api/client'
import { handBackFocus } from '@/shared/lib/hand-back-focus'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { ListError, ListPending } from '@/shared/ui/list-state'
import { toast } from '@/shared/ui/toast'
import { sameDraft, sectionOfProblem, type DraftValue } from '../agent-draft'
import {
  agentQueryKeys,
  isStaleDraft,
  publishProblemsOf,
  useAgent,
  useAgentPlugins,
  useAgentVersion,
  useAgentVersions,
  useModelOptions,
  usePublishAgent,
  useRestoreVersion,
  useSaveDraft,
  useSkills,
  type Agent,
  type AgentConfig,
  type AgentDetail,
  type AgentProblem,
} from '../agents.api'
import { publishStatusOf } from '../publish-status'
import { AgentEditorPane, type SectionProblems } from './agent-editor-pane'
import { AgentHeader } from './agent-header'
import { AgentMetaForm } from './agent-meta-form'
import { AgentPropertiesEditor } from './agent-properties'
import { FooterNote } from './footer-note'
import { McpListPanel } from './mcp-list-panel'
import { McpServerPanel } from './mcp-server-panel'
import { ModelPanel } from './model-panel'
import type { Panel } from './panel'
import { PluginPanel } from './plugin-panel'
import { PromptPanel } from './prompt-panel'
import { ProviderPanel } from './provider-panel'
import { SkillPanel } from './skill-panel'
import { SubagentPanel } from './subagent-panel'

const STALE_NOTICE = '草稿已被他人修改，已加载最新草稿；此前未保存的修改已丢弃，请重新修改后保存'

const draftOf = (detail: AgentDetail): DraftValue => ({
  config: detail.draft.config,
  skillIds: detail.draft.skillIds,
})

type AgentWorkspaceProps = {
  agentId: string
  agents: readonly Agent[]
  agentEntryRef: RefObject<HTMLButtonElement | null>
  onCreateAgent: () => void
  onSelectAgent: (id: string) => void
  edit: DraftValue | undefined
  onEditChange: (edit: DraftValue | undefined) => void
  panel: Panel | null
  onPanelChange: (panel: Panel | null) => void
  viewingVersionId: string | null
  onViewVersion: (versionId: string | null) => void
  draftSaverRef: Ref<DraftSaver>
}

/** 将页面上未保存的修改写入草稿；无修改时直接成功，保存失败时返回拒绝的 Promise。 */
export type DraftSaver = { saveUnsaved: () => Promise<void> }

export function AgentWorkspace(props: AgentWorkspaceProps) {
  const detail = useAgent(props.agentId)

  if (detail.isPending || detail.isError)
    return (
      <div className="col-span-full">
        {detail.isPending ? (
          <ListPending label="正在读取 Agent…" />
        ) : (
          <ListError message={detail.error.message} onRetry={() => void detail.refetch()} />
        )}
      </div>
    )

  return <LoadedWorkspace {...props} agent={detail.data} />
}

function LoadedWorkspace({
  agent,
  agentId,
  agents,
  agentEntryRef,
  draftSaverRef,
  edit,
  onCreateAgent,
  onEditChange,
  onPanelChange,
  onSelectAgent,
  onViewVersion,
  panel,
  viewingVersionId,
}: AgentWorkspaceProps & { agent: AgentDetail }) {
  const queryClient = useQueryClient()
  const versions = useAgentVersions(agentId)
  const viewed = useAgentVersion(agentId, viewingVersionId)
  const plugins = useAgentPlugins()
  const modelOptions = useModelOptions()
  const skills = useSkills()
  const saveDraft = useSaveDraft()
  const publish = usePublishAgent()
  const restore = useRestoreVersion()
  const [problems, setProblems] = useState<AgentProblem[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [metaOpen, setMetaOpen] = useState(false)
  const metaToggleRef = useRef<HTMLButtonElement>(null)

  const server = draftOf(agent)
  const draft = edit ?? server
  const dirty = !sameDraft(draft, server)
  const unpublished = dirty || agent.hasUnpublishedChanges
  const busy = saveDraft.isPending || publish.isPending || restore.isPending
  const viewingVersion = viewingVersionId !== null
  const shown: DraftValue | undefined = viewingVersion ? viewed.data : draft

  const changeConfig = (config: AgentConfig) => {
    onEditChange({ ...draft, config })
    setProblems([])
    setNotice(null)
  }

  const fail = (error: unknown, fallback: string) => {
    if (isStaleDraft(error)) {
      onEditChange(undefined)
      void queryClient.invalidateQueries({ queryKey: agentQueryKeys.detail(agentId) })
      setNotice(STALE_NOTICE)
      return
    }
    setNotice(errorMessageOf(error, fallback))
  }

  const save = async (): Promise<AgentDetail | null> => {
    setNotice(null)
    try {
      const saved = await saveDraft.mutateAsync({
        draft: { ...draft, lockVersion: agent.draft.lockVersion },
        id: agentId,
      })
      onEditChange(undefined)
      return saved
    } catch (error) {
      fail(error, '草稿保存失败，请重试保存')
      return null
    }
  }

  const onSave = async () => {
    if ((await save()) !== null) toast.success('草稿已保存')
  }

  useImperativeHandle(draftSaverRef, () => ({
    saveUnsaved: async () => {
      if (!dirty) return
      if (busy) throw new UserFacingError('草稿正在保存，无法发送测试消息；请稍后重试发送')
      if ((await save()) === null)
        throw new UserFacingError('草稿保存失败，无法发送测试消息；请重试发送')
    },
  }))

  const onPublish = async () => {
    setNotice(null)
    let lockVersion = agent.draft.lockVersion
    if (dirty) {
      const saved = await save()
      if (saved === null) return
      lockVersion = saved.draft.lockVersion
    }
    try {
      const created = await publish.mutateAsync({ id: agentId, lockVersion })
      setProblems([])
      toast.success(`已发布 v${created.version}`)
    } catch (error) {
      const found = publishProblemsOf(error)
      if (found === null) fail(error, '发布失败，请重试发布')
      else setProblems(found)
    }
  }

  const onRestore = async () => {
    const version = versions.data?.find((item) => item.id === viewingVersionId)
    if (viewingVersionId === null) return
    setNotice(null)
    try {
      await restore.mutateAsync({
        id: agentId,
        lockVersion: agent.draft.lockVersion,
        versionId: viewingVersionId,
      })
      onEditChange(undefined)
      setProblems([])
      onViewVersion(null)
      toast.success(version === undefined ? '已恢复至草稿' : `已将 v${version.version} 恢复至草稿`)
    } catch (error) {
      fail(error, '恢复失败，请重试恢复')
    }
  }

  const grouped: SectionProblems = {}
  for (const problem of problems) {
    const section = sectionOfProblem(problem, draft.config)
    grouped[section] = [...(grouped[section] ?? []), problem.message]
  }

  const closePanel = () => onPanelChange(null)
  const closeMeta = () => {
    setMetaOpen(false)
    requestAnimationFrame(() => handBackFocus(metaToggleRef.current, { preventScroll: true }))
  }
  const current = { id: agent.id, isSubagent: agent.isSubagent }

  return (
    <>
      <section
        aria-label="Agent 配置编辑器"
        className={cn('flex min-h-0 min-w-0 flex-col', panel !== null && 'max-md:hidden')}
      >
        <header className="flex h-15 shrink-0 items-center gap-2 border-b border-hairline pr-4 pl-5">
          <AgentHeader
            agentEntryRef={agentEntryRef}
            agents={agents}
            current={{
              activeVersionId: agent.activeVersion?.id ?? null,
              category: agent.category,
              id: agent.id,
              name: agent.name,
            }}
            metaOpen={metaOpen}
            metaToggleRef={metaToggleRef}
            onCreateAgent={onCreateAgent}
            onSelectAgent={onSelectAgent}
            onToggleMeta={() => setMetaOpen((open) => !open)}
            onViewVersion={(versionId) => {
              onViewVersion(versionId)
              if (versionId !== null) setMetaOpen(false)
              setNotice(null)
            }}
            unpublished={unpublished}
            versions={versions.data}
            viewingVersionId={viewingVersionId}
          />
        </header>
        {shown === undefined ? (
          viewed.isError ? (
            <ListError message={viewed.error.message} onRetry={() => void viewed.refetch()} />
          ) : (
            <ListPending label="正在读取版本…" />
          )
        ) : (
          <AgentEditorPane
            agents={agents}
            current={current}
            nativeTools={modelOptions.data?.nativeTools ?? []}
            onOpenPanel={onPanelChange}
            panel={panel}
            plugins={plugins.data ?? []}
            problems={viewingVersion ? {} : grouped}
            readOnly={viewingVersion}
            skills={skills.data ?? []}
            top={
              <>
                {metaOpen ? <AgentMetaForm agent={agent} onClose={closeMeta} /> : null}
                <div className="border-b border-hairline pb-6">
                  <AgentPropertiesEditor agent={agent} agents={agents} disabled={viewingVersion} />
                </div>
              </>
            }
            value={shown}
          />
        )}
        <footer className="flex h-16 shrink-0 items-center justify-end gap-2 border-t border-hairline px-6">
          <FooterNote
            notice={notice}
            status={
              viewingVersion
                ? null
                : publishStatusOf(
                    dirty,
                    agent.hasUnpublishedChanges,
                    agent.activeVersion?.version ?? null,
                  ).label
            }
          />
          {viewingVersion ? (
            <>
              <Button disabled={busy} onClick={() => onViewVersion(null)} size="md" variant="ghost">
                返回草稿
              </Button>
              <Button
                disabled={shown === undefined}
                leadingIcon="restore"
                loading={restore.isPending}
                onClick={() => void onRestore()}
                size="md"
              >
                恢复到草稿
              </Button>
            </>
          ) : (
            <>
              <Button
                disabled={!dirty || busy}
                loading={saveDraft.isPending && !publish.isPending}
                onClick={() => void onSave()}
                size="md"
                variant="ghost"
              >
                保存草稿
              </Button>
              <Button
                disabled={!unpublished || busy}
                loading={publish.isPending}
                onClick={() => void onPublish()}
                size="md"
              >
                发布
              </Button>
            </>
          )}
        </footer>
      </section>

      <section
        aria-label="配置调整"
        className="flex min-h-0 min-w-0 flex-col"
        hidden={panel === null}
      >
        {panel === null ? null : panel.type === 'prompt' ? (
          <PromptPanel
            onChange={(instructions) => changeConfig({ ...draft.config, instructions })}
            onClose={closePanel}
            value={draft.config.instructions ?? ''}
          />
        ) : panel.type === 'model' ? (
          <ModelPanel
            config={draft.config}
            onChange={changeConfig}
            nativeTools={modelOptions.data?.nativeTools ?? []}
            onClose={closePanel}
            providers={modelOptions.data?.providers ?? []}
          />
        ) : panel.type === 'plugins' ? (
          <PluginPanel
            config={draft.config}
            onChange={changeConfig}
            onClose={closePanel}
            plugins={plugins.data ?? []}
          />
        ) : panel.type === 'subagents' ? (
          <SubagentPanel
            agents={agents}
            config={draft.config}
            current={current}
            focus={panel.focus}
            key={panel.focus ?? ''}
            onChange={changeConfig}
            onClose={closePanel}
          />
        ) : panel.type === 'skills' ? (
          <SkillPanel
            onClose={closePanel}
            onNavigate={(view) => onPanelChange({ type: 'skills', view })}
            onSkillIdsChange={(skillIds) => {
              onEditChange({ ...draft, skillIds })
              setProblems([])
              setNotice(null)
            }}
            skillIds={draft.skillIds}
            skills={skills.data ?? []}
            view={panel.view}
          />
        ) : panel.type === 'mcp-library' || panel.type === 'mcp-select' ? (
          <McpListPanel
            config={draft.config}
            key={panel.type}
            mode={panel.type}
            onChange={changeConfig}
            onClose={closePanel}
            onOpenPanel={onPanelChange}
          />
        ) : panel.type === 'mcp-server' ? (
          <McpServerPanel
            back={panel.back}
            checkError={panel.checkError}
            config={draft.config}
            key={panel.server ?? ''}
            onChange={changeConfig}
            onOpenPanel={onPanelChange}
            serverId={panel.server}
          />
        ) : (
          <ProviderPanel onClose={closePanel} />
        )}
      </section>
    </>
  )
}

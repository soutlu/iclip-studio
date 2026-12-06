// 移植自 MoonshotAI/kimi-code 的 packages/transcript（基准 commit c9f01f0，已核对至 a2afdbc），许可证见同目录 LICENSE。
// 本地定制（同步上游时须保留，切勿整目录覆盖，并同步核对运行时 src/agent_runtime/transcript/wire.py 与上级目录 golden.test.ts）：
// 1. 工具卡新增 metadata 字段：model/frame.ts、contract/schema.ts 与 ops/apply.ts（frameEquals）三处须同步维护。
// 2. 用户消息改用 content 数组保存原始消息块（替代上游 prompt 与 attachmentIds），保留 model/turn.ts 的 triggerPromptId。
// 3. 未引入上游 history/ 目录（历史记录由运行时生成），也未引入 origin 与 clientMetadata 字段。
export * from './model/ids';
export * from './model/turn';
export * from './model/frame';
export * from './model/interaction';
export * from './model/attachment';
export * from './model/todo';
export * from './model/item';
export * from './model/task';
export * from './model/meta';
export * from './model/prompt';
export * from './ops/operation';
export { EMPTY_AGENT_STATE, applyOperation, appendAtOffset } from './ops/apply';
export type { AgentState, ApplyResult } from './ops/apply';
export * from './store/agentTranscript';
export * from './store/transcriptStore';
export * from './granularity/grade';
export * from './granularity/filterOps';
export * from './view/registry';
export * from './pagination/paginate';
export * from './contract/schema';
export * from './contract/events';
export * from './contract/mediaRef';

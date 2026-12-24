from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from iclip.domains.conversations.api import (
    create_conversations_router,
    create_final_cut_preview_router,
    create_final_cut_project_router,
    create_previews_router,
)
from iclip.domains.conversations.final_cut_project import FinalCutProject, PreviewTokens
from iclip.domains.conversations.final_cut_translation import FinalCutTranslator
from iclip.domains.conversations.repository import (
    AgentPreviewStore,
    ConversationRepository,
)
from iclip.domains.conversations.service import (
    ActivitiesOf,
    AnnounceConversationDeleted,
    AnnounceConversationRow,
    AnnounceTitle,
    BusyConversationIds,
    CollectionExists,
    ConversationFilm,
    ConversationService,
    GenerateTitle,
    LatestMasterUrls,
    ListAgents,
    ListCollections,
    ListDerivedFiles,
    ProgramTook,
    ReadDerivedFile,
    RuntimeSessions,
    SameStyleFiles,
    SameStyleSource,
    StartTask,
    VideoProgressOf,
    WholeFilmExports,
    WorkspaceDocumentValidator,
    WriteDerivedFile,
)
from iclip.domains.identity.public import ActAs, ModelGroupOf


@dataclass(frozen=True)
class ConversationsModule:
    routers: tuple[Any, ...]

    service: ConversationService


def build_conversations_module(
    repo: ConversationRepository,
    *,
    previews: AgentPreviewStore,
    act_as: ActAs,
    list_agents: ListAgents,
    runtime: RuntimeSessions,
    list_collections: ListCollections,
    start_task: StartTask,
    collection_exists: CollectionExists,
    list_derived_files: ListDerivedFiles,
    read_derived_file: ReadDerivedFile,
    write_derived_file: WriteDerivedFile,
    document_validators: Mapping[str, WorkspaceDocumentValidator],
    film: ConversationFilm,
    exports: WholeFilmExports | None,
    generate_title: GenerateTitle,
    model_group_of: ModelGroupOf,
    announce_title: AnnounceTitle,
    activities_of: ActivitiesOf,
    busy_conversation_ids: BusyConversationIds,
    latest_master_urls: LatestMasterUrls,
    video_progress_of: VideoProgressOf,
    program_took: ProgramTook,
    same_style_files: SameStyleFiles,
    same_style_source: SameStyleSource,
    announce_row: AnnounceConversationRow,
    announce_deleted: AnnounceConversationDeleted,
    preview_origin: str | None,
    preview_tokens: PreviewTokens,
    final_cut_translator: FinalCutTranslator,
) -> ConversationsModule:
    service = ConversationService(
        repo,
        previews=previews,
        runtime=runtime,
        list_collections=list_collections,
        start_task=start_task,
        collection_exists=collection_exists,
        list_derived_files=list_derived_files,
        read_derived_file=read_derived_file,
        write_derived_file=write_derived_file,
        document_validators=document_validators,
        film=film,
        exports=exports,
        generate_title=generate_title,
        model_group_of=model_group_of,
        announce_title=announce_title,
        activities_of=activities_of,
        busy_conversation_ids=busy_conversation_ids,
        latest_master_urls=latest_master_urls,
        video_progress_of=video_progress_of,
        same_style_files=same_style_files,
        same_style_source=same_style_source,
        announce_row=announce_row,
        announce_deleted=announce_deleted,
    )
    project = FinalCutProject(
        service,
        read_file=read_derived_file,
        write_file=write_derived_file,
        preview_origin=preview_origin,
        tokens=preview_tokens,
        translator=final_cut_translator,
        model_group_of=model_group_of,
    )
    return ConversationsModule(
        routers=(
            create_conversations_router(
                service, agents=list_agents, act_as=act_as, program_took=program_took
            ),
            create_previews_router(service),
            create_final_cut_project_router(project),
            create_final_cut_preview_router(project),
        ),
        service=service,
    )


__all__ = ["ConversationsModule", "build_conversations_module"]

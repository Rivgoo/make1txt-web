import {
  AI_SESSION_INDEXES,
  DB_STORES,
  DatabaseService,
  dbService,
  idbRequestToPromise,
} from '@/core/services/DatabaseService';
import type {
  AiFilterSession,
  AiFilterSessionSummary,
} from '../../domain/models/session.types';
import type { IAiSessionRepoPort } from '../../domain/ports/IAiSessionRepoPort';

const DEFAULT_MAX_SESSIONS = 30;
const MAX_PROMPT_EXCERPT_CHARS = 2_048;

export interface IndexedDbAiSessionRepoOptions {
  db?: DatabaseService;
  maxSessions?: number;
}

export function toAiSessionSummary(session: AiFilterSession): AiFilterSessionSummary {
  const briefTrimmed = session.taskBrief.rawText.trim();
  const taskSummary =
    briefTrimmed.length > 140
      ? `${briefTrimmed.slice(0, 137)}...`
      : briefTrimmed;

  return {
    id: session.id,
    workspaceRootName: session.workspaceRootName,
    updatedAt: session.updatedAt,
    taskSummary,
    modelId: session.modelId,
    polarity: session.structuredResponse.polarity,
    excludeCount: session.compiledRuleSet.diagnostics.resolvedCounts.excludeFiles,
    reviewCount: session.compiledRuleSet.diagnostics.resolvedCounts.reviewFiles,
    pendingDiscrepancies: session.groundingReport.summary.pendingUserActionCount,
  };
}

/**
 * IndexedDB adapter (`ai_sessions` store) with `by_workspace_root` indexing
 * and deterministic 30-session LRU eviction by `updatedAt`.
 */
export class IndexedDbAiSessionRepo implements IAiSessionRepoPort {
  private readonly db: DatabaseService;
  private readonly maxSessions: number;

  constructor(options: IndexedDbAiSessionRepoOptions = {}) {
    this.db = options.db ?? dbService;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  }

  async saveSession(session: AiFilterSession): Promise<void> {
    const leanSession: AiFilterSession = {
      ...session,
      promptPreview: {
        ...session.promptPreview,
        userPromptExcerpt:
          session.promptPreview.userPromptExcerpt.length > MAX_PROMPT_EXCERPT_CHARS
            ? session.promptPreview.userPromptExcerpt.slice(0, MAX_PROMPT_EXCERPT_CHARS)
            : session.promptPreview.userPromptExcerpt,
      },
    };

    await this.db.runWriteTx(DB_STORES.AI_SESSIONS, async (tx) => {
      const store = tx.objectStore(DB_STORES.AI_SESSIONS);
      await idbRequestToPromise(store.put(leanSession));

      const allRaw = await idbRequestToPromise(
        store.index(AI_SESSION_INDEXES.BY_UPDATED_AT).getAll(),
      );
      const allSessions = Array.isArray(allRaw) ? (allRaw as AiFilterSession[]) : [];

      if (allSessions.length > this.maxSessions) {
        allSessions.sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
        const overflow = allSessions.length - this.maxSessions;
        for (let i = 0; i < overflow; i++) {
          await idbRequestToPromise(store.delete(allSessions[i].id));
        }
      }
    });
  }

  async getSessionsForWorkspace(
    workspaceRootName: string,
  ): Promise<AiFilterSessionSummary[]> {
    const raw = await this.db.runReadTx(DB_STORES.AI_SESSIONS, (tx) => {
      const idx = tx
        .objectStore(DB_STORES.AI_SESSIONS)
        .index(AI_SESSION_INDEXES.BY_WORKSPACE_ROOT);
      return idbRequestToPromise(idx.getAll(workspaceRootName));
    });

    if (!Array.isArray(raw)) return [];

    return (raw as AiFilterSession[])
      .map(toAiSessionSummary)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getSessionById(sessionId: string): Promise<AiFilterSession | null> {
    const raw = await this.db.runReadTx(DB_STORES.AI_SESSIONS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_SESSIONS).get(sessionId)),
    );
    return (raw as AiFilterSession | undefined) ?? null;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.db.runWriteTx(DB_STORES.AI_SESSIONS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_SESSIONS).delete(sessionId)),
    );
  }

  async getAllSessionSummaries(): Promise<AiFilterSessionSummary[]> {
    const raw = await this.db.runReadTx(DB_STORES.AI_SESSIONS, (tx) =>
      idbRequestToPromise(tx.objectStore(DB_STORES.AI_SESSIONS).getAll()),
    );

    if (!Array.isArray(raw)) return [];

    return (raw as AiFilterSession[])
      .map(toAiSessionSummary)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
}
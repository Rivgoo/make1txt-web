import type { AiFilterSession, AiFilterSessionSummary } from '../models/session.types';

export interface IAiSessionRepoPort {
  saveSession(session: AiFilterSession): Promise<void>;
  getSessionsForWorkspace(workspaceRootName: string): Promise<AiFilterSessionSummary[]>;
  getSessionById(sessionId: string): Promise<AiFilterSession | null>;
  deleteSession(sessionId: string): Promise<void>;
  getAllSessionSummaries(): Promise<AiFilterSessionSummary[]>;
}
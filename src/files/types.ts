export interface WorkspaceEntry { path: string; name: string; kind: string; size: number }
export interface WorkspaceListing { workspace: string; path: string; entries: WorkspaceEntry[]; truncated: boolean }
export interface WorkspaceFile {
  workspace: string; path: string; size: number; version: string; kind: string; mime: string;
  content: string | null; base64: string | null; truncated: boolean;
}
export interface WorkspaceRepoInfo { name: string; path: string; branch?: string; branches?: string[] }
export interface WorkspaceChange { path: string; status: string; repository?: string; additions?: number; deletions?: number }
export interface WorkspaceChanges { workspace: string; isRepo: boolean; files: WorkspaceChange[]; repositories?: WorkspaceRepoInfo[] }
export interface WorkspaceDiff { path: string; base: string; patch: string; truncated: boolean }
export type WorkspaceDiffMode = "combined" | "staged" | "working" | "untracked";
export type WorkspaceFileOperation =
  | { kind: "createFile" | "createFolder" | "delete" }
  | { kind: "rename" | "copy"; destination: string }
  | { kind: "save"; content: string; version: string };
export type WorkspaceGitOperation =
  | { kind: "init" }
  | { kind: "stage" | "unstage"; paths: string[] }
  | { kind: "discard"; path: string; untracked: boolean }
  | { kind: "switchBranch" | "createBranch"; name: string }
  | { kind: "commit"; message: string };

export interface FileReference {
  workspace: string;
  path: string;
  version: string;
  startLine?: number;
  endLine?: number;
  excerpt?: string;
  comment?: string;
}

export interface ToolFile {
  path: string;
  calls: number;
  errors: number;
  operations: Array<{ id: string; name: string; patch: string | null; error: boolean }>;
}

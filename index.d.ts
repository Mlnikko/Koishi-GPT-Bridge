import { Context, Schema, Session } from 'koishi';

export const name: 'chatgpt-bridge';

export type WebProviderId = 'chatgpt' | 'gemini' | 'deepseek';
export type ProviderId = WebProviderId;
export type BrowserType = 'chrome' | 'edge';

export interface BrowserFallbackConfig {
  browserType: BrowserType;
  browserProfileDirectory?: string;
  browserExecutablePath?: string;
}

/** Plugin configuration schema type for `koishi-plugin-chatgpt-bridge`. */
export interface Config {
  allowedUsers: string[];
  groupChat?: boolean;
  groupChatShared?: boolean;
  notifyProgress?: boolean;
  commandPermissions?: boolean;
  adminUsers?: string[];
  dataDir?: string;
  skillsDir?: string;
  retentionDays?: number;
  defaultWebProvider?: WebProviderId;
  webBridgePort?: number;
  replyTimeoutMs?: number;
  autoLaunchBrowser?: boolean;
  browserType?: BrowserType;
  browserProfileDirectory?: string;
  browserExecutablePath?: string;
  browserFallbacks?: BrowserFallbackConfig[];
  browserLaunchTimeoutMs?: number;
  maxTextChars?: number;
  maxReplyChars?: number;
  maxInputImages?: number;
  maxInputBytes?: number;
  sendTimeoutMs?: number;
  mediaSendTimeoutMs?: number;
}

export const Config: Schema<Config>;

export interface SubmitImageOptions {
  key: string;
  prompt: string;
  caption: string;
  publishToGallery?: boolean;
  provider?: 'chatgpt' | 'gemini';
}

export interface WebBridgeHealth {
  version: number;
  pluginVersion: string;
  online: boolean;
  lastSeen: number;
  busy: boolean;
  uptimeMs: number;
}

export interface WebTaskInput {
  id: string;
  dir: string;
  provider?: WebProviderId;
  mode?: 'chat' | 'work';
  input: Array<{ type: 'text'; text: string } | { type: 'image'; file: string; mime?: string; size?: number }>;
  threadId?: string;
  skill?: { name: string };
  reasoningEffort?: string;
  webModel?: string;
}

export interface WebTaskOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (phase: string) => void;
  onThread?: (threadId: string) => void;
  ensureBrowser?: boolean;
}

export type WebResultSegment =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string; language?: string }
  | { type: 'image'; asset: number; mime: string; file: string; kind: 'generated' | 'webReference'; webReference?: boolean };

export interface ChatGPTBridgeWebService {
  health(): WebBridgeHealth;
  hasPendingWork(): boolean;
  run(job: WebTaskInput, options?: WebTaskOptions): Promise<WebResultSegment[]>;
}

export interface ChatGPTBridgeHelpService {
  sections(session: Session): Array<{ id: string; label: string }>;
  describe(session: Session, topic?: string): string;
  status(session: Session): { mode: string; role: string };
}

export interface ChatGPTBridgeImagesService {
  findJob(key: string): string | undefined;
  submit(session: Session, options: SubmitImageOptions): string;
  send(session: Session, bytes: Buffer, mime: string): Promise<void>;
}

export interface ChatGPTBridgeTasksService {
  current(session: Session, id?: string): Record<string, unknown> | undefined;
  retry(session: Session, id?: string): Promise<string | void> | string | void;
}

export interface ChatGPTBridgeService {
  readonly dataDir: string;
  findImageJob(key: string): string | undefined;
  submitImage(session: Session, options: SubmitImageOptions): string;
  sendCommandImage(session: Session, bytes: Buffer, mime: string): Promise<void>;
  currentJob(session: Session, id?: string): Record<string, unknown> | undefined;
  retry(session: Session, id?: string): Promise<string | void> | string | void;
  readonly web: ChatGPTBridgeWebService;
  readonly help: ChatGPTBridgeHelpService;
  readonly images: ChatGPTBridgeImagesService;
  readonly tasks: ChatGPTBridgeTasksService;
}

export function apply(ctx: Context, config: Config): void;

declare module '@koishijs/core' {
  interface Context {
    chatgptBridge: ChatGPTBridgeService;
  }
}

import { Context, Schema, Session } from 'koishi';

export const name: 'chatgpt-bridge';
export const inject: { optional: ['console', 'qqButtonMenu'] };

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
  mode?: 'chat';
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
  keyFor(session: Session, pluginId: string, eventId: string): string;
  findJob(key: string): string | undefined;
  submit(session: Session, options: SubmitImageOptions): string;
  send(session: Session, bytes: Buffer, mime: string): Promise<void>;
}

/** Absolute paths of generated images, excluding web references. */
export interface GeneratedImagesEvent {
  jobId: string;
  provider: ProviderId;
  conversation: string;
  platform: string;
  channelId: Session['channelId'];
  isDirect: boolean;
  files: string[];
}

/** Detached copy of the job. Top-level fields are frozen, including legacy fields. */
export interface TaskSnapshot {
  readonly [field: string]: unknown;
  readonly id: string;
  readonly owner: string;
  readonly conversation: string;
  /** Current topic ID, including the selected branch of a migrated v2 topic. */
  readonly sessionId?: string;
  /** Topic format used for this binding. May be absent for historical jobs. */
  readonly topicVersion?: number;
  readonly messageId?: string;
  readonly provider?: ProviderId;
  /** Historical task snapshots can retain their pre-upgrade mode. */
  readonly mode?: WebTaskInput['mode'] | 'work';
  readonly threadId?: string;
  readonly status: 'queued' | 'running' | 'ready' | 'failed' | 'cancelled' | 'interrupted';
  readonly delivery: 'pending' | 'sending' | 'sent' | 'failed';
  readonly deliveryCursor?: number;
  readonly deliveryError?: string;
  readonly deliveryErrorCode?: string;
  readonly error?: string;
  readonly errorCode?: string;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

export interface ChatGPTBridgeTasksService {
  current(session: Session, id?: string): TaskSnapshot | undefined;
  retry(session: Session, id?: string): Promise<string | void> | string | void;
}

export interface ChatGPTBridgeService {
  readonly dataDir: string;
  /** Checks the Koishi scope and platform access rules without requiring a mention. */
  canAccess(session: Session): boolean;
  findImageJob(key: string): string | undefined;
  submitImage(session: Session, options: SubmitImageOptions): string;
  sendCommandImage(session: Session, bytes: Buffer, mime: string): Promise<void>;
  currentJob(session: Session, id?: string): TaskSnapshot | undefined;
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

  interface Events {
    'chatgpt-bridge/generated-images'(this: Session, payload: GeneratedImagesEvent): void;
  }
}

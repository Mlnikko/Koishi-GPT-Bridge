import { Context, Schema, Session } from 'koishi';

export const name: 'chatgpt-bridge';

export type WebProviderId = 'chatgpt' | 'gemini' | 'deepseek';
export type ProviderId = WebProviderId | 'lmstudio';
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
  helpBanner?: boolean;
  commandPermissions?: boolean;
  adminUsers?: string[];
  groupFriendGroups?: string[];
  groupFriendAdmins?: string[];
  groupFriendProvider?: ProviderId;
  groupFriendProbability?: number;
  groupFriendCooldownMs?: number;
  groupFriendHourlyLimit?: number;
  groupFriendHistoryMessages?: number;
  groupFriendHistoryHours?: number;
  groupFriendContextChars?: number;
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

export interface NaturalActionSpec {
  description: string;
  validate(decision: Record<string, unknown>): boolean;
  run(session: Session, decision: Record<string, unknown>, text: string, check: () => void): Promise<string | void> | string | void;
}

export interface ImageCommandSpec {
  name: string;
  description: string;
  label?: string;
  buttonId: string;
  accepts?: (session: Session) => boolean;
  argument?: string;
  run(session: Session, value?: string): Promise<string | void> | string | void;
  natural?: {
    match(text: string, session: Session): boolean | Record<string, unknown> | undefined;
    clarify: string;
    actions: Record<string, NaturalActionSpec>;
  };
}

export interface SubmitImageOptions {
  key: string;
  prompt: string;
  caption: string;
  publishToGallery?: boolean;
}

export interface ChatGPTBridgeService {
  readonly dataDir: string;
  registerImageCommand(spec: ImageCommandSpec): () => void;
  findImageJob(key: string): string | undefined;
  submitImage(session: Session, options: SubmitImageOptions): string;
  sendCommandImage(session: Session, bytes: Buffer, mime: string): Promise<void>;
  currentJob(session: Session, id?: string): Record<string, unknown> | undefined;
  retry(session: Session, id?: string): Promise<string | void> | string | void;
}

export function apply(ctx: Context, config: Config): void;

declare module '@koishijs/core' {
  interface Context {
    chatgptBridge: ChatGPTBridgeService;
  }
}

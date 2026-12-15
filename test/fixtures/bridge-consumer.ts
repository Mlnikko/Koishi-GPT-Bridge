import type { Context, Session } from 'koishi';
import { randomUUID } from 'node:crypto';
import type { TaskSnapshot, WebResultSegment } from 'koishi-plugin-chatgpt-bridge';

export const inject = ['chatgptBridge'];

export function currentTopic(ctx: Context, session: Session) {
  const task = ctx.chatgptBridge.tasks.current(session);
  const version: number | undefined = task?.topicVersion;
  return task?.sessionId && { id: task.sessionId, version };
}

export function apply(ctx: Context) {
  ctx.on('chatgpt-bridge/generated-images', function (event) {
    const task = ctx.chatgptBridge.tasks.current(this, event.jobId);
    const legacy: TaskSnapshot | undefined = ctx.chatgptBridge.currentJob(this, event.jobId);
    if (task?.status !== 'ready' || legacy?.id !== task.id) return;
    ctx.logger('consumer').info('%s generated %d images', event.provider, event.files.length);
  });
}

export async function continueChat(ctx: Context, session: Session, dir: string, threadId: string) {
  const bridge = ctx.chatgptBridge;
  if (!bridge.canAccess(session)) return;
  const result: WebResultSegment[] = await bridge.web.run({
    id: randomUUID(), dir, threadId, provider: 'chatgpt', mode: 'chat', skill: { name: 'summarize-text' }, input: [{ type: 'text', text: '继续' }],
  }, { timeoutMs: 30000 });
  return result;
}

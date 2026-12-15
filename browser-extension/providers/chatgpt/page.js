// Standalone page function: Chrome serializes it for injection, so all DOM helpers stay inside.
async function chatgptPageStep(operation, job) {
 try {
  if (job.mode != null && job.mode !== 'chat' && job.mode !== 'work') throw Error('无效的网页模式；本次未提交');

  const buttons = () => Array.from(document.querySelectorAll('button'));
  const byLabel = labels => buttons().find(b => labels.includes(b.getAttribute('aria-label') || '') || labels.includes(b.innerText.trim()));
  const visible = node => {
   if (node.closest?.('[hidden], [aria-hidden="true"], [inert]')) return false;
   if (typeof node.getClientRects === 'function' && !node.getClientRects().length) return false;
   if (typeof getComputedStyle === 'function') {
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none') return false;
   }
   return true;
  };
  const normalized = value => String(value || '').replace(/\s+/g, ' ').trim();
  const normalize = normalized;
  const source = img => String(img?.currentSrc || img?.src || img?.getAttribute?.('src') || '');
  const compareOrder = (a, b) => (a === b ? 0 : (a.compareDocumentPosition(b) & 4) ? -1 : 1);
  const after = (node, boundary) => !!node && !!boundary && (boundary.compareDocumentPosition(node) & 4) !== 0;
  const endsBefore = (node, boundary) => !!node && !!boundary
   && !node.contains?.(boundary) && (node.compareDocumentPosition(boundary) & 4) !== 0;

  const match = location.pathname.match(/^\/c\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/);
  const threadId = match?.[1] || '';
  if (['read', 'image', 'stop'].includes(operation)
   && job.threadId && job.threadId !== threadId) {
   throw Error('网页会话与任务不一致');
  }
  const previewHidden = { waitingFor: 'preview-visibility' };
  if (operation === 'image' && job.reply?.requiresPreview && document.visibilityState === 'hidden') return previewHidden;

  const historySelector = '[data-testid^="conversation-turn"], [data-message-author-role], [data-content-search-unit-key], [data-chatgpt-search-unit-key], [data-chatgpt-selection-message-id], [data-dil-message-id], [class*="writing-block"], [data-testid*="canvas" i]';
  // The global switcher identifies a product, not a composer setting. A model
  // menu can aria-hide its background while the same button remains on screen.
  // The URL alone cannot distinguish the two products on the homepage.
  const productControl = () => {
   const products = [];
   for (const button of document.querySelectorAll('button[aria-label]')) {
    const label = normalized(button.getAttribute('aria-label'));
    const product = /^(?:切换模式[，,]\s*当前模式|switch mode,\s*current mode)\s*[:：]\s*(ChatGPT|Codex)$/i.exec(label);
    if (!product || button.closest(historySelector + ', form, [hidden], [inert], [role="dialog"], [role="menu"]')) continue;
    if (!visible(button)) {
     if (!['reasoning', 'skill', 'image'].includes(operation) || !button.closest('[aria-hidden="true"]')
      || (button.getClientRects && !button.getClientRects().length)
      || (typeof getComputedStyle === 'function' && (getComputedStyle(button).visibility !== 'visible' || getComputedStyle(button).display === 'none'))) continue;
    }
    products.push({ product: product[1].toLowerCase(), button });
   }
   return products.length === 1 ? products[0] : null;
  };
  const control = productControl();
  const productOfPage = () => {
   if (/^\/codex(?:\/|$)/i.test(location.pathname)) return 'codex';
   if (location.pathname !== '/' && !threadId) return 'unknown';
   // The switcher can update before React replaces the outgoing editor.
   if (control?.product === 'chatgpt') {
    if (Array.from(document.querySelectorAll('[data-codex-composer][contenteditable="true"]')).some(visible)) return 'unknown';
    if (job.productSwitch === 'select' && (control.button.getAttribute('aria-expanded') !== 'false'
     || !Array.from(document.querySelectorAll('form [contenteditable="true"][role="textbox"]')).some(visible))) return 'unknown';
   }
   return control?.product || 'unknown';
  };
  // Inspect and act in separate polls. Re-resolve the exact controls before
  // either action. A route, a menu label or an empty textbox alone is insufficient.
  const switchTarget = () => {
   if (job.phase !== 'opening' || job.mode !== 'chat' || job.sentAt || job.attachSent || job.submittedConfirmed
    || !/^(?:\/|\/codex\/?)$/.test(location.pathname) || control?.product !== 'codex') return;
   const trigger = control.button;
   const disabled = node => node.disabled || node.getAttribute('aria-disabled') === 'true' || node.getAttribute('data-disabled') != null;
   if (disabled(trigger) || trigger.getAttribute('aria-haspopup') !== 'menu' || !trigger.getAttribute('id')) return;
   const inputs = Array.from(document.querySelectorAll('[contenteditable="true"], textarea')).filter(visible);
   const input = inputs[0], body = input?.closest('[data-composer-body]');
   if (inputs.length !== 1 || !body || input.getAttribute('data-codex-composer') == null || input.getAttribute('role') !== 'textbox'
    || normalized(input.innerText) || input.querySelector('[contenteditable="false"]')
    || body.querySelector('img, [data-testid*="attachment" i], [data-testid*="composer-file" i], [data-appearance="inline-mention"]')
    || Array.from(body.querySelectorAll('[role="progressbar"], [aria-busy="true"]')).some(visible)
    || Array.from(document.querySelectorAll(historySelector + ', [role="dialog"], [data-testid="stop-button"]')).some(visible)
    || buttons().some(b => visible(b) && /^(?:停止|停止生成|Stop|Stop generating)$/i.test(b.getAttribute('aria-label') || normalized(b.innerText)))) return;
   const expanded = trigger.getAttribute('aria-expanded');
   const menus = Array.from(document.querySelectorAll('[role="menu"]')).filter(visible);
   if (expanded === 'false' && !menus.length) return { action: 'open', node: trigger };
   const menu = menus[0], menuId = trigger.getAttribute('aria-controls');
   if (expanded !== 'true' || menus.length !== 1 || !menuId || menu.getAttribute('id') !== menuId
    || menu.getAttribute('aria-labelledby') !== trigger.getAttribute('id') || menu.closest(historySelector + ', form')) return;
   const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).filter(item => visible(item) && item.closest('[role="menu"]') === menu);
   const title = item => normalized(Array.from(item.querySelectorAll('span')).find(span => !span.children.length)?.textContent ?? item.innerText);
   const choices = items.filter(item => title(item) === 'ChatGPT');
   if (choices.length === 1 && !disabled(choices[0]) && items.some(item => title(item) === 'Codex'))
    return { action: 'select', node: choices[0] };
  };
  const challenged = () => /verify you are human|确认您是真人|验证您是真人|checking your browser/i.test(document.body.innerText.slice(0, 1500));
  const product = productOfPage();
  if (job.productSwitch === 'select' && operation === 'inspect' && product === 'chatgpt' && threadId && threadId !== job.threadId)
   return { product, threadId };
  if (operation === 'switchProduct') {
   const target = switchTarget();
   if (!target || target.action !== job.productAction) throw Error('Codex 标签页或产品菜单已变化，无法切回 ChatGPT；本次未提交');
   if (target.action === 'open') {
    target.node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
   } else target.node.click();
   return { acted: true };
  }
  if (product !== 'chatgpt') {
   if (operation === 'probe') return { product };
   if (operation === 'inspect' && product === 'codex') return { product, productAction: switchTarget()?.action };
   if (operation === 'inspect') return { product, login: !!byLabel(['登录', 'Log in', 'Sign in']), challenge: challenged() };
   if (['read', 'image', 'stop', 'revealLatest'].includes(operation)) throw Error('无法确认当前为 ChatGPT 页面，已停止操作');
   throw Error(product === 'codex'
    ? '当前页面是 Codex，请切回 ChatGPT；本次未提交'
    : '无法确认当前为 ChatGPT 页面；本次未提交');
  }
  if (['reasoning', 'skill', 'attach', 'prepare', 'submit', 'send'].includes(operation)) {
   if (job.mode === 'work') throw Error('旧工作模式任务已停用，请在 ChatGPT 话题重新发起；本次未提交');
   if (threadId !== (job.threadId || '')) throw Error('网页会话与任务不一致；本次未提交');
  }
  const composerSelector = '[data-testid*="composer" i], [id="composer-background"], [data-type="unified-composer"]';
  const sendLabels = ['发送', 'Send', '发送提示', 'Send prompt'];
  const stopLabels = ['停止', 'Stop', '停止生成', 'Stop generating'];
  const isSend = button => visible(button) && (sendLabels.includes(button.getAttribute('aria-label') || '')
   || sendLabels.includes(button.innerText.trim()) || button.getAttribute('data-testid') === 'send-button');
  const isStop = button => visible(button) && (stopLabels.includes(button.getAttribute('aria-label') || '')
   || stopLabels.includes(button.innerText.trim()) || button.getAttribute('data-testid') === 'stop-button');
  const isControl = button => isSend(button) || isStop(button);

  const revealControls = () => {
   const conversationArea = document.querySelector('main');
   // Long threads mount only a window of turns. Use the site's own navigation
   // control, outside message content, to bring the latest turn into that window.
   const latestButtons = Array.from(conversationArea?.querySelectorAll?.('button[aria-label="滚动到底部"], button[aria-label="Scroll to bottom" i]') || [])
    .filter(button => visible(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true'
     && !button.closest(historySelector + ', [data-turn-key], nav, aside, form, [role="dialog"]'));
   // When only placeholders are mounted, the native jump button can disappear.
   // Use the conversation's own scroll region, never a sidebar or a message body.
   let historyScroll = null;
   if (!latestButtons.length) {
    const history = conversationArea?.querySelector?.('[data-turn-key], [data-testid^="conversation-turn"]');
    for (let node = history?.parentElement; node && conversationArea.contains(node); node = node.parentElement) {
     if (typeof node.scrollTo === 'function' && node.clientHeight > 0 && node.scrollHeight - node.clientHeight - node.scrollTop > 2 && visible(node)
      && typeof getComputedStyle === 'function' && /^(auto|scroll)$/.test(getComputedStyle(node).overflowY)
      && !node.closest('aside, nav, form, [role="dialog"], [data-turn-key], [data-testid^="conversation-turn"]')) {
      historyScroll = node; break;
     }
    }
   }
   return { conversationArea, latestButtons, historyScroll, canRevealLatest: latestButtons.length === 1 || !!historyScroll };
  };

  if (operation === 'revealLatest') {
   const { latestButtons, historyScroll, canRevealLatest } = revealControls();
   if (job.threadId && threadId !== job.threadId) return { scrolled: false };
   if (latestButtons.length === 1) latestButtons[0].click();
   else if (historyScroll) historyScroll.scrollTo({ top: historyScroll.scrollHeight, behavior: 'instant' });
   return { scrolled: canRevealLatest };
  }

  // A generated writing block is editable too. Resolve by structure, never by
  // text length, document order, or whichever textbox happens to have focus.
  const exclusion = node => !visible(node) ? 'hidden' : node.closest?.(historySelector) ? 'reply-or-history' :
   node.closest?.('nav, aside, [role="dialog"], [aria-modal="true"]') ? 'outside-chat' :
   node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true' ? 'disabled' : '';
  const allEditors = Array.from(document.querySelectorAll('[contenteditable="true"]'));
  const editors = allEditors.filter(node => !exclusion(node));
  const scopeCache = new Map();
  const scopeOf = node => {
   if (scopeCache.has(node)) return scopeCache.get(node);
   let resolved = null;
   const form = node.closest?.('form');
   if (form && !form.querySelector?.(historySelector) && editors.filter(candidate => form.contains(candidate)).length === 1
    && Array.from(form.querySelectorAll?.('button') || []).some(isControl)) resolved = form;
   const explicit = !resolved && node.closest?.(composerSelector);
   if (!resolved && explicit && Array.from(explicit.querySelectorAll?.('button') || []).some(isControl)) resolved = explicit;
   if (!resolved) {
    let parent = node.parentElement;
    for (let depth = 0; parent && depth < 8; depth++, parent = parent.parentElement) {
     if (['BODY', 'MAIN', 'HTML'].includes(parent.tagName)) break;
     // Do not associate a button across a wrapper that also contains another
     // editor or message history; that recreates the original global-selector bug.
     if (parent.querySelector?.(historySelector)) break;
     if (editors.filter(candidate => parent.contains(candidate)).length !== 1) break;
     if (Array.from(parent.querySelectorAll?.('button') || []).some(isControl)) { resolved = parent; break; }
    }
   }
   if (!resolved) {
    const fallback = explicit || form || node.parentElement;
    resolved = fallback && !['BODY', 'MAIN', 'HTML'].includes(fallback.tagName) ? fallback : null;
   }
   scopeCache.set(node, resolved);
   return resolved;
  };
  const score = node => node.getAttribute('id') === 'prompt-textarea' ? 3 :
   node.closest?.(composerSelector) ? 2 :
   Array.from(scopeOf(node)?.querySelectorAll?.('button') || []).some(isControl) ? 1 : 0;
  const eligible = editors.filter(node => node.getAttribute('id') === 'prompt-textarea' || node.getAttribute('role') === 'textbox');
  const scores = eligible.map(score);
  const best = scores.length ? Math.max(...scores) : -1;
  const candidates = eligible.filter((_node, idx) => scores[idx] === best);
  const editor = candidates.length === 1 ? candidates[0] : null;
  const composer = editor ? scopeOf(editor) : null;
  const sendButtons = Array.from((composer || document).querySelectorAll?.('button') || []).filter(isSend);
  const sendButton = sendButtons.length === 1 ? sendButtons[0] : null;

  const skillKey = value => normalized(value).toLowerCase().replace(/[-_\s]+/g, ' ');
  const mentionSelector = '[browser-skill-mention-name]';
  const skillMentions = node => Array.from(node?.querySelectorAll?.(mentionSelector) || []);
  const anyMention = node => !!node?.querySelector?.(mentionSelector + ', [data-appearance="inline-mention"]');
  const mentionInfo = node => {
   const name = node?.getAttribute('browser-skill-mention-name');
   const match = /^browser-skill:\/\/\/([a-zA-Z0-9_-]{1,128})(?:\?|$)/.exec(node?.getAttribute('browser-skill-mention-path') || '');
   return name && match && node.getAttribute('contenteditable') === 'false' ? { id: match[1], name } : null;
  };
  const selectedSkill = () => {
   const mentions = skillMentions(editor), all = Array.from(editor?.querySelectorAll?.('[data-appearance="inline-mention"]') || []);
   const info = mentions.length === 1 ? mentionInfo(mentions[0]) : null;
   return info && job.skill && skillKey(info.name) === skillKey(job.skill.name) && all.length === 1 && all[0] === mentions[0]
    && (!job.skillApplied || job.skillApplied.id === info.id) ? { ...info, node: mentions[0] } : null;
  };
  // A restored mention can change what ChatGPT runs without changing the
  // plain message. Recheck both presence and absence at every write.
  const checkMentions = () => {
   if (job.skill) {
    if (!selectedSkill()) throw Error('网页 @技能标记缺失或已变化；本次未提交');
   } else if (anyMention(editor)) throw Error('输入框有未请求的技能或工具标记；本次未提交');
  };
  // Keep the rich mention in the editor while comparing only the user's body.
  const editorBody = node => {
   if (!skillMentions(node).length) return String(node?.innerText || '');
   const read = parent => Array.from(parent.childNodes || []).map(child => {
    if (child.nodeType === 3) return child.nodeValue;
    if (child.nodeType !== 1 || child.getAttribute('browser-skill-mention-name') !== null) return '';
    return child.tagName === 'BR' ? '\n' : read(child) + (['P', 'DIV'].includes(child.tagName) ? '\n' : '');
   }).join('');
   return read(node);
  };
  const query = '@' + String(job.skill?.name || '').replace(/-/g, ' ');
  const ownedDraft = node => [job.draft, ...(job.drafts || [])].some(text => text && normalized(text) === normalized(editorBody(node)));
  const nativeDraft = node => node === editor && !!selectedSkill() && (!normalized(editorBody(node)) || ownedDraft(node));
  const ownQuery = node => node === editor && job.phase === 'skill' && job.skill && normalized(node.innerText) === query;
  const unknownDrafts = eligible.some(node => {
   if (anyMention(node)) return !nativeDraft(node);
   return normalized(node.innerText) && !['询问 ChatGPT', 'Ask ChatGPT'].includes(normalized(node.innerText)) && !ownedDraft(node) && !ownQuery(node);
  });

  // A hidden historical button (or another tool's Stop) is not evidence that
  // this reply is streaming. Use the same composer boundary as Send/cancel.
  const stopCandidates = buttons().filter(button => isStop(button)
   && !button.closest?.(historySelector + ', nav, aside, header, [role="dialog"]'));
  const scopedStops = stopCandidates.filter(button => composer ? composer.contains(button) : button.closest?.('form, ' + composerSelector));
  const stop = scopedStops[0] || (!composer && stopCandidates.length === 1 ? stopCandidates[0] : null);

  if (operation === 'skill') {
   if (!job.skill || !/^[-a-z0-9]{1,64}$/.test(job.skill.name)) throw Error('网页技能名称无效；本次未提交');
   if (!editor || candidates.length > 1 || stop) throw Error('网页尚未就绪，无法选择 @技能；本次未提交');
   if (typeof document.hasFocus === 'function' && !document.hasFocus()) return { pending: true, waitingFor: 'window-focus' };
   const selected = selectedSkill();
   if (selected) {
    if (normalized(editorBody(editor))) throw Error('技能标记旁已有正文，未覆盖草稿；本次未提交');
    return { applied: true, id: selected.id, name: selected.name };
   }
   if (skillMentions(editor).length || unknownDrafts) throw Error('专用标签页已有其他草稿或技能标记；本次未提交');
   if (normalized(editor.innerText) !== query || !job.skillQueryWritten) {
    if (normalized(editor.innerText) && !ownedDraft(editor)) throw Error('输入框已有内容，未选择技能');
    editor.focus(); document.execCommand('selectAll', false);
    if (normalized(editor.innerText)) {
     // Give the editor a polling turn to commit deletion before pasting. Its
     // internal selection may otherwise still point after a restored @query.
     document.execCommand('delete', false);
     editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
     return { pending: true, queryCleared: true };
    }
    // Let the site's editor process the same paste transaction as a user. A
    // direct DOM edit can display @text without opening its native mention menu.
    let pasted = false;
    if (typeof DataTransfer === 'function' && typeof ClipboardEvent === 'function') {
     const data = new DataTransfer(); data.setData('text/plain', query);
     pasted = !editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    }
    if (!pasted) {
     document.execCommand('insertText', false, query);
     editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: query }));
    }
    return { pending: true, query, queryWritten: true, inputMethod: pasted ? 'paste' : 'input' };
   }
   // A full-name search moves the installed skill into Exact matches. Accept
   // only these two groups, then verify the resulting native skill token.
   const skillSections = '[data-mention-section-id="skills"], [data-mention-section-id="exact-matches"]';
   const sections = Array.from(document.querySelectorAll(skillSections)).filter(visible);
   const choices = sections.flatMap(section => Array.from(section.querySelectorAll('button'))).filter(button => {
    if (!visible(button)) return false;
    // Only the first text span names the skill. The next one is its description.
    const name = Array.from(button.querySelectorAll('[data-menu-row-content] span'))
     .find(span => !span.children.length && normalized(span.textContent));
    return name && skillKey(name.textContent) === skillKey(job.skill.name);
   });
   if (choices.length > 1) throw Error('网页存在多个同名技能：' + job.skill.name + '；本次未提交');
   if (!choices.length) {
    if ((job.skillAttempts || 0) < 8) return { pending: true, query };
    throw Error('网页未找到技能「' + job.skill.name + '」，请先在 ChatGPT 安装同名技能；本次未提交');
   }
   if (choices[0].disabled || choices[0].getAttribute('aria-disabled') === 'true') throw Error('网页技能暂不可用；本次未提交');
   choices[0].click(); return { pending: true, query };
  }

  const chatInstant = job.reasoningEffort === 'instant';
  const aliases = { instant: 'instant', '即时': 'instant', light: 'light', '轻度': 'light', medium: 'medium', '中': 'medium', '中等': 'medium',
   standard: 'medium', '标准': 'medium', high: 'high', '高': 'high', extended: 'high', '扩展': 'high',
   'extra high': 'xhigh', xhigh: 'xhigh', '超高': 'xhigh', '极高': 'xhigh', heavy: 'xhigh', max: 'max', '最高': 'max', pro: 'pro' };
  const closedEffort = (trigger, effort) => {
   if (trigger.getAttribute('aria-expanded') !== 'false' || trigger.disabled || trigger.getAttribute('aria-disabled') === 'true') return false;
   if (!effort) return true; // Model-only picker with no slider.
   // A background tab can retain the outgoing picker title during the
   // closing animation. Only strip it when the picker reports a real close.
   const label = normalized(trigger.innerText).toLowerCase();
   const value = trigger.getAttribute('data-state') === 'closed' ? label.replace(/^(?:选择模型|select model) /, '') : label;
   return aliases[value] === effort;
  };
  const reasoningTriggers = () => {
   const behindMenu = node => node.getAttribute('aria-expanded') === 'true' && !node.closest?.('[hidden], [inert]')
    && (typeof node.getClientRects !== 'function' || node.getClientRects().length > 0)
    && (typeof getComputedStyle !== 'function' || !['hidden', 'collapse'].includes(getComputedStyle(node).visibility) && getComputedStyle(node).display !== 'none');
   return buttons().filter(b => (visible(b) || behindMenu(b)) && !b.closest?.(historySelector + ', nav, aside')
    && (b.getAttribute('data-codex-intelligence-trigger') === 'true'
     || b.getAttribute('data-composer-navigation-target') === 'reasoning'
     || ['选择 ChatGPT 模型', 'Select ChatGPT model'].includes(b.getAttribute('aria-label'))));
  };

  if (operation === 'reasoning') {
   const levels = ['instant', 'light', 'medium', 'high', 'xhigh', 'max', 'pro'];
   const target = job.reasoningEffort === 'default' ? undefined : job.reasoningEffort;
   const model = job.webModel || (chatInstant ? 'auto' : undefined);
   if (!target && !model) return { applied: true };
   if (target && !levels.includes(target)) throw Error('推理程度参数无效；本次未提交');
   if (chatInstant && model !== 'auto') throw Error('ChatGPT 即时需要默认模型；本次未提交');
   const triggers = reasoningTriggers();
   // The editor can mount before the model picker during page hydration.
   // Keep this bounded by the worker's persisted attempt count, and never
   // treat missing/ambiguous controls as permission to use another effort.
   if (triggers.length !== 1) {
    if ((job.reasoningAttempts || 0) < 5) return { pending: true, waitingFor: 'reasoning-trigger', triggerCount: triggers.length };
    throw Error('无法定位网页推理程度菜单（匹配到 ' + triggers.length + ' 个候选，已等待重试），请检查 ChatGPT 模型选择器；本次未提交');
   }
   const trigger = triggers[0];
   if (trigger.disabled || trigger.getAttribute('aria-disabled') === 'true') throw Error('网页推理程度菜单不可用；本次未提交');
   if (trigger.getAttribute('aria-expanded') !== 'true') {
    if (!editor || candidates.length > 1 || stop || unknownDrafts) throw Error('网页尚未就绪，无法切换推理程度；本次未提交');
    trigger.click(); return { pending: true };
   }
   // The menu is portaled outside the composer. Associate it with this trigger,
   // never with a similarly named control in a reply, sidebar or another tool.
   const triggerId = trigger.getAttribute('id'), menuId = trigger.getAttribute('aria-controls');
   const menus = Array.from(document.querySelectorAll('[role="menu"]')).filter(n => visible(n)
    && ((triggerId && n.getAttribute('aria-labelledby') === triggerId)
     || (menuId && n.getAttribute('id') === menuId)));
   if (menus.length !== 1) return { pending: true };
   const menu = menus[0];
   const merged = Array.from(menu.querySelectorAll('[data-merged-picker="true"]')).filter(visible);
   if (merged.length > 1) throw Error('无法确认唯一的 ChatGPT 模型菜单；本次未提交');
   const picker = merged[0];
   const disabled = node => node.disabled || node.getAttribute('aria-disabled') === 'true'
    || node.getAttribute('data-disabled') != null || node.getAttribute('data-locked') === 'true';
   const descriptionsOf = node => (node.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
    .map(id => document.getElementById(id)?.textContent || '');
   // The two views share a menu. Both remain mounted. Read the checked radio
   // in the model pane, but only click it after that pane becomes interactive.
   let modelLabel = '', display = '';
   if (model && picker) {
    const view = picker.getAttribute('data-model-picker-view');
    const rows = Array.from(picker.querySelectorAll('[role="menuitemradio"]')).filter(row => row.closest('[role="menu"]') === menu);
    const name = row => normalized(row.getAttribute('aria-label') || row.innerText);
    const matches = rows.filter(row => model === 'auto' ? /^(默认|default)$/i.test(name(row)) : name(row).toLowerCase() === model.toLowerCase());
    if (matches.length !== 1) throw Error('ChatGPT 模型不存在或名称不唯一，请核对网页模型名称；本次未提交');
    const row = matches[0];
    if (disabled(row) || descriptionsOf(row).some(s => /已锁定|已达到使用限额|locked|usage limit/i.test(s)))
     throw Error('ChatGPT 网页模型不可用；本次未提交');
    const checked = rows.filter(item => item.getAttribute('aria-checked') === 'true');
    if (checked.length > 1) throw Error('ChatGPT 网页同时标记了多个模型；本次未提交');
    const selectedModel = checked[0] === row;
    if (job.reasoningVerify && (!selectedModel || view !== 'simple')) throw Error('ChatGPT 网页模型在关闭菜单后发生变化；本次未提交');
    if (view === 'advanced') {
     if (!visible(row) || !['true', 'false'].includes(row.getAttribute('aria-checked'))) throw Error('无法确认可用的网页模型选项；本次未提交');
     row.click(); return { pending: true };
    }
    const toggles = Array.from(picker.querySelectorAll('[data-model-picker-view-toggle="true"]')).filter(visible);
    if (view !== 'simple' || toggles.length !== 1) throw Error('无法确认 ChatGPT 模型选择器；本次未提交');
    if (!selectedModel) {
     if (disabled(toggles[0])) throw Error('ChatGPT 模型选择器不可用；本次未提交');
     toggles[0].click(); return { pending: true };
    }
    modelLabel = name(row);
    display = normalized(toggles[0].innerText).slice(0, 120);
   } else if (model && (job.webModel || menu.querySelector('[data-model-picker-view-toggle], [role="menuitemradio"]'))) {
    throw Error('网页未提供可识别的模型选择器；本次未提交');
   }
   const controls = Array.from((picker || menu).querySelectorAll('[data-reasoning-slider]')).filter(visible);
   if (controls.length > 1 || target && controls.length !== 1) throw Error('网页未提供可识别的推理程度滑块；本次未提交');
   const control = controls[0], slider = control?.querySelector('[role="slider"]');
   // The slider thumb is intentionally aria-hidden; its enclosing menuitem is
   // the keyboard target, and aria-describedby announces the selected level.
   const descriptions = control ? descriptionsOf(control) : [];
   const selected = descriptions.map(text => aliases[text.split(/[,，。]/)[0].trim().toLowerCase()]).find(level => levels.includes(level));
   const confirmLevel = async (level, fallback) => {
    // Legacy pickers have just one slider. Only the explicit Instant label
    // can satisfy an Instant request there, never a position or a Light label.
    const selection = model && { kind: 'chat-model', model, label: modelLabel || 'Instant', display, effort: selected || '' };
    if (selection && job.reasoningVerify && Object.keys(selection).some(key => selection[key] !== job.reasoningSelection?.[key]))
     throw Error('ChatGPT 网页模型或推理程度在关闭菜单后发生变化；本次未提交');
    if (picker) {
     // The merged picker can ignore a second programmatic trigger click.
     // Dismiss its own menu and require a real close on BOTH reads so the
     // next polling turn cannot verify the same still-open preview.
     const closed = () => trigger.isConnected !== false && trigger.getAttribute('aria-expanded') === 'false';
     menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
     if (!closed()) {
      await new Promise(resolve => setTimeout(resolve, 60));
      if (trigger.isConnected !== false && trigger.getAttribute('aria-expanded') === 'true') trigger.click();
      const deadline = Date.now() + 1200;
      while (!closed() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 60));
     }
     if (!closed()) throw Error('无法确认 ChatGPT 模型菜单已关闭；本次未提交');
    } else trigger.click();
    return { ...(job.reasoningVerify ? { applied: true, level } : { pending: true, verify: true }),
     ...(selection ? { selection } : {}), ...(fallback ? { fallback } : {}) };
   };
   if (!target) return await confirmLevel();
   const value = Number(slider?.getAttribute('aria-valuenow')),
    min = Number(slider?.getAttribute('aria-valuemin')), max = Number(slider?.getAttribute('aria-valuemax'));
   if (!slider || !['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].every(attr => /^\d+$/.test(slider.getAttribute(attr) || ''))
    || ![value, min, max].every(Number.isInteger) || min > value || value > max || max - min > 8)
    throw Error('无法确认网页当前推理程度；本次未提交');
   if (!selected) throw Error('无法确认网页当前推理程度；本次未提交');
   // Closing the menu can discard a preview or reveal a late account setting.
   // Reopen and read it back on later worker ticks before allowing a submission.
   const fallback = job.reasoningFallback;
   const fallbackTarget = target === 'pro' && fallback?.requested === 'pro' && fallback.reason === 'pro-unavailable'
    && levels.includes(fallback.level) && fallback.level !== 'pro' ? fallback.level : null;
   if (job.reasoningVerify && (selected !== (fallbackTarget || target) || (fallbackTarget && value !== max)))
    throw Error('网页推理程度在关闭菜单后发生变化；本次未提交');
   // Pro may disappear when the account runs out of its allowance. The actual
   // slider endpoint proves the highest available level; do not assume indexes.
   const proUnavailable = target === 'pro' && selected !== 'pro' && value === max;
   if (selected === target || proUnavailable) {
    const reasoningFallback = proUnavailable ? { requested: target, level: selected, reason: 'pro-unavailable' } : null;
    return await confirmLevel(selected, reasoningFallback);
   }
   // The default slider spans models and can read Instant, Medium, High,
   // Light, Medium, Pro. Scan it once in each direction instead of assuming
   // increasing strength. Instant and Pro are the two endpoint shortcuts.
   const scan = picker && !chatInstant && target !== 'pro';
   const scanRight = !!job.reasoningScanRight || value === min;
   const direction = scan ? (scanRight ? 1 : -1) : levels.indexOf(target) < levels.indexOf(selected) ? -1 : 1;
   if ((direction < 0 && value === min) || (direction > 0 && value === max))
    throw Error('当前账号或模型不支持推理程度 ' + target + '；请用 /admin reasoning 选择其他程度；本次未提交');
   if (disabled(control)) throw Error('网页推理程度滑块不可用；本次未提交');
   const key = direction < 0 ? 'ArrowLeft' : 'ArrowRight';
   control.focus();
   control.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
   control.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true }));
   // Read back on the next polling turn, after React commits the selection.
   return { pending: true, selected, ...(scan ? { scanRight } : {}) };
  }

  const attachmentSelector = 'img[src^="blob:"], img[src^="data:image/"], img[src^="https://"], [data-testid*="attachment" i], [data-testid*="composer-file" i]';
  const outsideMention = node => !node.closest?.(mentionSelector);
  const recoverySafe = !unknownDrafts && !eligible.some(node => Array.from(scopeOf(node)?.querySelectorAll?.(attachmentSelector + ', [role="progressbar"], [aria-busy="true"]') || []).some(outsideMention));
  const attachmentNodes = composer && typeof composer.querySelectorAll === 'function'
   ? Array.from(composer.querySelectorAll(attachmentSelector)).filter(outsideMention) : [];
  // A card and its thumbnail describe one attachment, not two uploaded files.
  const attachments = attachmentNodes.filter(node => !attachmentNodes.some(parent => parent !== node && parent.contains(node)));
  const composerBusy = Array.from(composer?.querySelectorAll?.('[role="progressbar"], [aria-busy="true"]') || [])
   .filter(node => visible(node) && outsideMention(node) && !node.closest?.('[data-mention-section-id]'));
  const uploading = !!composerBusy.length
   || attachmentNodes.some(node => node.tagName === 'IMG' && node.complete === false);
  if (operation === 'attach') {
   if (stop) throw Error('网页正在生成，未上传附件');
   if (!editor || candidates.length > 1) throw Error('无法确定 ChatGPT 消息输入框，未上传附件');
   checkMentions();
   if (unknownDrafts || attachments.length || uploading) throw Error('专用标签页已有草稿或附件，未上传参考图片');
   const list = Array.isArray(job.images) ? job.images : [];
   if (!list.length) return { attached: 0 };
   const transfer = new DataTransfer();
   for (const item of list) {
    const binary = atob(item.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    transfer.items.add(new File([bytes], item.name || 'image.png', { type: item.mime || 'image/png' }));
   }
   // The first file input may belong to another tool (e.g. document upload).
   const local = Array.from(composer?.querySelectorAll?.('input[type="file"]') || []).filter(input => !input.disabled);
   const fileCandidates = local.length ? local : Array.from(document.querySelectorAll('input[type="file"]')).filter(input => !input.disabled && !input.closest?.(historySelector));
   const acceptsImages = input => {
    const accept = String(input.getAttribute('accept') || '').toLowerCase().split(',').map(value => value.trim());
    return list.every(item => accept.includes('image/*') || accept.includes(item.mime) || accept.includes('.' + item.name.split('.').pop().toLowerCase()));
   };
   const compatible = fileCandidates.filter(acceptsImages);
   // A video/media picker can accept image/* but belong to another tool.
   const input = compatible.find(input => !/(?:video|audio)\//i.test(input.getAttribute('accept') || ''))
     || compatible[0] || fileCandidates.find(input => !input.getAttribute('accept'));
   if (input) {
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
   } else {
    if (!editor) throw Error('网页未就绪，无法附加参考图片');
    editor.focus();
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
   }
   return { attached: transfer.files.length };
  }

  const roles = role => {
   // An image-only user message has no text bubble. Include its bounded search
   // unit in DOM order, deduplicating wrappers and nested text/role anchors.
   if (role === 'user') {
    const nodes = Array.from(document.querySelectorAll('[data-user-message-bubble], [data-chatgpt-search-unit-key$=":user"], [data-content-search-unit-key$=":user"], [data-message-author-role="user"], [data-conversation-role="user"]')).filter(visible);
    return nodes.filter(node => !nodes.some(parent => parent !== node && parent.contains?.(node)));
   }
   const primary = Array.from(document.querySelectorAll(`[data-conversation-role="${role}"]`)).filter(visible);
   const anchors = primary.length ? primary : Array.from(document.querySelectorAll(`[data-message-author-role="${role}"]`)).filter(visible);
   const units = Array.from(document.querySelectorAll('[data-chatgpt-search-unit-key$=":assistant"], [data-content-search-unit-key$=":assistant"]')).filter(visible);
   const orphanUnits = units.filter(unit => !anchors.some(anchor => unit.contains(anchor) || anchor.contains(unit))
    && !units.some(other => other !== unit && other.contains(unit)));
   return orphanUnits.length ? [...anchors, ...orphanUnits].sort(compareOrder) : anchors;
  };
  const turn = node => {
   if (!node) return null;
   if (typeof node.closest === 'function') {
    const found = node.closest('[data-testid^="conversation-turn"], [data-content-search-unit-key], [data-chatgpt-search-unit-key], [data-message-author-role]');
    if (found) return found;
   }
   return node.parentElement || node;
  };
  const messageId = (node, fallbackId = '') => {
   const attrs = ['data-message-id', 'data-chatgpt-selection-message-id', 'data-chatgpt-search-message-ids'];
   for (const attr of attrs) {
    const carrier = node?.getAttribute?.(attr) ? node : node?.closest?.('[' + attr + ']') || node?.querySelector?.('[' + attr + ']');
    const value = carrier?.getAttribute?.(attr);
    if (value) return [...new Set(value.trim().split(/\s+/))].join(' ');
   }
   return fallbackId;
  };

  // The turn is identified by counting, not by a marker: nothing the connector needs
  // may end up inside the user's own prompt, because that text is forwarded verbatim
  // and stays in the ChatGPT history forever.
  const user = roles('user'), userAnchor = user.at(-1);
  const userBody = node => {
   const bubble = node?.querySelector?.('[data-user-message-bubble]');
   const read = parent => Array.from(parent?.childNodes || []).map(child => {
    if (child.nodeType === 3) return child.nodeValue;
    if (child.nodeType !== 1 || ['IMG', 'BUTTON', 'SVG', 'STYLE', 'SCRIPT'].includes(child.tagName)
     || child.getAttribute('browser-skill-mention-name') !== null
     || child.closest?.('[hidden], [aria-hidden="true"]')) return '';
    if (job.hasImages && /attachment|composer-file/i.test(child.getAttribute('data-testid') || '')) return '';
    return child.tagName === 'BR' ? '\n' : read(child) + (['P', 'DIV'].includes(child.tagName) ? '\n' : '');
   }).join('');
   return read(bubble || node);
  };
  const sameText = (sent, seen) => {
   const a = normalize(sent); let b = normalize(seen);
   if (sent === undefined) return true;
   // Only the verified native skill label may precede the body. Arbitrary
   // substrings or folded excerpts are not proof that this task was submitted.
   const label = normalize(job.skillApplied?.name);
   if (label) for (const prefix of [label, '@' + label]) if (b.startsWith(prefix + ' ')) { b = b.slice(prefix.length).trim(); break; }
   return a === b;
  };
  const userText = String(userAnchor?.innerText || '');
  const userId = messageId(userAnchor);
  const comparableIds = !!(job.userId && userId);
  // Without IDs, exact new text is additional evidence when history counts shrink.
  // Repeated identical prompts or image-only prompts still require IDs or counts.
  const newExactText = job.userText !== undefined && normalize(job.sentText) && normalize(userText) === normalize(job.sentText)
   && normalize(userText) !== normalize(job.userText);
  const newUser = comparableIds ? job.userId !== userId : !!newExactText || user.length > (job.userBaseline || 0);
  const observedBody = userBody(userAnchor);
  const textMatched = sameText(job.sentText, observedBody);
  const userChanged = !!userAnchor && !!((job.submittedUserId && userId && job.submittedUserId !== userId) ||
   (!job.submittedUserId && job.submittedUserText !== undefined && normalize(job.submittedUserText) !== normalize(userText)) ||
   (!job.submittedConfirmed && job.sentAt && newUser && !textMatched));
  const submitted = job.submittedConfirmed ? !!userAnchor && !userChanged && (!job.submittedUserId || job.submittedUserId === userId) :
   newUser && textMatched;

  if (operation === 'stop') {
   if (!stop) return { stopped: false };
   if (submitted) { stop.click(); return { stopped: true }; }
   // The Stop button can mount before the user bubble or its text.
   const differentId = job.submittedUserId && userId && job.submittedUserId !== userId;
   const foreignTurn = differentId || userChanged && !!normalize(observedBody);
   return { stopped: false, pendingOwnership: !foreignTurn };
  }

  if (operation === 'prepare' || operation === 'submit') {
   if (submitted) return { alreadySent: true };
   if (candidates.length > 1) throw Error('检测到多个输入框，无法确定 ChatGPT 消息输入框');
   if (!editor || stop) throw Error('网页未就绪，无法填写消息');
   checkMentions();
   const current = editorBody(editor).trim();
   const placeholder = ['询问 ChatGPT', 'Ask ChatGPT'];
   // A previous run can leave its own unsent draft behind. The extension remembers
   // the last text it filled in, so the connector's leftovers are recognisable
   // without writing a marker into the user's prompt; anything else is the user's
   // own input and is never overwritten.
   const leftover = [job.draft, ...(job.drafts || [])].some(text => text && normalize(current) === normalize(text));
   if (current && !placeholder.includes(current) && !leftover) throw Error('专用标签页输入框已有内容，请清空后重新发送任务');
   if (operation === 'prepare') return { prepared: true };
   editor.focus();
   const message = String(job.message || '');
   if (job.skill) {
    const selection = window.getSelection(), range = document.createRange();
    range.selectNodeContents(editor); range.setStartAfter(selectedSkill().node);
    selection.removeAllRanges(); selection.addRange(range);
    document.execCommand('insertText', false, ' ' + message);
   } else {
    if (leftover) { document.execCommand('selectAll', false); document.execCommand('delete', false); }
    document.execCommand('selectAll', false); document.execCommand('insertText', false, message);
   }
   editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: message }));
   checkMentions();
   return { filled: normalize(editorBody(editor)) === normalize(message) };
  }

  if (operation === 'send') {
   if (submitted) return { alreadySent: true };
   const message = normalize(job.message);
   // React may render the button before it has committed the editor value. This is
   // a safe retry point because no click has happened yet.
   if (!editor || candidates.length > 1) throw Error('无法确定 ChatGPT 消息输入框，未发送');
   if (stop) throw Error('网页正在生成；本次未提交');
   checkMentions();
   if (sendButtons.length > 1) throw Error('消息输入框对应多个发送按钮，未发送');
   if (normalize(editorBody(editor)) !== message) throw Error('输入内容已变化，未发送');
   if (!sendButton || sendButton.disabled) return { ready: false };
   if (job.webModel || job.reasoningEffort) {
    // A closed trigger often shows the effort only. Require the worker's
    // fresh menu read for explicit models, including identical effort labels.
    const selection = job.reasoningSelection, check = job.sendCheck;
    const triggers = reasoningTriggers(), effort = job.reasoningApplied || selection?.effort;
    if ((job.webModel || !chatInstant) && (!check?.applied || check.level !== job.reasoningApplied
     || job.webModel && (selection?.kind !== 'chat-model' || selection.model !== job.webModel
      || ['kind', 'model', 'label', 'display', 'effort'].some(key => check.selection?.[key] !== selection[key]))))
     throw Error('发送前无法确认 ChatGPT 网页模型或推理程度；本次未提交');
    if (chatInstant && (!job.reasoningVerify || job.reasoningApplied !== 'instant'
     || selection?.kind !== 'chat-model' || selection.model !== 'auto' || selection.effort !== 'instant'))
     throw Error('发送前无法确认 ChatGPT 即时模式；本次未提交');
    if (triggers.length !== 1 || !composer?.contains(triggers[0]) || !closedEffort(triggers[0], effort))
     throw Error('发送前无法确认 ChatGPT ' + (chatInstant ? '即时模式' : '模型或推理程度') + '；本次未提交');
   }
   if (Number.isFinite(job.deadlineAt) && Date.now() >= job.deadlineAt) throw Error('ChatGPT 任务已过期；本次未提交');
   sendButton.click(); return { clicked: true };
  }

  // Reply-level analysis: only reached by inspect, read, image, probe.
  const assistant = roles('assistant'), lastAssistant = turn(assistant.at(-1));
  // A reply may consist of a generated-image block plus a separate, empty final
  // assistant block. Keep all reply blocks after the latest user bubble.
  const collectionSelector = '[role="group"][aria-label="生成的图像"], [role="group"][aria-label="Generated images" i]';
  const roots = userAnchor ? assistant.filter(node => after(node, userAnchor)).map(turn) : [lastAssistant].filter(Boolean);
  if (userAnchor) {
   for (const gallery of Array.from(document.querySelectorAll('[data-testid*="generated-image-gallery" i], ' + collectionSelector))) {
    if (after(gallery, userAnchor) && visible(gallery) && !gallery.closest?.('form, nav, aside, header, [role="dialog"]')
     && !user.some(node => node.contains?.(gallery))) {
     // A switcher is a sibling of the large preview. Keep their shared message
     // carrier, without lifting a wrapper that also contains the user's input.
     const owner = gallery.closest?.('[data-chatgpt-search-message-ids], [data-chatgpt-selection-message-id]');
     roots.push(owner && after(owner, userAnchor) && !user.some(node => owner.contains?.(node)) ? owner : gallery);
    }
   }
  }
  const uniqueRoots = [...new Set(roots)].filter(Boolean);
  const replyRoots = uniqueRoots.filter(node => !uniqueRoots.some(parent => parent !== node && parent.contains?.(node)))
   .sort(compareOrder);
  const assistantId = replyRoots.map(node => messageId(node)).filter(Boolean).join('|') || (!userAnchor ? messageId(lastAssistant) : '');

  if (['read', 'image'].includes(operation)) {
   if (userChanged) throw Error('网页出现其他用户轮次，未读取不属于本任务的回复');
   if (job.submittedConfirmed && !submitted) {
    if (operation === 'read') return { pending: true };
    throw Error('网页未显示已确认的消息，无法确认该文件属于本轮回复');
   }
  }

  const userScopes = user.map(node => {
   const scope = turn(node);
   // A shared conversation wrapper is not a user-only boundary.
   return assistant.some(anchor => scope?.contains?.(anchor)) ? node : scope;
  });
  const insideUser = img => userScopes.some(scope => scope?.contains?.(img));
  // The account avatar is also rendered inside the user's own turn. The newest
  // assistant turn can resolve to a wrapper that covers that turn as well, so an
  // image sitting in the user turn is never part of the reply.
  const inUserTurn = img => !!userScopes.at(-1)?.contains?.(img);

  // The switcher's visually small thumbnails use full-resolution originals.
  // Read that ordered set once; the large preview duplicates whichever member
  // is selected, and its selection must not change the forwarded image order.
  const imageCollections = [...new Set(replyRoots.flatMap(root => [
   ...(root.getAttribute?.('role') === 'group' && /^(?:生成的图像|Generated images)$/i.test(root.getAttribute('aria-label') || '') ? [root] : []),
   ...Array.from(root.querySelectorAll?.(collectionSelector) || []),
  ]))].filter(group => visible(group) && !insideUser(group)).map(group => ({
   group, container: group.parentElement,
   members: Array.from(group.querySelectorAll('button')).map(button => ({ button,
    index: Number(/^(?:显示生成的图像|Show generated image)\s+(\d+)$/i.exec(button.getAttribute('aria-label') || '')?.[1]),
    image: button.querySelector('img'),
   })).filter(item => item.index > 0).sort((a, b) => a.index - b.index),
  })).filter(collection => collection.members.length);
  const collectionFor = node => imageCollections.find(collection => collection.group.contains?.(node))
   || imageCollections.find(collection => collection.container?.contains?.(node)
    && collection.members.some(item => source(item.image) === source(node)));

  // Keep generated galleries on the original-file path even when their CDN is external.
  const isWebPreview = img => {
   const url = source(img);
   if (!/^https?:\/\//i.test(url)) return false;
   try {
    return new URL(url).origin !== 'https://chatgpt.com'
     && !img.closest?.('[data-testid*="generated-image" i], ' + collectionSelector) && !collectionFor(img);
   } catch { return false; }
  };
  // Canvas cannot export a cross-origin image loaded without CORS or preserve an animated GIF.
  const externalPreview = img => isWebPreview(img) && (img.getAttribute('crossorigin') === null || /\.gif(?:[?#]|$)/i.test(source(img)));
  const pendingCollection = collection => collection.members.some((item, index) => item.index !== index + 1
   || !looksGenerated(item.image) || item.image.complete === false)
   || new Set(collection.members.map(item => source(item.image))).size !== collection.members.length;

  const conversationArea = document.querySelector('main');
  const inReplyTurn = img => replyRoots.some(root => root.contains?.(img));
  const chromeReason = img => {
   if (typeof img.closest !== 'function') return '';
   const ancestor = img.closest('header, nav, aside, [data-testid*="profile" i], [data-testid*="sidebar" i]');
   if (ancestor) return 'ancestor:' + String(ancestor.tagName).toLowerCase();
   if (inReplyTurn(img)) return '';
   if (conversationArea && typeof conversationArea.contains === 'function' && !conversationArea.contains(img)) return 'outside-main';
   return '';
  };
  const isChrome = img => !!chromeReason(img);
  // ChatGPT's illustrated replies use an SVG data image. A responsive viewBox
  // can render a full-width diagram with natural dimensions as small as 117×150.
  const isReplyDiagram = img => /^data:image\/svg\+xml[;,]/i.test(source(img))
   && ((img.getAttribute('data-d-component') === 'svg' && img.closest('[data-dil-response]')) || img.closest('figure, [role="figure"]'))
   && inReplyTurn(img) && visible(img) && !img.closest('button, [role="button"]');
  const looksGenerated = img => {
   if (!img || typeof img.getAttribute !== 'function') return false;
   if (!/^(?:blob:|data:image\/|https?:\/\/)/i.test(source(img))) return false;
   const label = String(img.getAttribute('alt') || '') + String(img.getAttribute('data-testid') || '');
   if (/avatar|profile|icon|emoji|头像/i.test(label)) return false;
   // The picture the user attached is rendered in the conversation as well, and
   // its alt says so. Handing it back is the reference image coming out as the
   // result (job 02c2fa8e036a), so it is never a candidate.
   if (/附件|attachment/i.test(label)) return false;
   if (isChrome(img)) return false;
   if (isReplyDiagram(img)) return true;
   let width = Number(img.naturalWidth) || 0, height = Number(img.naturalHeight) || 0;
   // Offscreen lazy thumbnails may already have a URL and reserved dimensions.
   if ((!width || !height) && img.getAttribute('loading') === 'lazy' && externalPreview(img)) {
    const rect = img.getBoundingClientRect?.();
    width = Number(img.getAttribute('width')) || rect?.width || 0;
    height = Number(img.getAttribute('height')) || rect?.height || 0;
   }
   if (width >= 200 && height >= 200) return true;
   // A linked landscape thumbnail can be shorter than 200px at native size.
   return Math.max(width, height) >= 160 && Math.min(width, height) >= 90 && inReplyTurn(img)
    && !!img.closest('figure, [role="figure"], a, button, [role="button"]') && isWebPreview(img);
  };
  const replyImages = () => [...new Set(replyRoots.flatMap(root => Array.from(root.querySelectorAll?.('img') || [])))]
   .filter(img => (!userAnchor || after(img, userAnchor)) && looksGenerated(img) && !inUserTurn(img) && !insideUser(img));

  // Generated files can be anchors, or the new renderer's span[role=link]
  // without an href. Only raster files inside this reply are eligible.
  const referencedFiles = new Set();
  const rasterName = value => (String(value || '').match(/[^\s/\\<>:"?*|]+\.(?:gif|png|jpe?g|webp)\b/i) || [])[0];
  const fileInfo = (node, allowHistory = false) => {
   const historical = allowHistory === true, referenced = referencedFiles.has(node);
   if (!node || !visible(node) || insideUser(node)) return null;
   if (!inReplyTurn(node) && !referenced && !historical) return null;
   if (historical && !assistant.some(anchor => turn(anchor)?.contains?.(node))) return null;
   if (userAnchor && !after(node, userAnchor) && !referenced && !historical) return null;
   const tag = node.tagName, role = node.getAttribute?.('role');
   const label = String(node.getAttribute?.('aria-label') || '');
   const nativeReference = node.getAttribute?.('data-file-reference') === 'true' && role === 'button' && /预览|preview/i.test(label);
   if (tag !== 'A' && role !== 'link' && tag !== 'BUTTON' && !nativeReference) return null;
   if (tag === 'BUTTON' && !/预览|preview/i.test(label)) return null;
   const href = String(node.getAttribute?.('href') || '');
   const text = String(node.getAttribute?.('data-markdown-copy-text') || node.getAttribute?.('download') || node.textContent || label).trim();
   const name = rasterName(text) || rasterName(label);
   let url;
   try { url = new URL(href, location.href); } catch {}
   const rasterPath = url && /\.(gif|png|jpe?g|webp)$/i.test(url.pathname);
   const generated = href.startsWith('sandbox:/mnt/data/') || /^(?:blob:|data:image\/)/i.test(href)
    || (url?.origin === 'https://chatgpt.com' && /^\/backend-api\/(?:files|estuary|conversation)\//.test(url.pathname));
   // External links stay prose. This also prevents fetching model-supplied URLs
   // to local services or handing a remote page the user's ChatGPT credentials.
   if (href && !generated) return null;
   if (!name && !rasterPath) return null;
   let filename = name || decodeURIComponent(url.pathname.split('/').at(-1));
   // A prose link can say 下载file.gif without a space. Resolve that UI prefix
   // only against a unique preview in the same assistant turn; a real filename
   // beginning with 下载/Download keeps its exact preview match.
   if (tag !== 'BUTTON' && !node.getAttribute?.('download') && !rasterPath) {
    const names = Array.from(turn(node)?.querySelectorAll?.('button') || [])
     .filter(button => visible(button) && !insideUser(button) && /预览|preview/i.test(button.getAttribute('aria-label') || ''))
     .map(button => rasterName(button.getAttribute('download') || button.textContent || button.getAttribute('aria-label')));
    if (!names.includes(filename)) {
     const candidate = filename.replace(/^(?:下载|Download)\s*/i, '');
     if (candidate !== filename && names.filter(n => n === candidate).length === 1) filename = candidate;
    }
   }
   return { name: filename, href, key: (messageId(node, assistantId)) + '/' + filename };
  };
  // The live resource row has a transparent preview button and separate filename,
  // type and Download labels. Treat that entire row as one media item.
  const fileCard = node => String(node.getAttribute?.('class') || '').split(/\s+/).includes('group/resource-row')
   && Array.from(node.children || []).find(child => child.tagName === 'BUTTON' && fileInfo(child));
  const blockTags = new Set('P DIV SECTION ARTICLE FIGURE FIGCAPTION DL DT DD DETAILS SUMMARY ADDRESS HEADER FOOTER MAIN'.split(' '));
  const originalOnly = (kind, label = '') => '（' + kind + (label ? '：' + label : '') + '，可在 ChatGPT 原回复中查看。）';
  const mathText = node => {
   const math = node.tagName.toLowerCase() === 'math' ? node : node.querySelector('math');
   const tex = node.getAttribute('data-latex') || node.querySelector('annotation[encoding="application/x-tex" i]')?.textContent;
   const label = math?.getAttribute('alttext') || node.getAttribute('aria-label');
   if (!tex && label) return label;
   // MathML often has both a presentation tree and an annotation of that tree.
   const read = part => {
    if (part.nodeType === 3) return part.nodeValue;
    if (part.nodeType !== 1) return '';
    const tag = part.tagName.toLowerCase(), children = Array.from(part.children);
    if (tag === 'semantics') return children[0] ? read(children[0]) : '';
    if (tag === 'annotation' || tag === 'annotation-xml') return '';
    if (!['mfrac', 'msup', 'msub', 'msubsup', 'msqrt'].includes(tag)) return Array.from(part.childNodes).map(read).join('');
    const args = children.map(read);
    if (tag === 'mfrac' && args.length === 2) return '(' + args[0] + ')/(' + args[1] + ')';
    if (tag === 'msup' && args.length === 2) return args[0] + '^{' + args[1] + '}';
    if (tag === 'msub' && args.length === 2) return args[0] + '_{' + args[1] + '}';
    if (tag === 'msubsup' && args.length === 3) return args[0] + '_{' + args[1] + '}^{' + args[2] + '}';
    if (tag === 'msqrt') return '√(' + args.join('') + ')';
    return args.join('');
   };
   const expression = (tex || (math ? read(math) : node.innerText) || '').trim();
   if (!expression) return originalOnly('数学公式');
   const block = math?.getAttribute('display') === 'block' || node.closest('[class~="katex-display"]');
   return block ? '\\[' + expression + '\\]' : '\\(' + expression + '\\)';
  };
  const checksum = value => { let hash = 0; for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) | 0; return hash; };
  const canvasAssets = new Map();
  // During polling a thumbnail detects changing chart pixels. Commit a fingerprint
  // of the full PNG at read time and verify it before returning that asset.
  const canvasAsset = (node, index) => {
   if (!node.width || !node.height || !visible(node)) return null;
   const forUpload = operation === 'image' && index === (Number(job.imageIndex) || 0);
   const longest = operation === 'read' || forUpload ? 1600 : 32;
   const scale = Math.min(1, longest / Math.max(node.width, node.height));
   const copy = document.createElement('canvas');
   copy.width = Math.max(1, Math.round(node.width * scale)); copy.height = Math.max(1, Math.round(node.height * scale));
   try {
    copy.getContext('2d').drawImage(node, 0, 0, copy.width, copy.height);
    const url = copy.toDataURL('image/png');
    if (!url.startsWith('data:image/png;base64,')) return null;
    return { key: 'canvas/' + messageId(node) + '/' + node.width + 'x' + node.height + '/' + checksum(url), base64: forUpload ? url.slice(22) : undefined };
   } catch { return null; } // Cross-origin canvas charts still have an accessible description.
  };
  const inlineSvgAssets = new Map();
  const prepareInlineSvg = async node => {
   if (!node.closest('figure, [data-d-component="svg"]') && node.getAttribute('role') !== 'img' && !node.querySelector('text')) return;
   if (!visible(node) || insideUser(node) || (userAnchor && !after(node, userAnchor))
    || node.closest('button, [role="button"], form, nav, aside, pre, code, math, [class~="katex"], [data-markdown-copy="exclude"]')) return;
   const bounds = node.getBoundingClientRect?.();
   if (!bounds || Math.min(bounds.width, bounds.height) < 24 || !node.cloneNode) return;
   // Keep external resources and HTML embeds in their original viewer.
   if (node.querySelector('script, foreignObject, image, iframe, animate, animateTransform, set')
    || Array.from(node.querySelectorAll('use')).some(use => !(use.getAttribute('href') || use.getAttribute('xlink:href') || '').startsWith('#'))) return;
   const markup = node.outerHTML;
   if (markup.length > 512 * 1024) return;
   const key = 'svg/' + checksum(markup);
   if (operation === 'image' && Array.isArray(job.reply?.assetKeys)) {
    const saved = job.reply.assetKeys.find(value => value.startsWith(key + '/'));
    if (!saved) return;
    if (!job.reply.assetKeys[Number(job.imageIndex) || 0]?.startsWith(key + '/')) { inlineSvgAssets.set(node, { key: saved }); return; }
   }
   if (!['read', 'image'].includes(operation)) { inlineSvgAssets.set(node, { key }); return; }
   try {
    const scale = 1600 / Math.max(bounds.width, bounds.height);
    const width = Math.max(1, Math.round(bounds.width * scale)), height = Math.max(1, Math.round(bounds.height * scale));
    const clone = node.cloneNode(true);
    const elements = [node, ...node.querySelectorAll('*')], copies = [clone, ...clone.querySelectorAll('*')];
    if (elements.length > 3000) return;
    // The detached SVG loses the page stylesheet. Bake its computed paint and
    // typography into the copy, keeping local gradient and marker references.
    const properties = ['color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin',
     'opacity', 'font-family', 'font-size', 'font-style', 'font-weight', 'text-anchor', 'dominant-baseline', 'stop-color', 'stop-opacity', 'display', 'visibility'];
    elements.forEach((el, i) => {
     const style = getComputedStyle(el);
     for (const prop of properties) copies[i].style.setProperty(prop, style.getPropertyValue(prop));
    });
    if (!clone.hasAttribute('viewBox')) clone.setAttribute('viewBox', '0 0 ' + bounds.width + ' ' + bounds.height);
    clone.style.setProperty('width', width + 'px'); clone.style.setProperty('height', height + 'px');
    clone.setAttribute('width', String(width)); clone.setAttribute('height', String(height));
    const xml = new XMLSerializer().serializeToString(clone), image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(image, 0, 0, width, height);
    const url = canvas.toDataURL('image/png');
    if (url.startsWith('data:image/png;base64,')) inlineSvgAssets.set(node, { key: key + '/' + checksum(url), base64: operation === 'image' ? url.slice(22) : undefined });
   } catch { /* The visible title, description and labels are serialized below. */ }
  };

  // DOM → ordered segments. Images appear in document order, which is the order
  // they are read in and therefore the order they must be sent back to QQ in.
  const serializeReply = () => {
   const segments = [], images = [], fileKeys = new Set(), collections = new Set(), webImages = new Set();
   const webImageNotice = '（网页参考配图可在 ChatGPT 原回复中查看。）';
   let omittedPreview = false;
   const pushFile = (node, info) => {
    if (!fileKeys.has(info.key)) {
     fileKeys.add(info.key); segments.push({ type: 'image', asset: images.length }); images.push(node);
    }
   };
   const pushImage = (img, member = false) => {
    const collection = !member && collectionFor(img);
    if (collection) {
     if (collections.has(collection)) return;
     collections.add(collection);
     const sources = new Set();
     for (const { image } of collection.members) {
      const key = source(image); if (!key || sources.has(key)) continue;
      sources.add(key); pushImage(image, true);
     }
     return;
    }
    if ((userAnchor && !after(img, userAnchor)) || !looksGenerated(img) || inUserTurn(img) || insideUser(img) || images.includes(img)) return;
    if (externalPreview(img)) {
     const url = source(img);
     if (!visible(img) || webImages.has(url)) return;
     if (webImages.size >= 10 || url.length > 8192) { omittedPreview = true; return; }
     webImages.add(url);
     flush(); segments.push({ type: 'web-image', url }); return;
    }
    flush(); segments.push({ type: 'image', asset: images.length, mime: 'image/png', ...(isWebPreview(img) ? { webReference: true } : {}) });
    images.push(img);
   };
   const pushCode = (pre, owner = pre.closest?.('[data-markdown-copy="code-block"]')) => {
    const code = pre.querySelector?.('code') || pre;
    let language = (/language-([\w+#.-]+)/.exec(String(code.getAttribute?.('class') || '')) || [])[1]
     || code.getAttribute?.('data-language') || pre.getAttribute?.('data-language') || '';
    if (!language && owner) {
     const header = owner.querySelector?.('[data-markdown-copy="exclude"]');
     language = Array.from(header?.children || []).filter(node => node.tagName !== 'SVG' && node.tagName !== 'BUTTON' && !node.querySelector?.('button'))
      .map(node => String(node.textContent || '').trim()).find(text => /^[\w+#.-]{1,32}$/.test(text))?.toLowerCase() || '';
    }
    const text = String(code.innerText || code.textContent || '').replace(/\n+$/, '');
    if (text.trim()) segments.push({ type: 'code', language, text });
   };
   let text = '';
   const flush = () => { if (text.trim()) segments.push({ type: 'text', text: text.trim() }); text = ''; };
   const children = node => { for (const child of node.childNodes) visit(child); };
   // Capture the contents of a cell or list item without losing the indices of
   // media shared with the rest of the reply.
   const collect = node => {
    const previous = text, start = segments.length; text = ''; children(node); flush();
    text = previous; return segments.splice(start);
   };
   const list = listNode => {
    const items = Array.from(listNode.children).filter(item => item.tagName === 'LI' && visible(item));
    const reversed = listNode.getAttribute('reversed') !== null;
    let index = Number(listNode.getAttribute('start') ?? (reversed ? items.length : 1));
    for (const item of items) {
     if (item.getAttribute('value') !== null) index = Number(item.getAttribute('value'));
     const marker = listNode.tagName === 'OL' ? index + '. ' : '- '; index += reversed ? -1 : 1;
     const parts = collect(item);
     if (!parts.length) continue;
     for (const [i, part] of parts.entries()) {
      if (part.type === 'text') segments.push({ ...part, text: (i ? '  ' : marker) + part.text.replace(/\n/g, '\n  ') });
      else segments.push(part);
     }
    }
   };
   const table = node => {
    const caption = Array.from(node.children).find(child => child.tagName === 'CAPTION');
    if (caption && visible(caption)) { children(caption); flush(); }
    const rows = Array.from(node.querySelectorAll('tr')).filter(row => row.closest('table') === node && visible(row));
    for (const [index, row] of rows.entries()) {
     const cells = Array.from(row.children).filter(cell => ['TH', 'TD'].includes(cell.tagName) && visible(cell));
     text += '| ';
     for (const [i, cell] of cells.entries()) {
      for (const [j, part] of collect(cell).entries()) {
       if (part.type === 'text') text += (j ? ' ' : '') + part.text.replace(/\n/g, ' ').replace(/\|/g, '\\|');
       else { flush(); segments.push(part); }
      }
      text += i === cells.length - 1 ? ' |\n' : ' | ';
     }
     if (index === 0 && cells.some(cell => cell.tagName === 'TH')) text += '| ' + cells.map(() => '---').join(' | ') + ' |\n';
    }
    flush();
   };
   const fileNotes = new Set();
   const noteFile = name => {
    name = (name || '生成文件').trim().replace(/^打开 (.+) 的预览$/, '$1').replace(/^(?:open )?preview(?: of| for)? (.+)$/i, '$1');
    if (/^(?:data|blob|https?):/i.test(name)) name = '生成文件';
    if (fileNotes.has(name)) return;
    fileNotes.add(name); flush(); segments.push({ type: 'text', text: originalOnly('附件', name) });
   };
   const link = node => {
    const raw = node.getAttribute('href') || '';
    let url; try { if (raw) url = new URL(raw, location.href); } catch {}
    if (raw && (/^(sandbox:|blob:|data:)/i.test(raw) || url?.origin === 'https://chatgpt.com' && /^\/backend-api\//.test(url.pathname))) {
     let filename = '';
     if (raw.startsWith('sandbox:/mnt/data/')) {
      try { filename = decodeURIComponent(url.pathname.split('/').at(-1)); } catch {}
     }
     const name = node.getAttribute('download') || filename || node.textContent.trim() || '生成文件';
     noteFile(name); return;
    }
    children(node);
    const label = node.textContent.trim();
    if (!label) text += node.getAttribute('aria-label') || node.getAttribute('title') || '';
    const imageLink = !label && Array.from(node.querySelectorAll('img')).some(img => source(img) === url?.href && isWebPreview(img));
    if (url && !raw.startsWith('#') && ['https:', 'http:', 'mailto:'].includes(url.protocol) && !url.username && !url.password && url.href !== label && !imageLink)
     text += ' (' + url.href + ')';
   };
   const visit = node => {
    if (node.nodeType === 3) { text += node.nodeValue; return; }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toUpperCase(), role = node.getAttribute('role'), component = node.getAttribute('data-d-component') || '';
    if (userAnchor && endsBefore(node, userAnchor)) return;
    if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'NAV', 'ASIDE', 'FORM'].includes(tag)
     || node.getAttribute('hidden') !== null || node.getAttribute('inert') !== null || node.getAttribute('aria-hidden') === 'true'
     || node.getAttribute('data-user-message-bubble') !== null || node.getAttribute('data-message-author-role') === 'user'
     || node.getAttribute('data-markdown-copy') === 'exclude' || role === 'toolbar' || role === 'menu' || role === 'progressbar'
     || node.getAttribute('data-loading-indicator') !== null
     || (/^H[1-6]$/.test(tag) && (node.getAttribute('data-conversation-role') || node.getAttribute('data-message-author-role')))) return;
    if (typeof getComputedStyle === 'function') {
     const style = getComputedStyle(node);
     if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return;
    }
    const card = fileCard(node);
    if (card) { flush(); pushFile(card, fileInfo(card)); return; }
    if (['A', 'BUTTON'].includes(tag) || role === 'link' || node.getAttribute('data-file-reference') === 'true') {
     const file = fileInfo(node); if (file) { flush(); pushFile(node, file); return; }
    }
    if (node.getAttribute('data-markdown-copy') === 'code-block' || tag === 'PRE') {
     const pre = tag === 'PRE' ? node : node.querySelector('pre');
     if (pre) { flush(); pushCode(pre, tag === 'PRE' ? undefined : node); return; }
    }
    if (tag === 'IMG') {
     const previous = images.length; pushImage(node);
     if (images.length === previous && node.closest('figure, [role="figure"]') && !externalPreview(node)) {
      const alt = node.getAttribute('alt');
      if (alt && !/avatar|profile|icon|emoji|附件|attachment|头像/i.test(alt) && !node.closest('button, [role="button"]')) text += originalOnly('配图', alt);
     }
     return;
    }
    const label = node.getAttribute('aria-label') || node.getAttribute('title') || '';
    if (node.getAttribute('data-file-reference') === 'true' || String(node.getAttribute('class') || '').split(/\s+/).includes('group/resource-row')
     || tag === 'BUTTON' && /预览|preview/i.test(label) && /\.[a-z0-9]{1,9}\b/i.test(label)) {
     const preview = node.querySelector('button[aria-label]');
     const name = node.getAttribute('data-markdown-copy-text') || node.getAttribute('download')
      || preview?.getAttribute('download') || preview?.getAttribute('aria-label') || label || node.textContent;
     noteFile(name); return;
    }
    if (tag === 'MATH' || tag === 'MJX-CONTAINER' || node.getAttribute('data-latex') || /(?:^|\s)katex(?:-display)?(?:\s|$)/.test(node.getAttribute('class') || '')) {
     text += mathText(node); return;
    }
    if (tag === 'A' || role === 'link') { link(node); return; }
    if (tag === 'BUTTON' || role === 'button') {
     const citation = /citation|source[-_]?pill/i.test([component, node.getAttribute('data-testid'), node.getAttribute('data-type'), node.getAttribute('class')].join(' '));
     if (citation) {
      const anchor = node.querySelector('a[href]');
      if (anchor) link(anchor); else text += '〔' + (label || node.innerText.trim() || '来源') + '〕';
     } else {
      const previous = images.length;
      for (const img of node.querySelectorAll('img')) visit(img);
      if (images.length === previous && /artifact|open[-_]?canvas|widget|writing[-_]?block/i.test(component + ' ' + node.getAttribute('data-testid')))
       text += originalOnly('网页组件', label || node.innerText.trim());
     }
     return;
    }
    if (tag === 'INPUT' && node.getAttribute('type') === 'checkbox') {
     text += (node.checked ?? (node.getAttribute('checked') !== null)) ? '[x] ' : '[ ] '; return;
    }
    if (tag === 'DETAILS' && node.getAttribute('open') === null) {
     const summary = Array.from(node.children).find(item => item.tagName === 'SUMMARY');
     flush(); if (summary) children(summary); text += originalOnly('折叠内容'); flush(); return;
    }
    if (tag === 'BR') { text += '\n'; return; }
    if (tag === 'CODE') { text += '`' + node.textContent + '`'; return; }
    if (tag === 'HR') { flush(); segments.push({ type: 'text', text: '---' }); return; }
    if (tag === 'UL' || tag === 'OL') { flush(); list(node); return; }
    if (tag === 'TABLE') { flush(); table(node); return; }
    if (tag === 'BLOCKQUOTE' || /^H[1-6]$/.test(tag)) {
     flush();
     for (const part of collect(node)) {
      if (part.type === 'text') part.text = tag === 'BLOCKQUOTE' ? part.text.split('\n').map(line => '> ' + line).join('\n') : '#'.repeat(Number(tag[1])) + ' ' + part.text;
      segments.push(part);
     }
     return;
    }
    if (tag === 'SVG') {
     if (inlineSvgAssets.has(node)) {
      flush(); segments.push({ type: 'image', asset: images.length, mime: 'image/png' }); images.push(node); return;
     }
     const labels = Array.from(node.querySelectorAll('title, desc, text'), item => item.textContent.trim()).filter(Boolean);
     if (role === 'img' || component === 'svg' || labels.length || node.closest('figure')) {
      text += originalOnly('矢量图', [...new Set([label, ...labels].filter(Boolean))].join(' · '));
     }
     return;
    }
    if (tag === 'CANVAS' && !node.closest('button, [role="button"]')) {
     const asset = canvasAsset(node, images.length);
     if (asset) {
      canvasAssets.set(node, asset); flush();
      segments.push({ type: 'image', asset: images.length, mime: 'image/png' }); images.push(node);
      if (label) text += label;
      return;
     }
    }
    const kind = { IFRAME: '交互内容', OBJECT: '嵌入内容', EMBED: '嵌入内容', AUDIO: '音频', VIDEO: '视频', CANVAS: '图表' }[tag];
    if (kind) {
     if (visible(node)) text += originalOnly(kind, label || node.innerText?.trim());
     return;
    }
    const marker = { STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~', SUP: '^', SUB: '_' }[tag];
    if (marker && node.textContent.trim() && !node.closest('h1, h2, h3, h4, h5, h6')) {
     for (const part of collect(node)) {
      if (part.type === 'text') text += tag === 'SUP' || tag === 'SUB' ? marker + '{' + part.text + '}' : marker + part.text + marker;
      else { flush(); segments.push(part); }
     }
     return;
    }
    const block = blockTags.has(tag);
    if (block) flush();
    const start = segments.length, length = text.length;
    children(node);
    const widget = role === 'img' || (label && ['region', 'application'].includes(role)) || tag.includes('-') || node.shadowRoot || component && !/^(?:box|text|caption|icon|spacer|divider|separator|badge|title|row|column|stack|skeleton|spinner)$/.test(component);
    if (widget && start === segments.length && !text.slice(length).trim() && visible(node)) {
     text += originalOnly(role === 'img' ? '图片' : '网页组件', label);
    }
    if (block) flush();
   };
   for (const root of replyRoots) {
    if (!insideUser(root) && !root.closest('nav, aside, form, [hidden], [aria-hidden="true"], [inert]')) visit(root);
    flush();
   }
   // A follow-up can return only a sandbox path to an already generated file.
   // Resolve that explicit reference against assistant file controls in this
   // conversation, never arbitrary historical images or local filesystem paths.
   for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.type !== 'text') continue;
    const match = /^(?:sandbox:)?\/mnt\/data\/([^/\\\r\n]+\.(?:gif|png|jpe?g|webp))$/i.exec(segment.text.trim());
    if (!match) continue;
    const historyMatches = new Map(), currentMatches = new Map();
    for (const node of Array.from(document.querySelectorAll('a, [role="link"], button, [data-file-reference="true"]'))) {
     const info = fileInfo(node, true);
     if (!info || info.name !== match[1]) continue;
     const matches = inReplyTurn(node) ? currentMatches : historyMatches;
     const existing = matches.get(info.key);
     if (!existing || node.tagName === 'BUTTON') matches.set(info.key, node);
    }
    const matches = currentMatches.size ? currentMatches : historyMatches;
    if (matches.size !== 1) throw Error(matches.size ? '回复文件存在同名版本，无法确定本轮引用，请要求 ChatGPT 重新提供文件附件' :
     '网页仅回复文件路径，未找到对应的文件附件，请要求 ChatGPT 重新提供下载链接或文件卡片');
    const node = [...matches.values()][0]; referencedFiles.add(node);
    const key = fileInfo(node).key;
    let asset = images.findIndex(image => fileInfo(image)?.key === key);
    if (asset >= 0 && segments.some(s => s.type === 'image' && s.asset === asset)) { segments.splice(i--, 1); continue; }
    if (asset < 0) { asset = images.length; images.push(node); }
    segments[i] = { type: 'image', asset };
   }
   if (omittedPreview) segments.push({ type: 'text', text: webImageNotice });
   // Carry the fallback as an ordinary text segment so older bridges can still
   // deliver the reply. Keep the source URL out of the text displayed in QQ.
   return { segments: segments.map(part => part.type === 'web-image'
    ? { type: 'text', text: webImageNotice, webImageUrl: part.url } : part), images, webImages };
  };

  // 完成判定必须看**读出来的内容**，而不是整个轮次的文本：空轮次里也有
  // 「ChatGPT 说：」这类无障碍标题，把它当成回复就会在图片还没渲染出来时提前收工，
  // 而收工之后扩展会关掉标签页 —— 等于把还在生成的图一起关掉。
  // Skip expensive inline SVG rasterization and reply serialization during
  // pre-submit phases, and defer full serialization/SVG rasterization while streaming.
  const preSubmit = ['opening', 'attaching', 'filling', 'filled'].includes(job.phase);
  const streamingInspect = operation === 'inspect' && !preSubmit && !!stop;
  const needsReply = ['read', 'image', 'probe'].includes(operation) || (operation === 'inspect' && !preSubmit && !stop);
  const needsSvgRaster = needsReply;
  if (needsSvgRaster) {
   for (const root of replyRoots) {
    for (const svg of root.querySelectorAll('svg')) await prepareInlineSvg(svg);
   }
  }
  if (operation === 'read' || operation === 'image') {
   // A chart decode can yield while the page navigates or replaces this turn.
   const latest = roles('user').at(-1);
   if ((latest !== userAnchor && (!userId || messageId(latest) !== userId)) || (threadId && location.pathname !== '/c/' + threadId))
    throw Error('网页会话或用户轮次已变化，未读取不属于本任务的回复');
   if (replyRoots.some(root => root.isConnected === false)) {
    if (operation === 'read') return { pending: true };
    throw Error('回复文件发生变化，请重新读取本轮回复');
   }
  }
  const { segments, images, webImages } = needsReply
   ? serializeReply()
   : streamingInspect
    ? { segments: [], images: replyImages(), webImages: [] }
    : { segments: [], images: [], webImages: [] };
  const answerText = needsReply
   ? segments.filter(segment => segment.type !== 'image').map(segment => segment.text).join('\n')
   : streamingInspect
    ? replyRoots.flatMap(root => Array.from(root.childNodes || []).filter(child =>
       child.nodeType === 3 || (child.nodeType === 1 && !(/^H[1-6]$/.test(child.tagName)
        && (child.getAttribute('data-conversation-role') || child.getAttribute('data-message-author-role'))))
      )).map(node => node.nodeType === 3 ? node.nodeValue : node.innerText || '').join('')
    : '';
  const replyLength = answerText.replace(/\s+/g, '').length;
  const imageLoading = images.some(image => image.tagName === 'IMG' && (image.complete === false || !(Number(image.naturalWidth) > 0)));
  const mediaKey = node => inlineSvgAssets.get(node)?.key || canvasAssets.get(node)?.key || fileInfo(node)?.key || source(node);
  // 画廊已经出现但还没有可用图片，说明图正在画。
  const galleries = [...new Set(replyRoots.flatMap(root => [
   ...(root.getAttribute?.('data-testid')?.includes('generated-image-gallery') ? [root] : []),
   ...Array.from(root.querySelectorAll?.('[data-testid*="generated-image-gallery" i]') || []),
  ]))].filter(visible);
  const gallery = galleries.length > 0 || imageCollections.length > 0;
  const pendingGallery = imageCollections.some(pendingCollection) || galleries.some(root => !Array.from(root.querySelectorAll('img'))
   .some(img => img.complete !== false && (images.includes(img) || images.some(image => source(image) === source(img)))));
  // ChatGPT replaces a copy-reference placeholder with the real resource after
  // generation has stopped. Text on either side can already be stable; do not
  // commit that partial reply while its image/file is still mounting.
  const pendingMedia = imageCollections.some(pendingCollection) || replyRoots.some(root => Array.from(root.querySelectorAll?.(
   '[data-chatgpt-copy-reference] [data-loading-indicator], [data-markdown-copy="contents"] [data-loading-indicator], [data-file-reference="true"][aria-busy="true"]') || [])
   .some(node => visible(node) && !node.closest?.('pre, code')) || Array.from(root.querySelectorAll?.(
    '[data-chatgpt-copy-reference] img, [data-markdown-copy="contents"] img') || [])
    .some(node => visible(node) && (node.complete === false || !(Number(node.naturalWidth) > 0)) && !externalPreview(node)));
  // Read status widgets, never answer prose: a completed explanation of
  // "Generating" must not hold the reply for four minutes.
  const busyText = replyRoots.flatMap(root => Array.from(root.querySelectorAll?.('[role="status"], [role="progressbar"], [aria-busy="true"], [data-testid*="thinking" i], [data-testid*="loading" i]') || []))
   .filter(node => visible(node) && !node.closest?.('.markdown, pre, code'))
   .map(node => String(node.innerText || '').trim()).filter(text => text.length <= 120).join('\n');

  // 排查用：把一张图的祖先链记下来。只看 tag 名和 testid，
  // 一旦某张图被判掉，就能直接看出是哪一层祖先触发的规则。
  const ancestorChain = img => {
   const out = [];
   let node = img?.parentElement, depth = 0;
   while (node && depth < 14) {
    const testid = node.getAttribute?.('data-testid');
    const role = node.getAttribute?.('data-conversation-role') || node.getAttribute?.('data-message-author-role');
    out.push(String(node.tagName || '').toLowerCase() + (testid ? '[' + String(testid).slice(0, 40) + ']' : '') + (role ? '@' + role : ''));
    node = node.parentElement; depth++;
   }
   return out.join(' < ');
  };
  const probeDom = () => ({
   workerVersion: job.workerVersion || 'unknown', stopping: !!stop, replyLength, readableImages: images.length, pendingMedia,
   turnFocusAt: job.turnFocusAt || null, historyRevealAt: job.historyRevealAt || null, submissionRevealAt: job.submissionRevealAt || null,
   wasMinimized: !!job.resourceWindowFocus?.minimized,
   turns: document.querySelectorAll('[data-testid^="conversation-turn"]').length,
   userNodes: user.length, assistantAnchor: !!lastAssistant, main: !!conversationArea,
   userId, baselineUserId: job.userId || '', submitted, submittedConfirmed: !!job.submittedConfirmed, userChanged,
   baselineUsers: job.userBaseline, baselineAssistants: job.baseline, assistantId, baselineAssistantId: job.assistantId || '',
   replyRoots: replyRoots.map(root => ({ tag: root.tagName, id: messageId(root), key: root.getAttribute?.('data-content-search-unit-key'),
    images: root.querySelectorAll?.('img').length || 0, chars: String(root.innerText || '').length })),
   imageCollections: imageCollections.map(collection => ({ count: collection.members.length, pending: pendingCollection(collection),
    members: collection.members.map(item => ({ index: item.index, width: Number(item.image?.naturalWidth) || 0,
     height: Number(item.image?.naturalHeight) || 0, complete: item.image?.complete !== false })) })),
   roleNodes: Array.from(document.querySelectorAll('[data-message-author-role],[data-conversation-role]')).slice(0, 20)
    .map(el => el.tagName.toLowerCase() + '@' + (el.getAttribute('data-message-author-role') || el.getAttribute('data-conversation-role') || '')),
   images: Array.from(document.querySelectorAll('img')).slice(0, 20).map(img => ({
    src: source(img).replace(/^([a-z]+:)[\s\S]*/i, '$1').slice(0, 12),
    alt: String(img.getAttribute?.('alt') || '').slice(0, 40),
    testid: String(img.getAttribute?.('data-testid') || '').slice(0, 40),
    w: Number(img.naturalWidth) || 0, h: Number(img.naturalHeight) || 0, complete: img.complete !== false,
    inUser: insideUser(img), inUserTurn: inUserTurn(img), inReplyTurn: inReplyTurn(img),
    chrome: isChrome(img), chromeReason: chromeReason(img), gallery: !!img.closest?.('[data-testid*="generated-image" i]'),
    picked: images.includes(img), candidate: replyImages().includes(img), ancestors: ancestorChain(img) })),
   assistantHtml: String(lastAssistant?.outerHTML || '').slice(0, 2500) });

  const { canRevealLatest } = revealControls();
  const unreadableHistory = !user.length && !!conversationArea?.querySelector?.('[data-conversation-role="user"], [data-message-author-role="user"], [data-turn-key], [data-user-message-bubble]');
  const snapshot = { url: location.href, threadId, visibility: document.visibilityState, unreadableHistory, canRevealLatest, users: user.length, assistants: assistant.length, submitted,
   textMatched, userText, userId, userChanged, replyBlocks: replyRoots.length, replyBounded: !!userAnchor,
   editor: !!editor, editorAmbiguous: candidates.length > 1, editorSelection: best, unknownDrafts, recoverySafe, stopping: !!stop, images: images.length, imageLoading, gallery, pendingGallery, pendingMedia, attachments: attachments.length, uploading,
   replyLength, assistantId, replySignature: streamingInspect ? '' : checksum(answerText) + '/' + replyLength + '/' + images.length + '/' + checksum([...images.map(mediaKey), ...webImages].join('|')),
   busyText,
   product,
   login: !editor && !!byLabel(['登录', 'Log in', 'Sign in']),
   challenge: challenged() };

  if (operation === 'probe') return { ...probeDom(), phase: job.phase, users: user.length, userBaseline: job.userBaseline,
   unreadableHistory, canRevealLatest,
   recoveryCount: job.recoveryCount || 0, openingStartedAt: job.openingStartedAt || job.openedAt, threadId, expectedThreadId: job.threadId || '',
   attachments: attachments.length, expectedAttachments: job.images?.length || 0, uploading,
   editorPresent: !!editor, editorChars: String(editor?.innerText || '').length,
   editorCandidates: allEditors.slice(0, 20).map(node => ({ id: node.getAttribute('id'), role: node.getAttribute('role'),
    chars: String(node.innerText || '').length, excluded: exclusion(node), selected: node === editor, score: exclusion(node) ? -1 : score(node),
    ancestors: ancestorChain(node), testid: node.getAttribute('data-testid'), label: node.getAttribute('aria-label') })),
   composerTag: composer?.tagName || null, sendCandidates: sendButtons.length,
   reasoningEffort: job.reasoningEffort || 'default', reasoningAttempts: job.reasoningAttempts || 0,
   observedMode: product,
   skillRequested: job.skill?.name || null, skillAttempts: job.skillAttempts || 0,
   documentFocused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
   visibility: document.visibilityState || null, skillQueryWritten: !!job.skillQueryWritten,
   skillInputMethod: job.skillInputMethod || null,
   composerBusy: composerBusy.map(node => ({ tag: node.tagName, role: node.getAttribute('role'), label: node.getAttribute('aria-label') })).slice(0, 8),
   skillSelected: selectedSkill() ? { name: selectedSkill().name, id: selectedSkill().id } : null,
   skillCandidates: Array.from(document.querySelectorAll('[data-mention-section-id="skills"] button, [data-mention-section-id="exact-matches"] button')).filter(visible)
    .slice(0, 12).map(node => normalized(node.innerText).slice(0, 180)),
   // Capture only page controls, not labels from replies or conversation titles.
   // The old send/upload-only probe could not explain model-picker failures.
   reasoningControls: buttons().filter(b => !b.closest?.(historySelector + ', nav, aside')
    && (b.getAttribute('aria-haspopup') || b.getAttribute('aria-expanded') !== null
     || b.getAttribute('data-codex-intelligence-trigger') !== null
     || b.getAttribute('data-composer-navigation-target') === 'reasoning'
     || /model|模型|reasoning|推理|thinking|思考/i.test(b.getAttribute('aria-label') || '')))
    .slice(0, 30).map(b => ({ label: (b.getAttribute('aria-label') || b.innerText.trim()).slice(0, 160),
     id: b.getAttribute('id'), testid: b.getAttribute('data-testid'), visible: visible(b), disabled: !!b.disabled,
     expanded: b.getAttribute('aria-expanded'), controls: b.getAttribute('aria-controls'),
     intelligenceTrigger: b.getAttribute('data-codex-intelligence-trigger'),
     navigationTarget: b.getAttribute('data-composer-navigation-target') })),
   draftMatched: !!editor && [job.draft, ...(job.drafts || [])].some(text => text && normalize(text) === normalize(editor.innerText)),
   fileInputs: Array.from(document.querySelectorAll('input[type="file"]')).map(input => ({ accept: input.getAttribute('accept'), disabled: !!input.disabled })),
   buttons: buttons().map(b => ({ label: b.getAttribute('aria-label') || b.innerText.trim(), disabled: !!b.disabled })).filter(b => /send|发送|upload|上传/i.test(b.label)).slice(0, 10) };

  if (operation === 'inspect') {
   // Ground truth for the next failure: when nothing readable shows up, keep the
   // page structure so the selectors can be corrected without guessing.
   if (!replyLength && !images.length && job.sentAt && Date.now() - job.sentAt > 90000) snapshot.probe = probeDom();
   return snapshot;
  }
  if (operation === 'read') {
   if (pendingMedia || imageLoading) return { pending: true };
   const requiresPreview = images.some(node => { const file = fileInfo(node); return file && (!file.href || file.href.startsWith('sandbox:')); });
   return { threadId, segments, imageCount: images.length, requiresPreview, assetKeys: images.map(mediaKey), probe: probeDom() };
  }
  if (operation === 'image') {
   const index = Number(job.imageIndex) || 0;
   const img = images[index];
   if (!img) throw Error('回复中的图片不存在');
   if (job.reply?.assetKeys && job.reply.assetKeys[index] !== mediaKey(img)) throw Error('回复文件发生变化，未回传其他文件');
   const chart = inlineSvgAssets.get(img) || canvasAssets.get(img); if (chart) return { mime: 'image/png', base64: chart.base64 };
   const limit = 20 * 1024 * 1024;
   const readImage = async url => {
    let target; try { target = new URL(url, location.href); } catch { throw Error('回复文件地址无效'); }
    if (!['https:', 'blob:', 'data:'].includes(target.protocol)
     || (target.protocol === 'https:' && target.origin !== 'https://chatgpt.com')
     || (target.protocol === 'blob:' && !url.startsWith('blob:https://chatgpt.com/'))
     || (target.protocol === 'data:' && !/^data:image\//i.test(url))) throw Error('回复文件地址不受支持');
    const response = await fetch(target.href, { credentials: target.origin === 'https://chatgpt.com' ? 'same-origin' : 'omit', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error('回复文件下载失败（HTTP ' + response.status + '）');
    if (Number(response.headers?.get('Content-Length')) > limit) throw Error('回复文件超过 20 MB 上限');
    const chunks = []; let size = 0;
    if (response.body?.getReader) {
     const reader = response.body.getReader();
     try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) throw Error('回复文件超过 20 MB 上限'); chunks.push(value); } }
     finally { await reader.cancel().catch(() => {}); }
    } else { const value = new Uint8Array(await response.arrayBuffer()); size = value.length; chunks.push(value); }
    if (size < 32 || size > limit) throw Error('回复文件大小异常');
    const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const head = String.fromCharCode(...bytes.subarray(0, 12));
    const mime = /^GIF8[79]a/.test(head) ? 'image/gif' : bytes[0] === 0x89 && head.slice(1, 4) === 'PNG' ? 'image/png' :
     bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP' ? 'image/webp' : '';
    if (!mime) throw Error('回复文件不是有效的 GIF、PNG、JPEG 或 WebP 图片');
    let binary = ''; for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(binary), mime };
   };
   const file = fileInfo(img);
   if (file) {
    // New file controls open the site's own viewer, whose img carries the raw
    // data/blob bytes. Do not flatten an animation through canvas.
    if (file.href && !file.href.startsWith('sandbox:')) return await readImage(file.href);
    if (document.visibilityState === 'hidden') return previewHidden;
    const previews = () => Array.from(document.querySelectorAll('img[alt="图片预览"], img[alt="Image preview"]')).filter(visible);
    if (previews().length) throw Error('网页已有文件预览，未读取不属于本任务的文件');
    const previewButton = replyRoots.flatMap(root => Array.from(root.querySelectorAll('button')))
     .find(node => fileInfo(node)?.key === file.key);
    (previewButton || img).click();
    const started = Date.now(); let preview;
    try {
     while (Date.now() - started < 15000) {
      if (document.visibilityState === 'hidden') return previewHidden;
      preview = previews().find(node => node.complete !== false && node.naturalWidth > 0 && source(node));
      if (preview) break;
      await new Promise(resolve => setTimeout(resolve, 200));
     }
     if (document.visibilityState === 'hidden') return previewHidden;
     if (!preview) throw Error('回复文件预览未加载，无法读取原始文件');
     const latest = roles('user').at(-1);
     if (latest !== userAnchor && (!userId || messageId(latest) !== userId)) throw Error('网页出现其他用户轮次，未读取不属于本任务的文件');
     return await readImage(source(preview));
    } finally {
     const close = buttons().find(node => visible(node) && ['关闭查看器', 'Close viewer'].includes(node.getAttribute('aria-label')));
     if (close) {
      close.click();
      const closedAt = Date.now();
      while (previews().length && Date.now() - closedAt < 2000) await new Promise(resolve => setTimeout(resolve, 100));
     }
    }
   }
   let width = img.naturalWidth, height = img.naturalHeight;
   if (isReplyDiagram(img)) {
    if (!img.complete || !width || !height) throw Error('回复中的示意图尚未加载');
    const bounds = img.getBoundingClientRect();
    if (bounds.width > 0 && bounds.height > 0) { width = bounds.width; height = bounds.height; }
    // Render the vector at a readable chat-image size, independent of tab zoom.
    const scale = 1600 / Math.max(width, height);
    width = Math.max(1, Math.round(width * scale)); height = Math.max(1, Math.round(height * scale));
   } else {
    if (width * height > 32 * 1024 * 1024) throw Error('图片尺寸超过上限');
    const explicitGif = /(?:\.gif(?:[?#]|$)|^data:image\/gif[;,])/i.test(source(img));
    try { return await readImage(source(img)); }
    catch (err) {
     // Re-encode readable previews when their original bytes are unavailable.
     // Explicit GIFs and size-limit failures must not be flattened or bypassed.
     if (explicitGif || /20 MB|大小异常/.test(err.message)) throw err;
    }
   }
   const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
   canvas.getContext('2d').drawImage(img, 0, 0, width, height);
   try { return { mime: 'image/png', base64: canvas.toDataURL('image/png').split(',')[1] }; }
   catch (err) {
    if (err.name !== 'SecurityError') throw err;
    throw Error('ChatGPT 回复图片无法导出，网页跨域限制了图片读取，请在原会话下载');
   }
  }
  throw Error('unknown operation');
 } catch (err) { return { error: String(err.message || err) }; }
}

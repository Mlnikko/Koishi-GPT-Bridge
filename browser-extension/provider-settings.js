// Site-agnostic durable prepare / verify / readback state machine for web model
// and reasoning settings. Each provider supplies its own injected DOM step.
function createTaskSettings(label, page, store, { verifyStep = 'verify' } = {}) {
 const requested = current => !!(current.webModel || current.reasoningEffort);
 async function apply(current, verifyOnly = false) {
  if (!requested(current)) return true;
  if (verifyOnly && !current.settingsChecking) {
   current.settingsChecking = true;
   current.settingsStep = verifyStep;
   current.settingsAttempts = 0;
  }
  current.settingsAttempts = (current.settingsAttempts || 0) + 1;
  if (current.settingsAttempts > 20) throw Error(label + ' 网页模型或推理程度切换超时；本次未提交');
  await store(current, verifyOnly ? '正在确认 ' + label + ' 网页模型与推理程度' : '正在切换 ' + label + ' 网页模型与推理程度');
  const result = await page(current, 'settings');
  if (result.pageLoading) return false;
  if (result.next) {
   current.settingsStep = result.next;
   current.settingsChoice = result.choice;
   await store(current, '正在读回 ' + label + ' 网页选项');
   return false;
  }
  if (!result.applied || !result.selection
   || (current.reasoningEffort && result.selection.reasoning !== current.reasoningEffort)
   || (current.webModel && (!result.selection.model?.id || current.settingsChoice?.model?.id !== result.selection.model.id))) {
   throw Error(label + ' 网页模型或推理程度未经确认；本次未提交');
  }
  current.settingsSelection = result.selection;
  delete current.settingsStep;
  await store(current, label + ' 网页选项已确认');
  return true;
 }
 return { requested, apply };
}

import { h, ref, onMounted, onUnmounted, onActivated, onDeactivated, resolveComponent } from 'vue';
import { send } from '@koishijs/client';

const SetupPage = {
  setup() {
    const info = ref(null), error = ref(''), statusError = ref(''), loading = ref(false), downloading = ref(false), downloaded = ref(false), copied = ref(false);
    const exporting = ref(false), exported = ref(''), pathCopied = ref(false);
    const browser = ref(/\bEdg\//.test(navigator.userAgent || '') ? 'Edge' : 'Chrome');
    const extensionsAddress = () => browser.value === 'Edge' ? 'edge://extensions' : 'chrome://extensions';
    const desktop = !!window.__KOI_SHELL__?.agent;
    const reason = cause => {
      const detail = String(cause?.message || cause || '').split(/\r?\n/)[0].trim();
      return ({
        unauthorized: '需要管理员权限，请重新登录控制台后重试。',
        'not implemented': '安装接口未就绪，请重启 Koishi 并刷新页面后重试。',
        timeout: '控制台请求超时，请检查 Koishi 连接后重试。',
      })[detail] || detail || '发生未知错误，请重试。';
    };
    let timer;
    const refresh = async () => {
      if (loading.value) return;
      loading.value = true;
      try { info.value = await send('chatgpt-bridge/setup'); statusError.value = ''; }
      catch { statusError.value = '无法读取插件状态，请确认 Koishi AI Chat Bridge 已启用，并以管理员身份打开控制台。'; }
      finally { loading.value = false; }
    };
    const start = () => { refresh(); clearInterval(timer); timer = setInterval(refresh, 5000); };
    const stop = () => clearInterval(timer);
    onMounted(start); onActivated(start); onUnmounted(stop); onDeactivated(stop);
    const download = async () => {
      downloading.value = true; downloaded.value = false; error.value = '';
      let stage = '生成扩展 ZIP';
      try {
        const result = await send('chatgpt-bridge/download-extension');
        if (!result?.base64 || !result.filename) throw Error('控制台连接未就绪，请等待重新连接后重试。');
        stage = '保存扩展 ZIP';
        const bytes = Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
        const link = document.createElement('a');
        try {
          link.href = url; link.download = result.filename; document.body.appendChild(link); link.click();
          downloaded.value = true;
        } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
      } catch (cause) { error.value = `${stage}失败：${reason(cause)} 可改用“在本机生成扩展文件夹”，或在 Chrome / Edge 中打开控制台下载。`; }
      finally { downloading.value = false; }
    };
    const exportFolder = async () => {
      exporting.value = true; exported.value = ''; pathCopied.value = false; error.value = '';
      try {
        const result = await send('chatgpt-bridge/export-extension');
        if (!result?.outputDir) throw Error('控制台连接未就绪，请等待重新连接后重试。');
        exported.value = result.outputDir;
      } catch (cause) { error.value = `生成扩展文件夹失败：${reason(cause)}`; }
      finally { exporting.value = false; }
    };
    const copyPath = async () => {
      try { await navigator.clipboard.writeText(exported.value); pathCopied.value = true; }
      catch { error.value = '请手动复制下方扩展文件夹路径。'; }
    };
    const copyAddress = async () => {
      const address = extensionsAddress(), name = browser.value;
      try { await navigator.clipboard.writeText(address); copied.value = extensionsAddress() === address; }
      catch { error.value = `请手动复制 ${address} 并粘贴到 ${name} 地址栏。`; }
    };
    const button = (text, onClick, disabled = false, primary = false) => h('button', {
      type: 'button', class: ['el-button', primary && 'el-button--primary'], disabled, onClick,
      style: primary ? 'font: inherit; color: #fff;' : 'font: inherit;',
    }, text);
    const step = (number, title, children) => h('section', {
      style: 'padding: 20px 0; border-bottom: 1px solid var(--k-color-divider, #ddd);',
    }, [h('h2', { style: 'font-size: 18px; margin: 0 0 12px;' }, `${number}. ${title}`), ...children]);
    return () => h(resolveComponent('k-layout'), {}, {
      default: () => h('main', { style: 'max-width: 800px; padding: 28px 32px; margin: 0 auto; line-height: 1.8;' }, [
        h('h1', { style: 'font-size: 26px; margin: 0 0 8px;' }, 'Koishi AI Chat Bridge 安装向导'),
        h('p', '在运行 Koishi 的同一台电脑上，完成以下步骤即可使用 ChatGPT / Gemini / DeepSeek 网页模式。'),
        info.value && h('p', { role: 'status' }, `插件已启用 · 版本 ${info.value.version} · 浏览器扩展${info.value.browserOnline ? '已连接' : '待连接'}`),
        (error.value || statusError.value) && h('p', { role: 'alert', style: 'color: var(--el-color-danger, #c33);' }, error.value || statusError.value),
        step(1, '获取配套扩展', [
          h('p', '同一份扩展支持 Chrome / Edge 120+，会自动填写当前实例的桥接地址和配对信息。'),
          h('label', ['安装扩展的浏览器： ', h('select', {
            'aria-label': '安装扩展的浏览器', value: browser.value, style: 'font: inherit;',
            onChange: event => { browser.value = event.target.value === 'Edge' ? 'Edge' : 'Chrome'; copied.value = false; },
          }, ['Chrome', 'Edge'].map(name => h('option', { value: name }, name)))]),
          desktop && h('p', 'Koishi Desktop 内置窗口建议直接生成扩展文件夹，无需下载和解压。'),
          button(exporting.value ? '正在生成…' : '在本机生成扩展文件夹', exportFolder, exporting.value || downloading.value || !info.value, desktop),
          button(downloading.value ? '正在生成…' : '下载 Chrome / Edge 扩展 ZIP', download, downloading.value || exporting.value || !info.value, !desktop),
          downloaded.value && h('p', { role: 'status' }, '下载已开始。可在浏览器下载记录中选择“在文件夹中显示”找到 ZIP。'),
          h('p', '直接生成的文件夹位于运行 Koishi 的电脑上；远程访问控制台时，请在那台电脑上操作。'),
        ].filter(Boolean)),
        step(2, exported.value ? '使用已生成的文件夹' : '准备扩展文件夹', exported.value ? [
          h('p', { role: 'status' }, `扩展文件夹已生成，无需解压。请在 ${browser.value} 加载以下路径：`),
          h('p', { style: 'user-select: text; -webkit-user-select: text; overflow-wrap: anywhere;', class: 'k-text-selectable' }, [h('code', exported.value)]),
          button(pathCopied.value ? '路径已复制' : '复制文件夹路径', copyPath),
          h('p', '请保留此文件夹；更新插件后再次生成，再到所用浏览器的扩展管理页点击重新加载。'),
        ] : [
          h('p', '点击“在本机生成扩展文件夹”可直接获得加载路径。若下载了 ZIP，请先解压到方便保留的位置，例如“文档/Koishi AI Chat Bridge”。'),
          h('p', '加载的文件夹须直接包含 manifest.json。请保留此文件夹，浏览器后续会继续从这里加载扩展。'),
        ]),
        step(3, `在 ${browser.value} 中加载`, [
          h('p', [`在 ${browser.value} 地址栏打开 `, h('code', extensionsAddress()), '。']),
          button(copied.value ? '地址已复制' : '复制扩展管理地址', copyAddress),
          h('p', browser.value === 'Edge'
            ? '开启“开发人员模式” → 点击“加载解压缩的扩展” → 选择上一步的扩展文件夹。'
            : '开启“开发者模式” → 点击“加载未打包的扩展程序”（或“加载已解压的扩展程序”） → 选择上一步的扩展文件夹。'),
          h('p', `在安装扩展的同一 ${browser.value} 用户配置中打开需要使用的 ChatGPT 或 Gemini，并登录你的账号。`),
          h('p', '切换浏览器前，请先停用原浏览器中的此扩展；同一 Koishi 实例同时只启用一份扩展。'),
        ]),
        step(4, '确认连接并开始使用', [
          h('p', { role: 'status' }, info.value?.browserOnline ? '浏览器已连接，可以在 QQ 私聊机器人发送 /help 开始使用。' : '正在等待扩展连接。安装并登录后，状态会自动更新。'),
          button(loading.value ? '正在检查…' : '刷新连接状态', refresh, loading.value),
          info.value && h('p', { style: 'font-size: 13px; opacity: .75;' }, `当前桥接地址：${info.value.bridgeUrl}`),
        ]),
        h('p', '更新插件后，再次生成扩展文件夹，或重新下载并覆盖原解压目录，然后到所用浏览器的扩展管理页点击重新加载。'),
        h('p', { style: 'font-size: 13px; opacity: .75;' }, '扩展含本机配对信息，请仅用于你自己的这台电脑。只使用 LM Studio 本地模式时，无需安装浏览器扩展。'),
      ].filter(Boolean)),
    });
  },
};

export default ctx => {
  ctx.page({ name: 'Koishi AI Chat Bridge 安装', path: '/chatgpt-bridge/setup', authority: 4, component: SetupPage });
};

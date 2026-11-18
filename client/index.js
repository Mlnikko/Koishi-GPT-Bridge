import { h, ref, onMounted, onUnmounted, onActivated, onDeactivated, resolveComponent } from 'vue';
import { send } from '@koishijs/client';

const SetupPage = {
  setup() {
    const info = ref(null), error = ref(''), statusError = ref(''), loading = ref(false), downloading = ref(false), downloaded = ref(false), copied = ref(false);
    const savedZip = ref(''), zipPathCopied = ref(false);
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
    let timer, disposed = false;
    const refresh = async () => {
      if (disposed || loading.value) return;
      loading.value = true;
      try { info.value = await send('chatgpt-bridge/setup'); statusError.value = ''; }
      catch { statusError.value = '无法读取插件状态，请确认 Koishi AI Chat Bridge 已启用，并以管理员身份打开控制台。'; }
      finally { loading.value = false; }
    };
    const start = () => { refresh(); clearInterval(timer); timer = setInterval(refresh, 5000); };
    const stop = () => clearInterval(timer);
    onMounted(start); onActivated(start);
    onUnmounted(() => { disposed = true; stop(); }); onDeactivated(stop);
    const download = async () => {
      if (disposed || downloading.value) return;
      downloading.value = true; downloaded.value = false; error.value = '';
      savedZip.value = ''; zipPathCopied.value = false;
      let stage = desktop ? '保存扩展 ZIP' : '生成扩展 ZIP';
      try {
        if (desktop) {
          const request = await send('chatgpt-bridge/save-extension', { choosePath: true });
          if (disposed) return;
          if (!request?.saveId) throw Error('控制台连接未就绪，请等待重新连接后重试。');
          let result;
          do {
            if (disposed) return;
            result = await send('chatgpt-bridge/extension-save-status', request.saveId);
            if (disposed) return;
            if (result?.pending) await new Promise(resolve => setTimeout(resolve, 1000));
          } while (result?.pending);
          if (result?.cancelled) return;
          if (!result?.outputFile) throw Error('控制台连接未就绪，请等待重新连接后重试。');
          savedZip.value = result.outputFile;
          return;
        }
        const result = await send('chatgpt-bridge/download-extension');
        if (disposed) return;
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
      } catch (cause) {
        if (!disposed) error.value = `${stage}失败：${reason(cause)} 请重试，或在 Chrome / Edge 中打开同一控制台下载 ZIP。`;
      }
      finally { downloading.value = false; }
    };
    const copyZipPath = async () => {
      try { await navigator.clipboard.writeText(savedZip.value); zipPathCopied.value = true; }
      catch { error.value = '请手动复制上方 ZIP 文件路径。'; }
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
      default: () => h(resolveComponent('el-scrollbar'), { height: '100%', always: true }, {
        default: () => h('main', { style: 'max-width: 800px; padding: 28px 32px; margin: 0 auto; line-height: 1.8;' }, [
        h('h1', { style: 'font-size: 26px; margin: 0 0 8px;' }, '浏览器扩展安装与连接'),
        h('p', '在运行 Koishi 的同一台电脑上，完成以下步骤即可使用 ChatGPT / Gemini / DeepSeek 网页模式。'),
        info.value && h('p', { role: 'status' }, `插件已启用 · 版本 ${info.value.version} · 浏览器扩展${info.value.browserOnline ? '已连接' : '待连接'}`),
        (error.value || statusError.value) && h('p', { role: 'alert', style: 'color: var(--el-color-danger, #c33);' }, error.value || statusError.value),
        step(1, '获取配套扩展', [
          h('p', '同一份扩展支持 Chrome / Edge 120+，会自动填写当前实例的桥接地址和配对信息。'),
          h('label', ['安装扩展的浏览器： ', h('select', {
            'aria-label': '安装扩展的浏览器', value: browser.value, style: 'font: inherit;',
            onChange: event => { browser.value = event.target.value === 'Edge' ? 'Edge' : 'Chrome'; copied.value = false; },
          }, ['Chrome', 'Edge'].map(name => h('option', { value: name }, name)))]),
          desktop && h('p', '点击后选择 ZIP 保存位置；保存成功后会显示文件路径。'),
          button(downloading.value ? (desktop ? '等待选择保存位置…' : '正在生成…') : desktop ? '保存 Chrome / Edge 扩展 ZIP 到本机' : '下载 Chrome / Edge 扩展 ZIP', download, downloading.value || !info.value, true),
          downloaded.value && h('p', { role: 'status' }, '已请求浏览器下载。请在浏览器下载记录中确认 ZIP 是否已保存。'),
          savedZip.value && h('div', { role: 'status' }, [
            h('p', 'ZIP 已保存到运行 Koishi 的电脑：'),
            h('p', { style: 'user-select: text; -webkit-user-select: text; overflow-wrap: anywhere;', class: 'k-text-selectable' }, [h('code', savedZip.value)]),
            button(zipPathCopied.value ? 'ZIP 路径已复制' : '复制 ZIP 路径', copyZipPath),
          ]),
        ].filter(Boolean)),
        step(2, '解压扩展 ZIP', [
          h('p', '将 ZIP 解压到一个固定文件夹，例如“文档/Koishi AI Chat Bridge”。'),
          h('p', '加载的文件夹须直接包含 manifest.json。请保留此文件夹，浏览器后续会继续从这里加载扩展。'),
        ]),
        step(3, `在 ${browser.value} 中加载`, [
          h('p', [`在 ${browser.value} 地址栏打开 `, h('code', extensionsAddress()), '。']),
          button(copied.value ? '地址已复制' : '复制扩展管理地址', copyAddress),
          h('p', browser.value === 'Edge'
            ? '开启“开发人员模式” → 点击“加载解压缩的扩展” → 选择上一步的扩展文件夹。'
            : '开启“开发者模式” → 点击“加载未打包的扩展程序”（或“加载已解压的扩展程序”） → 选择上一步的扩展文件夹。'),
          h('p', `在安装扩展的同一 ${browser.value} 用户配置中打开需要使用的 ChatGPT、Gemini 或 DeepSeek，并登录你的账号。`),
          h('p', '手动切换浏览器前，请先停用原浏览器中的此扩展。启用插件配置中的后备浏览器时，两种浏览器均需加载当前扩展，由插件选择一个执行任务。'),
        ]),
        step(4, '确认连接并开始使用', [
          h('p', { role: 'status' }, info.value?.browserOnline ? '浏览器已连接，可以在 QQ 私聊机器人发送 /help 开始使用。' : '正在等待扩展连接。安装并登录后，状态会自动更新。'),
          button(loading.value ? '正在检查…' : '刷新连接状态', refresh, loading.value),
          info.value && h('p', { style: 'font-size: 13px; opacity: .75;' }, `当前桥接地址：${info.value.bridgeUrl}`),
        ]),
        h('p', '更新插件后，重新获取 ZIP，解压并覆盖原扩展文件夹，然后到所用浏览器的扩展管理页点击重新加载。'),
        h('p', { style: 'font-size: 13px; opacity: .75;' }, '扩展含本机配对信息，请仅用于你自己的这台电脑。只使用 LM Studio 本地模式时，无需安装浏览器扩展。'),
        ].filter(Boolean)),
      }),
    });
  },
};

export default ctx => {
  ctx.page({ name: '浏览器扩展安装与连接', path: '/chatgpt-bridge/setup', authority: 4, component: SetupPage });
};

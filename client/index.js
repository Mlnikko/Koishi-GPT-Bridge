import { h, ref, onMounted, onUnmounted, onActivated, onDeactivated, resolveComponent } from 'vue';
import { send } from '@koishijs/client';

const SetupPage = {
  setup() {
    const info = ref(null), error = ref(''), statusError = ref(''), loading = ref(false), downloading = ref(false), downloaded = ref(false), copied = ref(false);
    let timer;
    const refresh = async () => {
      if (loading.value) return;
      loading.value = true;
      try { info.value = await send('chatgpt-bridge/setup'); statusError.value = ''; }
      catch { statusError.value = '无法读取插件状态，请确认 ChatGPT Bridge 已启用，并以管理员身份打开控制台。'; }
      finally { loading.value = false; }
    };
    const start = () => { refresh(); clearInterval(timer); timer = setInterval(refresh, 5000); };
    const stop = () => clearInterval(timer);
    onMounted(start); onActivated(start); onUnmounted(stop); onDeactivated(stop);
    const download = async () => {
      downloading.value = true; error.value = '';
      try {
        const result = await send('chatgpt-bridge/download-extension');
        const bytes = Uint8Array.from(atob(result.base64), char => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
        const link = document.createElement('a');
        link.href = url; link.download = result.filename; document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        downloaded.value = true;
      } catch { error.value = '扩展下载失败，请确认插件正常运行后重试；详细原因可在 Koishi 日志中查看。'; }
      finally { downloading.value = false; }
    };
    const copyAddress = async () => {
      try { await navigator.clipboard.writeText('chrome://extensions'); copied.value = true; }
      catch { error.value = '请手动复制 chrome://extensions 并粘贴到 Chrome 地址栏。'; }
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
        h('h1', { style: 'font-size: 26px; margin: 0 0 8px;' }, 'ChatGPT Bridge 安装向导'),
        h('p', '在运行 Koishi 的同一台电脑上，完成以下步骤即可使用 ChatGPT 网页模式。'),
        info.value && h('p', { role: 'status' }, `插件已启用 · 版本 ${info.value.version} · Chrome 扩展${info.value.browserOnline ? '已连接' : '待连接'}`),
        (statusError.value || error.value) && h('p', { role: 'alert', style: 'color: var(--el-color-danger, #c33);' }, statusError.value || error.value),
        step(1, '下载配套扩展', [
          h('p', '点击下载，获得与当前实例配对的扩展 ZIP。桥接地址和配对信息已自动填写。'),
          button(downloading.value ? '正在生成…' : '下载 Chrome 扩展 ZIP', download, downloading.value || !info.value, true),
          downloaded.value && h('p', { role: 'status' }, '下载已开始。可在 Chrome 下载记录中选择“在文件夹中显示”找到 ZIP。'),
        ]),
        step(2, '解压到固定文件夹', [
          h('p', '将 ZIP 解压到方便保留的位置，例如“文档/ChatGPT Bridge”。加载时选择其中包含 manifest.json 的文件夹。'),
          h('p', '保留解压后的文件夹，Chrome 后续会继续从这里加载扩展。'),
        ]),
        step(3, '在 Chrome 中加载', [
          h('p', ['在 Chrome 地址栏打开 ', h('code', 'chrome://extensions'), '。']),
          button(copied.value ? '地址已复制' : '复制扩展管理地址', copyAddress),
          h('p', '开启右上角“开发者模式” → 点击“加载已解压的扩展程序” → 选择刚才解压出的文件夹。'),
          h('p', '在同一 Chrome 用户配置中打开 ChatGPT，并登录你的账号。'),
        ]),
        step(4, '确认连接并开始使用', [
          h('p', { role: 'status' }, info.value?.browserOnline ? '浏览器已连接，可以在 QQ 私聊机器人发送 /help 开始使用。' : '正在等待扩展连接。安装并登录后，状态会自动更新。'),
          button(loading.value ? '正在检查…' : '刷新连接状态', refresh, loading.value),
          info.value && h('p', { style: 'font-size: 13px; opacity: .75;' }, `当前桥接地址：${info.value.bridgeUrl}`),
        ]),
        h('p', '更新插件后，可重新下载并覆盖原解压目录，再到 Chrome 扩展管理页点击重新加载。'),
        h('p', { style: 'font-size: 13px; opacity: .75;' }, '此 ZIP 含本机配对信息，请仅用于你自己的这台电脑。只使用 LM Studio 本地模式时，无需安装 Chrome 扩展。'),
      ].filter(Boolean)),
    });
  },
};

export default ctx => {
  ctx.page({ name: 'ChatGPT Bridge 安装', path: '/chatgpt-bridge/setup', authority: 4, component: SetupPage });
};

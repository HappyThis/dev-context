"use strict";

const releasePage = "https://github.com/HappyThis/dev-context/releases";
const setupPrompt = `请在这台电脑上安装并连接 DevContext。

1. 查看 ${releasePage}。使用适合本机系统的官方已发布安装包。如果尚未发布，请告诉我缺少哪些安装产物。
2. 启动 Gateway，安装包含 Skill、MCP 和 Hooks 的 DevContext Codex 插件。遇到系统权限或 Hook 信任确认时，请交给我确认。
3. 打开浏览器让我授权这台设备。安装后检查 Gateway 是否运行、MCP 是否可调用、Hooks 是否收到测试事件，并告诉我还有哪些步骤需要处理。`;

function setupDismissalKey(email) {
  return JSON.stringify(["devcontext.setup-dismissed", email]);
}

function setupPage() {
  $("view-title").textContent = "接入指南";
  return `<div class="setup-page">
    <div class="setup-heading">
      <div>
        <h2>连接这台电脑上的 Codex</h2>
        <p>将安装提示词发给本机 Codex，安装 Gateway 和 DevContext 插件。</p>
      </div>
      <wa-button href="#approvals" size="small" appearance="outlined" data-act="skipSetup">进入变更审批</wa-button>
    </div>
    <div class="setup-grid">
      <section class="setup-card setup-prompt-card" aria-labelledby="setup-prompt-title">
        <header class="setup-card-header">
          <h3 id="setup-prompt-title">安装提示词</h3>
          <wa-button size="small" variant="brand" data-act="copySetupPrompt">复制安装提示词</wa-button>
        </header>
        <div class="setup-prompt">
          <textarea id="setup-prompt" aria-labelledby="setup-prompt-title" spellcheck="false" readonly>${escape(setupPrompt)}</textarea>
          <p id="setup-copy-result" role="status" hidden></p>
        </div>
        <div class="setup-release">
          <span>Gateway 和插件安装包尚未发布</span>
          <a href="${releasePage}">查看发布页 ↗</a>
        </div>
      </section>
      <section class="setup-card setup-process" aria-labelledby="setup-process-title">
        <header class="setup-card-header"><h3 id="setup-process-title">接入步骤</h3></header>
        <ol class="setup-steps">
          <li><div><h4>在本机安装</h4><p>把提示词粘贴到本机 Codex 对话，按提示确认安装和 Hook 信任。</p></div></li>
          <li><div><h4>关联这台设备</h4><p>在 Gateway 打开的浏览器页面，用当前 DevContext 账号完成授权。</p></div></li>
          <li><div><h4>验证接入</h4><p>检查 Gateway 连接、MCP 检索和 Hooks 采集是否正常。</p></div></li>
        </ol>
      </section>
    </div>
  </div>`;
}

async function copySetupPrompt() {
  const input = $("setup-prompt");
  const status = $("setup-copy-result");
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = "已复制，可以粘贴到本机 Codex。";
  } catch {
    input.focus();
    input.select();
    status.textContent = "已选中提示词，可以手动复制。";
  }
  status.hidden = false;
}

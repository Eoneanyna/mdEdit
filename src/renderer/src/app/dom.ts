/** 应用骨架:根节点 HTML 与节点查找。只负责静态结构,不含任何行为。 */

export function requireRoot(): HTMLDivElement {
  const root = document.querySelector<HTMLDivElement>('#app')
  if (!root) throw new Error('缺少挂载节点 #app')
  return root
}

export function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector)
  if (!node) throw new Error(`界面节点缺失:${selector}`)
  return node
}

export const APP_SHELL_HTML = `
  <div class="app">
    <aside class="sidebar">
      <div class="sidebar__tabs">
        <button class="sidebar__tab is-active" type="button" data-tab="files">文件</button>
        <button class="sidebar__tab" type="button" data-tab="outline">大纲</button>
      </div>
      <section class="sidebar__panel" data-panel="files">
        <div class="sidebar__header">
          <span class="sidebar__title" id="workspace-name">未打开文件夹</span>
          <button class="sidebar__action" id="btn-filter" type="button" title="筛选文件类型">全部</button>
          <button class="sidebar__action" id="btn-open-folder" type="button">打开</button>
        </div>
        <div class="sidebar__body" id="tree"></div>
      </section>
      <section class="sidebar__panel is-hidden" data-panel="outline">
        <div class="sidebar__header">
          <span class="sidebar__title sidebar__title--filename" id="outline-doc">未命名.md</span>
        </div>
        <div class="sidebar__body" id="outline"></div>
      </section>
    </aside>
    <div class="workbench">
      <div class="tab-bar" id="tab-bar" role="tablist" aria-label="打开的文档"></div>
      <main class="editor-pane" id="editor-host"></main>
      <footer class="status">
        <span id="status-path">未命名</span>
        <span class="status__mode" id="status-mode" hidden>纯文本</span>
        <span id="status-count">—</span>
        <span class="status__hint" id="status-hint"></span>
      </footer>
    </div>
    <aside class="ai-drawer" id="ai-drawer">
      <div class="ai-drawer__header">
        <span class="ai-drawer__title">AI 助手</span>
        <button class="ai-drawer__close" id="ai-drawer-close" type="button" title="关闭">×</button>
      </div>
      <div class="ai-drawer__body" id="ai-panel"></div>
    </aside>
  </div>
`

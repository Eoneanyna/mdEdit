import { icon } from '../ui/icons'
import logo from '../../../../build/icon.png'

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
    <aside class="sidebar" id="sidebar" aria-label="工作区">
      <div class="sidebar__brand">
        <img src="${logo}" alt="" width="32" height="32" draggable="false" />
        <strong>mdEdit</strong>
        <button class="icon-btn" id="btn-open-folder" aria-label="打开文件夹" title="打开文件夹">${icon('open')}</button>
        <button class="icon-btn" id="btn-new" aria-label="新建文档" title="新建文档">${icon('plus')}</button>
      </div>
      <button id="quick-open">${icon('find')}快速打开<kbd id="quick-key">Ctrl P</kbd></button>
      <nav class="sidebar__tabs" aria-label="工作区视图">
        <button class="sidebar__tab is-active" aria-pressed="true" data-tab="files">${icon('folder')}文件</button>
        <button class="sidebar__tab" aria-pressed="false" data-tab="outline">${icon('outline')}大纲</button>
        <button class="sidebar__tab" aria-pressed="false" data-tab="search">${icon('find')}搜索</button>
      </nav>
      <section class="sidebar__panel" data-panel="files">
        <div class="sidebar__header" id="folder-header" hidden>
          <span class="sidebar__title" id="workspace-name"></span>
          <button class="sidebar__action" id="btn-filter" type="button" title="筛选文件类型" aria-label="筛选文件类型" aria-haspopup="true">全部</button>
        </div>
        <div class="sidebar__start" id="folder-start">
          <button id="choose-folder">${icon('open')}打开文件夹</button>
          <button id="choose-file">${icon('file')}打开文件</button>
          <div class="sidebar__section">${icon('history')}最近打开</div>
          <div id="recent-files"></div>
        </div>
        <div class="sidebar__body" id="tree"></div>
      </section>
      <section class="sidebar__panel is-hidden" data-panel="outline">
        <div class="sidebar__header">
          <span class="sidebar__title sidebar__title--filename" id="outline-doc">未命名.md</span>
        </div>
        <div class="sidebar__body" id="outline"></div>
      </section>
      <section class="sidebar__panel is-hidden" data-panel="search">
        <div class="sidebar__body" id="workspace-search"></div>
      </section>
      <div class="sidebar__footer">
        <button id="btn-recent" aria-haspopup="true">${icon('history')}最近打开</button>
        <button id="btn-style" popovertarget="style-panel">${icon('sliders')}外观</button>
      </div>
      <div class="sidebar__resize" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" tabindex="0"></div>
    </aside>
    <div class="workbench">
      <header class="workbench__bar">
        <button class="icon-btn" id="btn-sidebar" aria-controls="sidebar" aria-expanded="true" aria-label="切换侧栏" title="切换侧栏">${icon('sidebar')}</button>
        <div class="tab-bar" id="tab-bar" role="tablist" aria-label="打开的文档"></div>
        <span class="workbench__name">${icon('file')}<span id="current-name"></span></span>
        <button class="icon-btn" id="add-tab" aria-label="新建标签页" title="新建标签页">${icon('plus')}</button>
        <div class="workbench__tools">
          <button class="icon-btn" id="btn-find" aria-label="文内查找与替换" title="文内查找与替换">${icon('find')}</button>
          <button class="icon-btn" id="btn-focus" aria-pressed="false" aria-label="专注写作" title="专注写作">${icon('focus')}<span>退出专注</span></button>
          <button id="btn-ai" aria-expanded="false" aria-controls="ai-drawer">${icon('spark')}AI 助手</button>
        </div>
      </header>
      <div id="recovery-notice" role="status" hidden>
        ${icon('history')}<span></span>
        <button id="review-drafts">查看草稿</button>
        <button id="dismiss-drafts" aria-label="稍后处理" title="稍后可从底部历史查看">稍后</button>
      </div>
      <main class="editor-pane" id="editor-host"></main>
      <footer class="status">
        <button id="save-state" title="保存文档">${icon('check')}<span id="save-label"></span></button>
        <span id="status-path">未命名</span>
        <span id="status-mode" hidden>纯文本</span>
        <button id="btn-history" title="对比草稿或保存前版本，另存副本恢复" aria-label="恢复草稿与历史版本">${icon('history')}<span>历史版本</span></button>
        <button id="btn-source" title="查看将保存的 Markdown 源码">${icon('source')}源码</button>
        <span id="status-count">—</span>
        <span class="status__hint" id="status-hint" role="status"></span>
      </footer>
    </div>
    <aside class="side-drawer link-drawer" id="link-drawer" aria-label="链接预览" inert>
      <div class="link-drawer__bar">
        <button id="link-back" aria-label="返回上一个预览" title="返回上一个预览">${icon('chevron')}</button>
        <strong>链接预览</strong>
        <button id="link-open" title="在编辑区打开文档">在标签页打开</button>
        <button id="link-close" aria-label="关闭预览" title="关闭预览 (Esc)">${icon('close')}</button>
      </div>
      <div class="link-drawer__context">
        <div class="link-drawer__path">${icon('file')}<span id="link-path"></span></div>
        <select id="link-heading" aria-label="预览中的标题"></select>
        <div id="link-note" role="status"></div>
      </div>
      <article id="link-content" tabindex="0" aria-label="只读预览"></article>
    </aside>
    <aside class="side-drawer ai-drawer" id="ai-drawer" aria-label="AI 助手" inert>
      <div class="ai-drawer__header">
        <div class="ai-drawer__title">
          ${icon('spark')}
          <button id="ai-chat" aria-controls="ai-panel" aria-pressed="true">问答</button>
          <button id="ai-rewrite" aria-controls="rewrite-panel" aria-pressed="false">改写选区</button>
        </div>
        <button class="icon-btn" id="ai-drawer-close" type="button" title="关闭助手" aria-label="关闭助手">${icon('close')}</button>
      </div>
      <div class="ai-drawer__body" id="ai-panel"></div>
      <section class="ai-drawer__body rewrite-panel" id="rewrite-panel" aria-label="改写选区" hidden></section>
    </aside>
    <section id="style-panel" popover aria-label="外观">
      <h2>外观</h2>
      <label>主题<select id="theme"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
      <label>正文字体<select id="typeface"><option value="sans">黑体</option><option value="serif">宋体</option></select></label>
      <label>字号<select id="text-size"><option>14</option><option>15</option><option>16</option><option>17</option><option>18</option><option>20</option><option>22</option></select></label>
      <label>行宽<select id="measure"><option value="compact">紧凑</option><option value="normal">标准</option><option value="wide">宽松</option></select></label>
    </section>
    <dialog id="source-dialog" aria-labelledby="source-title">
      <header><h2 id="source-title">Markdown 源码</h2><span>只读 · 按当前保存格式预览</span>
        <button id="copy-source">复制源码</button>
        <button class="icon-btn" id="close-source" aria-label="关闭源码预览">${icon('close')}</button>
      </header>
      <textarea id="source-text" aria-label="当前文档源码" readonly spellcheck="false"></textarea>
    </dialog>
  </div>
`

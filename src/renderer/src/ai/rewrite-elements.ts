import { MAX_INSTRUCTION_LENGTH } from '@shared/rewrite'
import { el } from '../app/dom'

export const presets = {
  '润色': '让表达更自然、流畅，保留原意和语气。',
  '精简': '删去重复和多余的表达，保留事实和关键信息。',
  '正式': '改用清晰、正式的书面表达，保持原意。'
}

export function mountRewrite(container: HTMLElement) {
  container.innerHTML = `
    <div class="rewrite-model">
      <div><strong id="rewrite-destination"></strong><button id="rewrite-config">模型设置</button></div>
      <p id="rewrite-privacy">仅发送改写要求和选中文字，不附带其他笔记或会话。</p>
    </div>
    <div class="rewrite-scroll">
      <section id="rewrite-setup">
        <header><strong id="rewrite-range"></strong><button id="rewrite-read">读取选区</button></header>
        <div id="rewrite-original" tabindex="0" aria-label="将发送的原文"></div>
        <p class="rewrite-note">保留换行、图片和代码。链接只改写显示文字。</p>
        <label for="rewrite-instruction">改写要求</label>
        <div class="rewrite-presets">${Object.keys(presets).map(name => '<button aria-pressed="false">' + name + '</button>').join('')}</div>
        <textarea id="rewrite-instruction" rows="3" maxlength="${MAX_INSTRUCTION_LENGTH}" placeholder="希望如何改写这段文字？"></textarea>
        <label id="rewrite-consent" hidden><input id="rewrite-allow" type="checkbox" />允许发送选区内未保存的内容</label>
      </section>
      <section id="rewrite-review" hidden>
        <header><strong id="rewrite-summary" aria-live="polite"></strong>
          <button id="rewrite-reject-all">全部拒绝</button>
          <button id="rewrite-accept-all">全部接受</button>
        </header>
        <div id="rewrite-items"></div>
      </section>
    </div>
    <footer>
      <p id="rewrite-status" role="status"></p>
      <div>
        <button id="rewrite-reset" hidden>重新选择</button>
        <button id="rewrite-view" aria-pressed="false" hidden>预览结果</button>
        <button id="rewrite-compare" class="primary" hidden>重新比对</button>
        <button id="rewrite-run" class="primary" disabled>生成建议</button>
        <button id="rewrite-stop" hidden>停止生成</button>
        <button id="rewrite-apply" class="primary" hidden>应用所选</button>
      </div>
    </footer>`
  const button = (id: string) => el<HTMLButtonElement>('#rewrite-' + id)
  return {
    destination: el('#rewrite-destination'), privacy: el('#rewrite-privacy'), config: button('config'),
    range: el('#rewrite-range'), original: el('#rewrite-original'), read: button('read'),
    scroll: el('.rewrite-scroll'), setup: el('#rewrite-setup'), review: el('#rewrite-review'),
    presetButtons: container.querySelectorAll<HTMLButtonElement>('.rewrite-presets button'),
    instruction: el<HTMLTextAreaElement>('#rewrite-instruction'), consent: el('#rewrite-consent'),
    allow: el<HTMLInputElement>('#rewrite-allow'), status: el('#rewrite-status'), reset: button('reset'),
    view: button('view'), compare: button('compare'), run: button('run'), stop: button('stop'), apply: button('apply')
  }
}

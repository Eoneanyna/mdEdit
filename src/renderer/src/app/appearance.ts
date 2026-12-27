import { el } from './dom'

const PREFERENCES = 'mdedit.appearance.v1'
const DEFAULT_WIDTH = 248
const MIN_WIDTH = 224
const MAX_WIDTH = 400
const defaults = { theme: 'system', typeface: 'sans', measure: 'normal', 'text-size': '16' }

function readPreferences(): Record<string, unknown> {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES) ?? '{}')
    return saved && typeof saved === 'object' ? saved : {}
  } catch {
    return {}
  }
}

/** 仅保存显示偏好，不写入文档或工作区。窗口暂时变窄时保留用户原来的宽度。 */
export function initAppearance(): void {
  const root = document.documentElement
  root.classList.toggle('mac', window.api.platform === 'darwin')
  const saved = readPreferences()
  const preferences = { ...defaults, width: typeof saved.width === 'number' ? saved.width : DEFAULT_WIDTH }
  function save(): void {
    try { localStorage.setItem(PREFERENCES, JSON.stringify(preferences)) } catch { /* 本次会话仍生效 */ }
  }

  for (const key of Object.keys(defaults) as Array<keyof typeof defaults>) {
    const field = el<HTMLSelectElement>('#' + key)
    if ([...field.options].some(option => option.value === saved[key])) {
      preferences[key] = String(saved[key])
    }
    field.value = preferences[key]
    const apply = (): void => {
      preferences[key] = field.value
      if (key === 'text-size') root.style.setProperty('--text-size', field.value + 'px')
      else root.dataset[key] = field.value
    }
    apply()
    field.addEventListener('change', () => { apply(); save() })
  }

  const grip = el('.sidebar__resize')
  const resize = (width: number): void => {
    preferences.width = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)))
    root.style.setProperty('--sidebar-width', preferences.width + 'px')
    grip.setAttribute('aria-valuenow', String(preferences.width))
  }
  grip.setAttribute('aria-valuemin', String(MIN_WIDTH))
  grip.setAttribute('aria-valuemax', String(MAX_WIDTH))
  resize(preferences.width)
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    grip.setPointerCapture(event.pointerId)
    grip.classList.add('is-resizing')
  })
  grip.addEventListener('pointermove', event => {
    if (grip.hasPointerCapture(event.pointerId)) resize(event.clientX)
  })
  grip.addEventListener('lostpointercapture', () => {
    grip.classList.remove('is-resizing')
    save()
  })
  grip.addEventListener('dblclick', () => { resize(DEFAULT_WIDTH); save() })
  grip.addEventListener('keydown', event => {
    if (event.key === 'ArrowRight') resize(preferences.width + 12)
    else if (event.key === 'ArrowLeft') resize(preferences.width - 12)
    else if (event.key === 'Home') resize(MIN_WIDTH)
    else if (event.key === 'End') resize(MAX_WIDTH)
    else return
    event.preventDefault()
    save()
  })
}

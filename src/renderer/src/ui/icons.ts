/** 图标只接收本地定义的图形名。文件名、路径等用户内容单独用 textContent 写入。 */
const paths = {
  rename: 'M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  documentSpark: 'M12 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M8 9h4m-4 4h7m-7 4h5M18 2l1.5 3.5L23 7l-3.5 1.5L18 12l-1.5-3.5L13 7l3.5-1.5z',
  summary: 'M4 5h16M4 10h12M4 15h16M4 20h8',
  tasks: 'm3 6 2 2 4-5M12 6h9m-18 9 2 2 4-5M12 15h9',
  compare: 'M3 5h18v14H3zM12 5v14M3 10h18',
  sidebar: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v16',
  folder: 'M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  open: 'M3 18V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2M3 19l3-8h16l-3 8H3Z',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8ZM14 3v5h5M9 12h6M9 16h4',
  outline: 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
  plus: 'M5 12h14M12 5v14',
  find: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM16 16l5 5',
  close: 'M6 6l12 12M6 18 18 6',
  focus: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 12h6',
  spark: 'M10 4c1.3 6.5 2 7.5 8 9-6 1.5-6.7 2.5-8 9-1.3-6.5-2-7.5-8-9 6-1.5 6.7-2.5 8-9ZM19 2v6m-3-3h6',
  check: 'M4 12.5 9 17l11-11',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  chevron: 'm9 6 6 6-6 6',
  source: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  sliders: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'
}

export function icon(name: keyof typeof paths): string {
  return `<svg class="ui-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="${paths[name]}"/></svg>`
}

/** 启动后延迟一次自动更新检查;返回取消函数便于测试与销毁。 */
export function scheduleStartupUpdateCheck(
  run: () => void | Promise<void>,
  delayMs: number
): () => void {
  const timer = setTimeout(() => {
    void run()
  }, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

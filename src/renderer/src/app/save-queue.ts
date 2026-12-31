import { samePath } from '../utils/path'

export class SaveQueue {
  private readonly pending = new Map<string | symbol, Promise<boolean>>()
  private readonly targets = new Set<string>()
  private readonly closing = new Set<string>()
  windowClosing = false

  constructor(private readonly report: () => void) {}

  busy(id: string): boolean {
    return this.pending.has(id)
  }

  isClosing(id: string): boolean {
    return this.windowClosing || this.closing.has(id)
  }

  async close(id: string, run: () => Promise<boolean>): Promise<boolean> {
    if (this.isClosing(id)) return false
    this.closing.add(id)
    try {
      if (this.busy(id)) await this.settle(id)
      return await run()
    } finally {
      this.closing.delete(id)
    }
  }

  reserved(path: string): boolean {
    return [...this.targets].some(target => samePath(target, path))
  }

  async write(path: string, run: () => Promise<boolean>): Promise<boolean> {
    if (this.reserved(path)) return false
    this.targets.add(path)
    try {
      return await run()
    } finally {
      this.targets.delete(path)
    }
  }

  export(run: () => Promise<boolean>): Promise<boolean> {
    return this.windowClosing ? Promise.resolve(false) : this.enqueue(Symbol(), run)
  }

  enqueue(id: string | symbol, run: () => Promise<boolean>): Promise<boolean> {
    const previous = this.pending.get(id)
    const task = (previous ? previous.then(run, run) : run()).finally(() => {
      if (this.pending.get(id) !== task) return
      this.pending.delete(id)
      this.report()
    })
    this.pending.set(id, task)
    this.report()
    return task
  }

  async settle(id?: string): Promise<void> {
    while (id ? this.pending.has(id) : this.pending.size) {
      await Promise.allSettled(id ? [this.pending.get(id)] : this.pending.values())
    }
  }
}

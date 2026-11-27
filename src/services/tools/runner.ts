export type ToolStepStatus = 'pending' | 'running' | 'done' | 'error'
export type ToolTaskStatus = 'running' | 'done' | 'error'

export type ToolExecutionContext = {
  idempotencyKey: string
  attempt: number
  signal: AbortSignal
}

export type ToolStep = {
  id: string
  name: string
  input?: unknown
  execute(context: ToolExecutionContext): Promise<unknown>
}

export type ToolStepSnapshot = {
  id: string
  name: string
  input?: unknown
  status: ToolStepStatus
  attempts: number
  output?: unknown
  error?: string
}

export type ToolTaskSnapshot = {
  commandId: string
  status: ToolTaskStatus
  steps: ToolStepSnapshot[]
  revision: number
  error?: string
}

export type ToolTaskResult = ToolTaskSnapshot & { duplicate: boolean }

export type ToolTaskClaim = {
  snapshot: ToolTaskSnapshot | null
  acquired: boolean
}

export type ToolTaskJournal = {
  read(commandId: string): Promise<ToolTaskSnapshot | null>
  /** Atomically acquire an unowned or expired lease for this command. */
  claim(commandId: string, owner: string, expiresAt: number): Promise<ToolTaskClaim>
  renew(commandId: string, owner: string, expiresAt: number): Promise<void>
  write(snapshot: ToolTaskSnapshot, owner: string): Promise<void>
  release(commandId: string, owner: string): Promise<void>
}

export type ToolTaskCommand = {
  commandId: string
  steps: ToolStep[]
  maxSteps?: number
  maxAttempts?: number
}

export class ToolStepError extends Error {
  readonly retryable: boolean

  constructor(message: string, retryable = false) {
    super(message)
    this.name = 'ToolStepError'
    this.retryable = retryable
  }
}

export class MemoryToolTaskJournal implements ToolTaskJournal {
  private readonly records = new Map<string, ToolTaskSnapshot>()
  private readonly leases = new Map<string, { owner: string; expiresAt: number }>()

  async read(commandId: string): Promise<ToolTaskSnapshot | null> {
    const found = this.records.get(commandId)
    return found ? structuredClone(found) : null
  }

  async claim(commandId: string, owner: string, expiresAt: number): Promise<ToolTaskClaim> {
    const lease = this.leases.get(commandId)
    if (lease && lease.owner !== owner && lease.expiresAt > Date.now()) {
      const snapshot = this.records.get(commandId)
      return { snapshot: snapshot ? structuredClone(snapshot) : null, acquired: false }
    }
    this.leases.set(commandId, { owner, expiresAt })
    const snapshot = this.records.get(commandId)
    return { snapshot: snapshot ? structuredClone(snapshot) : null, acquired: true }
  }

  async renew(commandId: string, owner: string, expiresAt: number): Promise<void> {
    const lease = this.leases.get(commandId)
    if (!lease || lease.owner !== owner) {
      throw new Error('Tool task lease is no longer owned by this runner')
    }
    lease.expiresAt = expiresAt
  }

  async write(snapshot: ToolTaskSnapshot, owner: string): Promise<void> {
    const lease = this.leases.get(snapshot.commandId)
    if (!lease || lease.owner !== owner || lease.expiresAt <= Date.now()) {
      throw new Error('Tool task lease is no longer owned by this runner')
    }
    this.records.set(snapshot.commandId, structuredClone(snapshot))
  }

  async release(commandId: string, owner: string): Promise<void> {
    if (this.leases.get(commandId)?.owner === owner) {
      this.leases.delete(commandId)
    }
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const retryable = (error: unknown): boolean =>
  error instanceof TypeError ||
  (typeof error === 'object' && error !== null && 'retryable' in error && error.retryable === true)

const snapshotStep = (step: ToolStep): ToolStepSnapshot => ({
  id: step.id,
  name: step.name,
  ...(step.input !== undefined ? { input: structuredClone(step.input) } : {}),
  status: 'pending',
  attempts: 0,
})

const validateCommand = (snapshot: ToolTaskSnapshot, command: ToolTaskCommand): void => {
  if (
    snapshot.steps.length !== command.steps.length ||
    snapshot.steps.some((step, index) => {
      const next = command.steps[index]
      return (
        step.id !== next.id ||
        step.name !== next.name ||
        JSON.stringify(step.input) !== JSON.stringify(next.input)
      )
    })
  ) {
    throw new Error('Tool task command id was already used for different steps')
  }
}

const pause = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', aborted)
      resolve()
    }, 5)
    const aborted = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', aborted, { once: true })
  })

const leaseMs = 30_000

export class ToolTaskRunner {
  private readonly journal: ToolTaskJournal

  constructor(journal: ToolTaskJournal) {
    this.journal = journal
  }

  async run(command: ToolTaskCommand, signal: AbortSignal): Promise<ToolTaskResult> {
    const maxSteps = command.maxSteps ?? 8
    const maxAttempts = command.maxAttempts ?? 2
    if (
      !command.commandId ||
      command.steps.length === 0 ||
      !Number.isInteger(maxSteps) ||
      maxSteps < 1 ||
      command.steps.length > maxSteps
    ) {
      throw new Error('Tool task exceeds the step budget or has no steps')
    }
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
      throw new Error('Tool task attempt budget must be between 1 and 5')
    }
    if (new Set(command.steps.map((step) => step.id)).size !== command.steps.length) {
      throw new Error('Tool task step ids must be unique')
    }
    signal.throwIfAborted()
    const settled = await this.journal.read(command.commandId)
    if (settled) {
      validateCommand(settled, command)
      if (settled.status !== 'running') {
        return { ...settled, duplicate: true }
      }
    }

    const owner = crypto.randomUUID()
    let claimed: ToolTaskClaim
    for (;;) {
      signal.throwIfAborted()
      claimed = await this.journal.claim(command.commandId, owner, Date.now() + leaseMs)
      if (claimed.acquired) {
        break
      }
      const current = await this.journal.read(command.commandId)
      if (current && current.status !== 'running') {
        validateCommand(current, command)
        return { ...current, duplicate: true }
      }
      await pause(signal)
    }
    const heartbeat = setInterval(() => {
      void this.journal.renew(command.commandId, owner, Date.now() + leaseMs).catch(() => {})
    }, leaseMs / 3)
    try {
      const previous = claimed.snapshot
      if (previous) {
        validateCommand(previous, command)
        if (previous.status !== 'running') {
          return { ...previous, duplicate: true }
        }
      }
      const snapshot: ToolTaskSnapshot = previous ?? {
        commandId: command.commandId,
        status: 'running',
        steps: command.steps.map(snapshotStep),
        revision: 0,
      }
      for (const state of snapshot.steps) {
        if (state.status === 'running') {
          state.attempts = Math.max(0, state.attempts - 1)
          state.status = 'pending'
        }
      }
      snapshot.status = 'running'
      delete snapshot.error

      for (let index = 0; index < command.steps.length; index += 1) {
        const step = command.steps[index]
        const state = snapshot.steps[index]
        if (state.status === 'done') {
          continue
        }
        while (state.attempts < maxAttempts) {
          signal.throwIfAborted()
          state.attempts += 1
          state.status = 'running'
          delete state.error
          snapshot.status = 'running'
          delete snapshot.error
          snapshot.revision += 1
          await this.journal.write(snapshot, owner)
          try {
            const output = await step.execute({
              idempotencyKey: `${command.commandId}:${step.id}`,
              attempt: state.attempts,
              signal,
            })
            signal.throwIfAborted()
            state.status = 'done'
            state.output = output
            delete state.error
            snapshot.status = index === command.steps.length - 1 ? 'done' : 'running'
            snapshot.revision += 1
            await this.journal.write(snapshot, owner)
            break
          } catch (error) {
            state.status = 'error'
            state.error = messageOf(error)
            snapshot.status = 'error'
            snapshot.error = state.error
            snapshot.revision += 1
            await this.journal.write(snapshot, owner)
            if (signal.aborted) {
              throw error
            }
            if (!retryable(error) || state.attempts >= maxAttempts) {
              return { ...snapshot, duplicate: false }
            }
          }
        }
      }
      return { ...snapshot, duplicate: false }
    } finally {
      clearInterval(heartbeat)
      await this.journal.release(command.commandId, owner)
    }
  }
}

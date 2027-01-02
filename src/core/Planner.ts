export interface NodeFacts {
    file: string;
    digest: string;
    calls: string[];
    unknown: boolean;
    runnable: boolean;
}

export function impacted(current: NodeFacts[], previous: NodeFacts[], changes: string[]) {
    const reverse = new Map<string, Set<string>>();
    for (const item of [...previous, ...current]) {
        for (const target of item.calls) {
            const callers = reverse.get(target) ?? new Set<string>();
            callers.add(item.file);
            reverse.set(target, callers);
        }
    }
    const paths = new Map<string, string[]>();
    const queue = [...new Set(changes)];
    for (const file of queue) {
        paths.set(file, [file]);
    }
    for (const file of queue) {
        for (const caller of reverse.get(file) ?? []) {
            if (paths.has(caller)) {
                continue;
            }
            paths.set(caller, [caller, ...paths.get(file)!]);
            queue.push(caller);
        }
    }
    const fallback = !changes.length
        ? 'No changes mapped'
        : [...current, ...previous].some((n) => n.unknown)
          ? 'Dynamic or missing reference'
          : changes.some(
                  (c) =>
                      /(^|\/)karate-config.*\.js$/.test(c) ||
                      (!reverse.has(c) && !current.some((n) => n.file === c && n.runnable)),
              )
            ? 'Configuration or unmapped change'
            : '';
    return current
        .filter((n) => n.runnable && (fallback || paths.has(n.file)))
        .map((n) => ({ file: n.file, reason: fallback || paths.get(n.file)!.join(' → ') }));
}

interface Scheduling {
    priority?: number;
    resources?: readonly string[];
    dependsOn?: readonly Promise<unknown>[];
}
interface Pending {
    locks: string[];
    priority: number;
    ready: boolean;
    start: () => void;
}

export class Queue {
    private active = new Set<string>();
    private count = 0;
    private pending: Pending[] = [];
    constructor(private readonly capacity = 2) {
        if (!Number.isSafeInteger(capacity) || capacity < 1) {
            throw Error('Invalid capacity');
        }
    }
    enqueue<T>(key: string, signal: AbortSignal, work: () => Promise<T>, options: Scheduling = {}): Promise<T> {
        return new Promise((resolve, reject) => {
            const locks = [...new Set([key, ...(options.resources ?? [])])];
            const remove = () => {
                signal.removeEventListener('abort', cancel);
                this.pending = this.pending.filter((job) => job !== item);
            };
            const cancel = () => {
                remove();
                reject(Error('Cancelled before execution'));
            };
            const item: Pending = {
                locks,
                priority: options.priority ?? 0,
                ready: !options.dependsOn?.length,
                start: () => {
                    remove();
                    this.count++;
                    locks.forEach((lock) => this.active.add(lock));
                    Promise.resolve()
                        .then(() => {
                            if (signal.aborted) {
                                throw Error('Cancelled before execution');
                            }
                            return work();
                        })
                        .then(resolve, reject)
                        .finally(() => {
                            this.count--;
                            locks.forEach((lock) => this.active.delete(lock));
                            this.drain();
                        });
                },
            };
            if (signal.aborted) {
                cancel();
                return;
            }
            signal.addEventListener('abort', cancel, { once: true });
            this.pending.push(item);
            this.pending.sort((a, b) => b.priority - a.priority);
            if (!item.ready) {
                Promise.all(options.dependsOn!).then(
                    () => {
                        item.ready = true;
                        this.drain();
                    },
                    () => {
                        remove();
                        reject(Error('Dependency failed'));
                    },
                );
            }
            this.drain();
        });
    }
    private drain() {
        while (this.count < this.capacity) {
            const item = this.pending.find((job) => job.ready && job.locks.every((lock) => !this.active.has(lock)));
            if (!item) {
                return;
            }
            item.start();
        }
    }
}

interface Subscriber<T> {
    progress: (message: string) => void;
    finish: (outcome: { ok: true; value: T } | { ok: false; error: unknown }) => void;
}

// An identity must include the complete, reviewed execution scope. Only jobs
// waiting for a slot may accept new subscribers. Running jobs are immutable.
export class SharedQueue<T> {
    private readonly barriers = new WeakMap<Promise<unknown>, number>();
    private nextBarrier = 0;
    private readonly waiting = new Map<string, Set<Subscriber<T>>>();
    constructor(private readonly scheduler: Queue) {}

    submit(
        key: string,
        identity: string,
        signal: AbortSignal,
        progress: (message: string) => void,
        work: (signal: AbortSignal, notify: (message: string) => void) => Promise<T>,
        options: Scheduling = {},
    ): Promise<T> {
        if (signal.aborted) {
            for (const p of options.dependsOn ?? []) void p.catch(() => undefined);
            return Promise.reject(Error('Cancelled before execution'));
        }
        const dependencies = (options.dependsOn ?? []).map((p) => {
            if (!this.barriers.has(p)) this.barriers.set(p, ++this.nextBarrier);
            return this.barriers.get(p)!;
        });
        const id = JSON.stringify([key, identity, options.priority ?? 0, options.resources ?? [], dependencies]);
        let group = this.waiting.get(id);
        // Subscribers joining an existing job share the original prerequisite wait.
        if (group) for (const p of options.dependsOn ?? []) void p.catch(() => undefined);
        if (!group) {
            const members = new Set<Subscriber<T>>();
            group = members;
            this.waiting.set(id, members);
            const controller = new AbortController();
            const detach = () => {
                if (this.waiting.get(id) === members) this.waiting.delete(id);
            };
            const notify = (message: string) => {
                for (const member of members) member.progress(message);
            };
            const finish = (outcome: Parameters<Subscriber<T>['finish']>[0]) => {
                detach();
                for (const member of members) member.finish(outcome);
                members.clear();
            };
            this.scheduler
                .enqueue(
                    key,
                    controller.signal,
                    () => {
                        detach();
                        return work(controller.signal, notify);
                    },
                    options,
                )
                .then(
                    (value) => finish({ ok: true, value }),
                    (error) => finish({ ok: false, error }),
                );
            this.controls.set(members, () => {
                detach();
                controller.abort();
            });
        }
        const members = group;
        return new Promise<T>((resolve, reject) => {
            const cancel = () => {
                members.delete(subscriber);
                if (!members.size) this.controls.get(members)?.();
                reject(Error('Subscription cancelled'));
            };
            const subscriber: Subscriber<T> = {
                progress,
                finish(outcome) {
                    signal.removeEventListener('abort', cancel);
                    if (outcome.ok) resolve(outcome.value);
                    else reject(outcome.error);
                },
            };
            members.add(subscriber);
            signal.addEventListener('abort', cancel, { once: true });
        });
    }
    private readonly controls = new WeakMap<Set<Subscriber<T>>, () => void>();
}

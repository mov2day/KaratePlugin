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
        : current.some((n) => n.unknown)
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

export class Queue {
    private active = new Set<string>();
    private pending: { key: string; start: () => void }[] = [];
    constructor(private readonly capacity = 2) {}
    enqueue<T>(key: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            const cancel = () => {
                this.pending = this.pending.filter((job) => job !== item);
                reject(Error('Cancelled before execution'));
            };
            const item = {
                key,
                start: () => {
                    signal.removeEventListener('abort', cancel);
                    this.active.add(key);
                    Promise.resolve()
                        .then(work)
                        .then(resolve, reject)
                        .finally(() => {
                            this.active.delete(key);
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
            this.drain();
        });
    }
    private drain() {
        while (this.active.size < this.capacity) {
            const index = this.pending.findIndex((j) => !this.active.has(j.key));
            if (index < 0) {
                return;
            }
            this.pending.splice(index, 1)[0].start();
        }
    }
}

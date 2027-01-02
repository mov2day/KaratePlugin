export type Effect = 'inspect' | 'preview' | 'execute' | 'apply';
export interface Intent {
    version: 1;
    action: string;
    root: string;
    target: string;
    effect: Effect;
}
interface Grant {
    snapshot: string;
}

export class ActionPolicy {
    private readonly actions = new Map<string, Effect>();
    private readonly grants = new WeakSet<Grant>();
    constructor(private readonly trusted: (root: string) => boolean) {}
    register(action: string, effect: Effect) {
        if (!action || !['inspect', 'preview', 'execute', 'apply'].includes(effect) || this.actions.has(action)) {
            throw Error('Duplicate action');
        }
        this.actions.set(action, effect);
    }
    private identity(intent: Intent) {
        if (
            intent.version !== 1 ||
            Object.keys(intent).some((key) => !['action', 'root', 'effect', 'target', 'version'].includes(key)) ||
            typeof intent.target !== 'string' ||
            !intent.target.trim() ||
            typeof intent.root !== 'string' ||
            !intent.root ||
            !this.trusted(intent.root) ||
            !this.actions.has(intent.action) ||
            this.actions.get(intent.action) !== intent.effect
        ) {
            throw Error('Unsupported or stale action');
        }
        return JSON.stringify([intent.version, intent.action, intent.effect, intent.root, intent.target]);
    }
    async approve(intent: Intent, confirm: () => PromiseLike<boolean>) {
        const snapshot = this.identity(intent);
        if (!(await confirm()) || snapshot !== this.identity(intent)) {
            throw Error('Approval cancelled or stale');
        }
        const grant = Object.freeze({ snapshot });
        this.grants.add(grant);
        return grant;
    }
    dispatch<T>(intent: Intent, grant: Grant | undefined, run: () => T) {
        const snapshot = this.identity(intent);
        if (intent.effect === 'execute' || intent.effect === 'apply') {
            if (!grant || !this.grants.delete(grant) || grant.snapshot !== snapshot) {
                throw Error('Approval required');
            }
        }
        return run();
    }
}

export interface Reservation {
    kind: 'execution' | 'replay' | 'edit';
    target: string;
    ids: readonly string[];
    paths: readonly string[];
}

/** One host owns the counters. Admission and release have no asynchronous gap. */
export class ResourcePool {
    private active = { execution: 0, replay: 0, edit: 0, paths: 0 };
    constructor(private readonly capacity: Readonly<typeof this.active>) {
        for (const key of Object.keys(this.active) as (keyof typeof this.active)[]) {
            if (!Number.isSafeInteger(capacity[key]) || capacity[key] < 1) throw Error('Invalid capacity');
        }
        this.capacity = Object.freeze({ ...capacity });
    }

    async use<T>(request: Reservation, run: (batch: Reservation) => Promise<T>): Promise<T> {
        const { kind, target } = request;
        const ids = Object.freeze([...request.ids]);
        const paths = Object.freeze([...new Set(request.paths)]);
        if (
            !['execution', 'replay', 'edit'].includes(kind) ||
            !target ||
            !ids.length ||
            new Set(ids).size !== ids.length ||
            [...ids, ...paths].some((value) => typeof value !== 'string' || !value) ||
            (kind === 'edit' && !paths.length) ||
            this.active[kind] >= this.capacity[kind] ||
            paths.length > this.capacity.paths - this.active.paths
        ) {
            throw Error('Invalid or unavailable resource reservation');
        }
        this.active[kind]++;
        this.active.paths += paths.length;
        try {
            return await run(Object.freeze({ kind, target, ids, paths }));
        } finally {
            this.active[kind]--;
            this.active.paths -= paths.length;
        }
    }
}

export const classicResources = new ResourcePool({ execution: 2, replay: 1, edit: 1, paths: 32 });

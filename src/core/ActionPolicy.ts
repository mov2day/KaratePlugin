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
        if (this.actions.has(action)) {
            throw Error('Duplicate action');
        }
        this.actions.set(action, effect);
    }
    private identity(intent: Intent) {
        if (
            intent.version !== 1 ||
            !intent.target ||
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

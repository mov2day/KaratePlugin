import type { Replay } from './MutationTesting';
import { ChildProcess, spawn } from 'child_process';
import * as path from 'path';
import { assertOk, parseHostLine, StartResult, StepResult, toStartResult, toStepResult, WorkbenchError, HostReply } from './SessionProtocol';

/** One Karate session: a Java host process that keeps variables between steps. No vscode dependency. */

export interface SessionOptions {
    javaPath?: string;
    hostDir: string;
    classpath: string[];
    feature: string;
    env?: string;
    configDir?: string;
    workDir: string;
    requestTimeoutMs?: number;
    startupTimeoutMs?: number;
    onLog?: (text: string) => void;
}

interface Pending {
    resolve: (reply: HostReply) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
}

export async function getJavaMajor(javaPath = 'java'): Promise<number | undefined> {
    return new Promise(resolve => {
        let output = '';
        const child = spawn(javaPath, ['-version'], { shell: false, windowsHide: true });
        child.stdout?.on('data', data => { output += data.toString(); });
        child.stderr?.on('data', data => { output += data.toString(); });
        child.on('close', () => {
            const match = output.match(/version "(\d+)(?:\.(\d+))?/);
            resolve(match ? (Number(match[1]) === 1 ? Number(match[2]) : Number(match[1])) : undefined);
        });
        child.on('error', () => resolve(undefined));
    });
}

export class WorkbenchSession {
    private nextId = 1;
    private readonly pending = new Map<number, Pending>();
    private buffer = '';
    private exited = false;
    private readonly closed: Promise<void>;
    private escalation?: NodeJS.Timeout;
    private readonly timeoutMs: number;
    private exitHandlers: Array<() => void> = [];

    private constructor(private readonly child: ChildProcess, private readonly options: SessionOptions) {
        this.timeoutMs = options.requestTimeoutMs ?? 120_000;
        // Preserve multi-byte values when a protocol message spans two pipe reads.
        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');
        child.stdout?.on('data', data => this.onStdout(data));
        child.stderr?.on('data', data => options.onLog?.(data.toString()));
        child.stdin?.on('error', () => undefined);
        child.on('error', error => this.onExit(new WorkbenchError(`Could not start Java: ${error.message}`, 'spawn')));
        this.closed = new Promise(resolve => child.once('close', () => {
            // The leader may exit before a descendant that ignored SIGTERM.
            if (this.escalation && child.pid) {
                try { process.kill(-child.pid, 0); }
                catch { clearTimeout(this.escalation); }
            }
            this.onExit(new WorkbenchError('The Karate session ended.', 'exited'));
            resolve();
        }));
    }

    private static launch(options: SessionOptions): WorkbenchSession {
        const classpath = [options.hostDir, ...options.classpath].join(path.delimiter);
        const child = spawn(options.javaPath ?? 'java', ['-Dfile.encoding=UTF-8', '-cp', classpath, 'KarateWorkbenchHost'], {
            cwd: options.workDir,
            shell: false,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe']
        });
        return new WorkbenchSession(child, options);
    }

    static async start(options: SessionOptions): Promise<{ session: WorkbenchSession; result: StartResult }> {
        const session = WorkbenchSession.launch(options);
        try {
            const reply = await session.request({
                cmd: 'start',
                feature: options.feature,
                env: options.env ?? '',
                configDir: options.configDir ?? '',
                workDir: options.workDir
            }, options.startupTimeoutMs);
            return { session, result: toStartResult(reply) };
        } catch (error) {
            session.kill();
            throw error;
        }
    }

    get alive(): boolean {
        return !this.exited;
    }

    onDidExit(handler: () => void): void {
        this.exitHandlers.push(handler);
    }

    private worker?: WorkbenchSession;

    async withReplay<T>(run: (replay: Replay) => Promise<T>): Promise<T> {
        if (this.worker || this.exited) { throw new Error('Replay unavailable in this session.'); }
        const worker = WorkbenchSession.launch({ ...this.options, onLog: undefined });
        this.worker = worker;
        try {
            return await worker.runReplay(run);
        } finally {
            this.worker = undefined;
            worker.kill();
            await worker.closed;
        }
    }

    static async replayCaptured<T>(options: SessionOptions, run: (replay: Replay) => Promise<T>): Promise<T> {
        const worker = WorkbenchSession.launch({ ...options, onLog: undefined });
        try {
            return await worker.runReplay(run);
        } finally {
            worker.kill();
            await worker.closed;
        }
    }

    private runReplay<T>(run: (replay: Replay) => Promise<T>): Promise<T> {
        return run(async (plan, responses) => {
            const { results } = assertOk(await this.request({ cmd: 'replay', plan, responses }));
            if (!Array.isArray(results) || results.length !== responses.length ||
                !results.every(r => Array.isArray(r?.caught) && Array.isArray(r?.errors)
                    && [...r.caught, ...r.errors].every(Number.isInteger))) {
                throw new WorkbenchError('Unexpected mutation replay reply.', 'protocol');
            }
            return results;
        });
    }

    async step(text: string): Promise<StepResult> {
        return toStepResult(await this.request({ cmd: 'step', text }));
    }

    async variables(): Promise<Record<string, unknown>> {
        return toStartResult(await this.request({ cmd: 'vars' })).variables;
    }

    async config(): Promise<Record<string, unknown>> {
        return toStartResult(await this.request({ cmd: 'config' })).config;
    }

    /** Ends the session. A request in flight cannot be interrupted safely, so cancelling kills the host. */
    cancel(): void {
        this.kill(new WorkbenchError('Cancelled.', 'cancelled'));
    }

    async stop(): Promise<void> {
        if (!this.exited) {
            let timer: NodeJS.Timeout | undefined;
            try {
                await Promise.race([
                    this.request({ cmd: 'stop' }),
                    new Promise(resolve => { timer = setTimeout(resolve, 1500); })
                ]);
            } catch {
                // A clean shutdown can close the pipe before the acknowledgement.
            } finally {
                clearTimeout(timer);
                this.kill();
            }
        }
        await this.closed;
    }

    kill(reason?: Error): void {
        if (!this.exited) {
            this.terminate();
        }
        this.onExit(reason ?? new WorkbenchError('The Karate session ended.', 'exited'));
    }

    private terminate(): void {
        const pid = this.child.pid;
        try {
            if (process.platform !== 'win32' && pid) {
                process.kill(-pid, 'SIGTERM');
                this.escalation = setTimeout(() => {
                    // A live leader with the same PID after exit belongs to a new group.
                    if (this.child.exitCode !== null || this.child.signalCode !== null) {
                        try { process.kill(pid, 0); return; } catch { /* leader is gone */ }
                    }
                    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
                }, 2000);
            } else {
                this.child.kill();
            }
        } catch {
            this.child.kill();
        }
    }

    private request(payload: Record<string, unknown>, timeout = this.timeoutMs): Promise<HostReply> {
        if (this.exited) {
            return Promise.reject(new WorkbenchError('The Karate session is not running.', 'exited'));
        }
        const id = this.nextId++;
        return new Promise<HostReply>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                this.kill(new WorkbenchError(`No reply from Karate within ${Math.round(timeout / 1000)} seconds. The session was stopped.`, 'timeout'));
                reject(new WorkbenchError(`No reply from Karate within ${Math.round(timeout / 1000)} seconds. The session was stopped.`, 'timeout'));
            }, timeout);
            this.pending.set(id, { resolve, reject, timer });
            this.child.stdin?.write(JSON.stringify({ id, ...payload }) + '\n', error => {
                if (error) {
                    clearTimeout(timer);
                    this.pending.delete(id);
                    reject(new WorkbenchError('Could not talk to the Karate session.', 'exited'));
                }
            });
        });
    }

    private onStdout(chunk: string): void {
        this.buffer += chunk;
        let index: number;
        while ((index = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, index);
            this.buffer = this.buffer.slice(index + 1);
            const reply = parseHostLine(line);
            if (!reply) {
                continue;
            }
            const waiting = this.pending.get(reply.id);
            if (waiting) {
                clearTimeout(waiting.timer);
                this.pending.delete(reply.id);
                waiting.resolve(reply);
            }
        }
    }

    private onExit(reason: Error): void {
        if (this.exited) {
            return;
        }
        this.worker?.kill(reason);
        this.exited = true;
        for (const [id, waiting] of this.pending) {
            clearTimeout(waiting.timer);
            waiting.reject(reason);
            this.pending.delete(id);
        }
        for (const handler of this.exitHandlers) {
            handler();
        }
    }
}

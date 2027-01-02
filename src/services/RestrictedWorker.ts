import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { KNOWN_JAR_SHA256 } from './execution/KarateJarDownloader';

const run = promisify(execFile);

// The worker accepts bytes for one feature, never a project path, launch flags or arbitrary environment.
export async function isolatedFeature(jar: string, source: string, signal: AbortSignal) {
    if (process.platform !== 'linux' || Buffer.byteLength(source) > 1024 * 1024 || !source.trim()) {
        throw Error('Unsupported worker input');
    }
    const runtime = await fs.readFile(jar);
    if (createHash('sha256').update(runtime).digest('hex') !== KNOWN_JAR_SHA256['2.1.4']) {
        throw Error('Unverified runtime');
    }
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'kw-worker-'));
    try {
        await fs.writeFile(path.join(temp, 'karate.jar'), runtime, { mode: 0o400, flag: 'wx' });
        await fs.writeFile(path.join(temp, 'input.feature'), source, { mode: 0o400, flag: 'wx' });
        const java = await fs.realpath('/usr/bin/java');
        if (!java.startsWith('/usr/lib/jvm/')) {
            throw Error('Unsupported Java installation');
        }
        const args = [
            '--unshare-all',
            '--die-with-parent',
            '--new-session',
            '--cap-drop',
            'ALL',
            '--clearenv',
            '--setenv',
            'HOME',
            '/tmp',
            '--setenv',
            'LANG',
            'C.UTF-8',
            '--ro-bind',
            '/usr/lib',
            '/usr/lib',
            '--symlink',
            'usr/lib',
            '/lib',
            '--proc',
            '/proc',
            '--dev',
            '/dev',
            '--tmpfs',
            '/tmp',
            '--chdir',
            '/tmp',
            '--ro-bind',
            temp,
            '/input',
        ];
        for (const folder of ['/usr/lib64', '/etc/java-21-openjdk', '/usr/share/zoneinfo']) {
            if (await fs.stat(folder).catch(() => null)) {
                args.push('--ro-bind', folder, folder);
            }
        }
        args.push(
            '--symlink',
            'usr/lib64',
            '/lib64',
            '--remount-ro',
            '/',
            java,
            '-Xmx256m',
            '-XX:ActiveProcessorCount=2',
            '-cp',
            '/input/karate.jar',
            'com.intuit.karate.Main',
            '/input/input.feature',
            '--output',
            '/tmp/reports',
            '-f',
            'cucumber:json',
        );
        try {
            const result = await run('/usr/bin/bwrap', args, {
                env: {},
                timeout: 45000,
                signal,
                maxBuffer: 256 * 1024,
                killSignal: 'SIGKILL',
            });
            // Never relay raw stdout or errors across the worker boundary.
            if (!/scenarios?:\s*1\b/i.test(result.stdout) || !/passed:\s*1\b/i.test(result.stdout)) {
                throw Error();
            }
        } catch {
            throw Error('Worker unavailable or execution unconfirmed');
        }
    } finally {
        await fs.rm(temp, { recursive: true, force: true });
    }
}

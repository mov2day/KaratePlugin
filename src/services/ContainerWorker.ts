import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { KNOWN_JAR_SHA256 } from './execution/KarateJarDownloader';

const run = promisify(execFile);
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const docker = windows
    ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
    : mac
      ? '/Applications/Docker.app/Contents/Resources/bin/docker'
      : '/usr/bin/docker';
export const workerImage = 'eclipse-temurin:21-jre-jammy';

// Only this one-shot, explicit worker may use the local Docker daemon. No
// workspace mount, remote daemon, image pull, user flags or inherited secrets.
export async function containerFeature(jar: string, source: string, signal: AbortSignal, mock?: string) {
    if (
        (!windows && !mac && process.platform !== 'linux') ||
        !source.trim() ||
        (mock !== undefined && (!mock.trim() || Buffer.byteLength(mock) > 1024 * 1024)) ||
        Buffer.byteLength(source) > 1024 * 1024 ||
        signal.aborted ||
        (!windows && (!process.getuid?.() || !process.getgid?.()))
    ) {
        throw Error('Unsupported isolation host or input');
    }
    const stat = await fs.lstat(jar);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024 * 1024 || (await fs.realpath(jar)) !== jar) {
        throw Error('Invalid runtime path');
    }
    const runtime = await fs.readFile(jar);
    if (createHash('sha256').update(runtime).digest('hex') !== KNOWN_JAR_SHA256['2.1.4']) {
        throw Error('Unverified runtime');
    }
    const stage = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'classic-worker-'));
    const name = 'classic-' + randomUUID();
    const env = windows
        ? {
              SystemRoot: 'C:\\Windows',
              USERPROFILE: stage,
              DOCKER_CONFIG: stage,
              DOCKER_HOST: 'npipe:////./pipe/dockerDesktopLinuxEngine',
          }
        : {
              PATH: '/usr/bin:/bin',
              HOME: stage,
              DOCKER_CONFIG: stage,
              DOCKER_HOST: mac
                  ? 'unix://' + path.join(os.homedir(), '.docker/run/docker.sock')
                  : 'unix:///var/run/docker.sock',
          };
    const options = { env, signal, maxBuffer: 256 * 1024, timeout: 60000, killSignal: 'SIGKILL' as const };
    let attempted = false;
    try {
        if (stage.includes(',') || (await fs.realpath(stage)) !== stage) {
            throw Error();
        }
        await fs.writeFile(path.join(stage, 'runtime.jar'), runtime, { flag: 'wx', mode: 0o400 });
        await fs.writeFile(path.join(stage, 'case.feature'), source, { flag: 'wx', mode: 0o400 });
        if (mock !== undefined) {
            await fs.writeFile(path.join(stage, 'mock.feature'), mock, { flag: 'wx', mode: 0o400 });
        }
        const image = (
            await run(docker, ['image', 'inspect', '--format', '{{.Id}}', workerImage], options)
        ).stdout.trim();
        if (!/^sha256:[a-f0-9]{64}$/.test(image)) {
            throw Error();
        }
        const args = [
            'run',
            '--pull=never',
            '--name',
            name,
            '--network=none',
            '--read-only',
            '--cap-drop=ALL',
            '--security-opt=no-new-privileges',
            '--pids-limit=96',
            '--cpus=1',
            '--memory=768m',
            '--memory-swap=768m',
            '--user',
            windows ? '65532:65532' : process.getuid!() + ':' + process.getgid!(),
            '--tmpfs',
            '/tmp:rw,nosuid,nodev,size=128m,mode=1777',
            '--mount',
            'type=bind,src=' + stage + ',dst=/input,readonly',
            '--workdir=/tmp',
            '--env',
            'HOME=/tmp',
            '--entrypoint=/bin/sh',
            image,
            '-ec',
            'test ! -w /input && test ! -w / && test -w /tmp && test ! -e /var/run/docker.sock || exit 91; ' +
                'test "$(ls /sys/class/net)" = lo || exit 92; ' +
                'java -Xmx256m -Duser.home=/tmp -cp /input/runtime.jar com.intuit.karate.Main --output /tmp/reports -f cucumber:json /input/case.feature > /tmp/log 2>&1; ' +
                'find /tmp/reports -path "*/cucumber-json/*.json" -type f -exec cat {} \\;',
        ];
        attempted = true;
        const result = await run(docker, args, options);
        const data = JSON.parse(result.stdout);
        if (
            !Array.isArray(data) ||
            data.length !== 1 ||
            !Array.isArray(data[0].elements) ||
            !data[0].elements.length ||
            !data[0].elements.every(
                (s: { steps: { result?: { status: string } }[] }) =>
                    Array.isArray(s.steps) &&
                    s.steps.length &&
                    s.steps.every((step) => step.result?.status === 'passed'),
            )
        ) {
            throw Error();
        }
        return { scenarios: data[0].elements.length as number, image };
    } catch {
        throw Error('Container execution unavailable or unconfirmed');
    } finally {
        try {
            if (attempted) {
                await run(docker, ['rm', '-f', name], { env, timeout: 15000 }).catch(() => {
                    throw Error('Check worker cleanup ' + name);
                });
            }
        } finally {
            await fs.rm(stage, { recursive: true, force: true });
        }
    }
}

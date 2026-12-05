import * as fs from 'fs';
import { inflateRawSync } from 'zlib';

/**
 * Reads the Karate version recorded inside a jar, so a renamed jar is recognised for what it is. Only the zip
 * directory and the version entry are read, not the whole jar. No vscode dependency.
 */
const VERSION_ENTRIES: Array<[entry: string, key: string]> = [
    ['karate-meta.properties', 'karate.version'],
    ['META-INF/maven/io.karatelabs/karate-core/pom.properties', 'version'],
    ['META-INF/maven/com.intuit.karate/karate-core/pom.properties', 'version']
];

const END_OF_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END_OF_DIRECTORY = 0x06064b50;
const DIRECTORY_ENTRY = 0x02014b50;
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024;

interface Entry { method: number; compressedSize: number; offset: number }

/** The jar's own Karate version, or undefined when the file cannot be read or does not say. Never throws. */
export function readKarateJarVersion(jarPath: string): string | undefined {
    let handle: number | undefined;
    try {
        handle = fs.openSync(jarPath, 'r');
        const entries = findEntries(handle, fs.fstatSync(handle).size, new Set(VERSION_ENTRIES.map(([name]) => name)));
        for (const [name, key] of VERSION_ENTRIES) {
            const entry = entries.get(name);
            const text = entry ? readEntry(handle, entry) : undefined;
            const line = text?.split(/\r?\n/).find(candidate => candidate.startsWith(`${key}=`));
            const version = line?.slice(key.length + 1).trim();
            if (version && /^\d+\.\d+/.test(version)) { return version; }
        }
        return undefined;
    } catch {
        return undefined;
    } finally {
        if (handle !== undefined) { fs.closeSync(handle); }
    }
}

function read(handle: number, position: number, length: number): Buffer {
    const buffer = Buffer.alloc(length);
    if (fs.readSync(handle, buffer, 0, length, position) !== length) { throw new Error('Truncated zip'); }
    return buffer;
}

function findEntries(handle: number, size: number, wanted: Set<string>): Map<string, Entry> {
    // The end record is 22 bytes plus a comment of at most 65535.
    const tailLength = Math.min(size, 22 + 0xffff);
    const tail = read(handle, size - tailLength, tailLength);
    let end = tail.length - 22;
    while (end >= 0 && tail.readUInt32LE(end) !== END_OF_DIRECTORY) { end--; }
    if (end < 0) { throw new Error('Not a zip file'); }
    let length = tail.readUInt32LE(end + 12);
    let start = tail.readUInt32LE(end + 16);
    // Large "fat" jars use zip64: the real values are in a second end record.
    const locator = size - tailLength + end - 20;
    if (locator >= 0) {
        const record = read(handle, locator, 20);
        if (record.readUInt32LE(0) === ZIP64_LOCATOR) {
            const end64 = read(handle, Number(record.readBigUInt64LE(8)), 56);
            if (end64.readUInt32LE(0) !== ZIP64_END_OF_DIRECTORY) { throw new Error('Bad zip64 record'); }
            length = Number(end64.readBigUInt64LE(40));
            start = Number(end64.readBigUInt64LE(48));
        }
    }
    if (length > MAX_DIRECTORY_BYTES) { throw new Error('Zip directory too large'); }
    const directory = read(handle, start, length);
    const found = new Map<string, Entry>();
    for (let at = 0; at + 46 <= directory.length && directory.readUInt32LE(at) === DIRECTORY_ENTRY;) {
        const nameLength = directory.readUInt16LE(at + 28);
        const name = directory.toString('utf8', at + 46, at + 46 + nameLength);
        if (wanted.has(name)) {
            found.set(name, { method: directory.readUInt16LE(at + 10), compressedSize: directory.readUInt32LE(at + 20), offset: directory.readUInt32LE(at + 42) });
        }
        at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    }
    return found;
}

function readEntry(handle: number, entry: Entry): string | undefined {
    if (entry.compressedSize > MAX_ENTRY_BYTES) { return undefined; }
    const header = read(handle, entry.offset, 30);
    const data = read(handle, entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.compressedSize);
    if (entry.method === 0) { return data.toString('utf8'); }
    if (entry.method === 8) { return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES }).toString('utf8'); }
    return undefined;
}

import * as fs from 'fs';
import * as path from 'path';
import Mocha from 'mocha';

export async function run(): Promise<void> {
    const mocha = new Mocha({ ui: 'tdd', color: true });
    const testsRoot = path.resolve(__dirname, '..');
    for (const file of fs.readdirSync(testsRoot, { recursive: true })) {
        if (typeof file === 'string' && file.endsWith('.test.js')) mocha.addFile(path.join(testsRoot, file));
    }
    await new Promise<void>((resolve, reject) => {
        mocha.run(failures => {
            if (failures) reject(new Error(`${failures} tests failed.`));
            else resolve();
        });
    });
}

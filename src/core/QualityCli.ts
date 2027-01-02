import { readFileSync } from 'node:fs';
import { externalReports } from './Quality';

try {
    const format = process.argv[3] ?? 'json';
    if (format !== 'json' && format !== 'html' && format !== 'junit') {
        throw Error();
    }
    const output = externalReports(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(output[format]);
    process.exitCode = output.exit;
} catch {
    console.error('Invalid evidence or arguments. Usage: node quality.cjs evidence.json [json|html|junit]');
    process.exitCode = 3;
}

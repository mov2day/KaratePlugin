const fs = require('fs');
const path = require('path');

function readTree(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? readTree(fullPath) : (entry.name.endsWith('.ts') ? [fs.readFileSync(fullPath, 'utf8')] : []);
  });
}

const manifest = require('../package.json');
const source = readTree(path.join(process.cwd(), 'src')).join('\n');
const commands = manifest.contributes.commands.map((item) => item.command);
const unimplemented = commands.filter((command) => !source.includes(command));

if (unimplemented.length) {
  console.error('Contributed commands without an implementation reference:');
  unimplemented.forEach((command) => console.error(`- ${command}`));
  process.exit(1);
}

const settings = Object.keys(manifest.contributes.configuration.properties || {});
if (!settings.length) {
  console.error('No extension settings are contributed.');
  process.exit(1);
}

// Every karate-dsl command the code points at (lenses, buttons, status bar, links) must be registered somewhere.
const product = readTree(path.join(process.cwd(), 'src')).filter(text => !/^\s*suite\(/m.test(text)).join('\n');
const registered = new Set([
  ...[...product.matchAll(/register(?:TextEditor)?Command\(\s*['"`]([\w.-]+)['"`]/g)].map(m => m[1]),
  ...[...product.matchAll(/\bcommand\('(karate-dsl\.[\w.-]+)'/g)].map(m => m[1])
]);
const referenced = new Set([
  ...[...product.matchAll(/(?:command\s*[:=]\s*|executeCommand(?:<[^>]*>)?\(\s*|command:)['"`]?(karate(?:-dsl)?\.[\w.-]+)/g)].map(m => m[1]),
  ...Object.values(manifest.contributes.menus || {}).flat().map(item => item.command).filter(Boolean)
]);
const dead = [...referenced].filter(command => !registered.has(command));
if (dead.length) {
  console.error('Commands referenced but never registered:');
  dead.forEach(command => console.error(`- ${command}`));
  process.exit(1);
}

// A setting written to a workspace folder must be declared resource-scoped, or VS Code refuses the write.
const properties = [].concat(manifest.contributes.configuration).reduce((all, block) => Object.assign(all, block.properties), {});
const unscoped = Object.keys(properties).filter(key => key.startsWith('karateDsl.execution.') && properties[key].scope !== 'resource');
if (unscoped.length) {
  console.error('Execution settings are read and written per folder, so they need "scope": "resource":');
  unscoped.forEach(key => console.error(`- ${key}`));
  process.exit(1);
}

console.log(`Command references resolved (${referenced.size}).`);
console.log(`Contribution compatibility audit passed (${commands.length} commands, ${settings.length} settings).`);

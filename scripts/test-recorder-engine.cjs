const path = require('path');
const Mocha = require('mocha');

// The recorder's TypeScript has no vscode dependency, so no module mock is needed.
const mocha = new Mocha({ ui: 'tdd', color: true });
mocha.addFile(path.resolve(__dirname, '..', 'out', 'test', 'suite', 'runRecorder.test.js'));
mocha.run(failures => { process.exitCode = failures ? 1 : 0; });

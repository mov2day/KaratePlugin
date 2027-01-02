const { proveExampleSelection } = require('../out/services/execution/ExampleProbe');
proveExampleSelection(process.env.KARATE_TEST_JAR,new AbortController().signal).then(() => {
    console.log('Karate selected only the second example of the same-name outline');
}).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

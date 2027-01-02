// Use the same Karate output settings as BuildToolExecutor in disposable JUnit projects.
const fs = require('node:fs'),
    path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
module.exports = async function buildRunner(tool, root, source) {
    const cwd = path.join(root, tool);
    const write = (file, value) => fs.writeFileSync(path.join(cwd, file), value);
    fs.mkdirSync(path.join(cwd, 'src/test/java'), { recursive: true });
    fs.copyFileSync(process.env.KARATE_TEST_JAR, path.join(cwd, 'karate.jar'));
    write('orders.feature', source);
    write(
        'src/test/java/RuntimeTest.java',
        `import org.junit.Test;
public class RuntimeTest {
    @Test public void orders() {
        var result=io.karatelabs.core.Runner.path("orders.feature").parallel(4);
        if(result.getScenarioFailedCount()!=0) throw new AssertionError();
    }
}`,
    );
    const args = ['-Dkarate.options=-f html,cucumber:json', '-Dkarate.output.dir=' + path.join(cwd, 'reports')];
    if (tool === 'mvn') {
        write(
            'pom.xml',
            `<project><modelVersion>4.0.0</modelVersion><groupId>fixture</groupId><artifactId>runtime</artifactId><version>1</version>
        <properties><maven.compiler.source>21</maven.compiler.source><maven.compiler.target>21</maven.compiler.target></properties>
        <dependencies>
        <dependency><groupId>local</groupId><artifactId>karate</artifactId><version>2.1.4</version><scope>system</scope><systemPath>\${project.basedir}/karate.jar</systemPath></dependency>
        <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency>
        </dependencies></project>`,
        );
    } else {
        write('settings.gradle', "rootProject.name = 'runtime'");
        write(
            'build.gradle',
            `plugins { id 'java' }
repositories { mavenCentral() }
dependencies {
  testImplementation files('karate.jar')
  testImplementation 'junit:junit:4.13.2'
}`,
        );
        const { gradleForwardingScript } = require('../out/services/execution/GradleForwarding');
        write('forward.gradle', gradleForwardingScript(args));
        args.push('--init-script', 'forward.gradle', '--no-daemon');
    }
    await exec(tool, ['test', '-q', ...args], { cwd, timeout: 240000 });
    return { cwd, dir: path.join(cwd, 'reports', 'karate-reports', 'cucumber-json') };
};

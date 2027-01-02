export interface RuntimeFacts {
    java: string;
    jarVersion: string;
    jarAvailable: boolean;
    configuredVersion: string;
    tools: string[];
    runner: string;
}

export function inspectRuntime(facts: RuntimeFacts) {
    // Display only the recognized version. Java may echo JVM options from the environment.
    const java = facts.java.match(/(?:java|openjdk) version "(\d+)(?:\.(\d+))?[^"]*"/i);
    const major = java ? Number(java[1] === '1' ? java[2] : java[1]) : undefined;
    const notes: string[] = [];
    if (!major) notes.push('Java unavailable or unrecognized. Set PATH for the extension host, then restart it.');
    if (facts.jarVersion.startsWith('2.') && major && major < 21) {
        notes.push('Karate 2 requires Java 21 or later. Select a compatible JDK on PATH.');
    }
    if (!facts.jarAvailable) {
        notes.push('No local CLI JAR. For offline use, set execution.jarPath to a local standalone JAR.');
    } else if (facts.jarVersion === 'custom') notes.push('Unknown JAR version. Check compatibility before running.');
    if (facts.configuredVersion && facts.configuredVersion !== facts.jarVersion) {
        notes.push('The local JAR path takes precedence over the configured Karate version.');
    }
    const maven = facts.tools.includes('pom.xml');
    const gradle = facts.tools.some((t) => /^build\.gradle(\.kts)?$/.test(t));
    if (maven && gradle && facts.runner === 'auto') {
        notes.push('Both build systems found. Select a runner explicitly for this module.');
    }
    if ((facts.runner === 'maven' && !maven) || (facts.runner === 'gradle' && !gradle)) {
        notes.push('Build descriptor missing at this root. Check the module working directory.');
    }
    return { major: major || undefined, notes };
}

// Extract only a distribution version. Repository URLs can contain credentials.
export function wrapperVersion(tool: 'gradle' | 'maven', properties: string) {
    const urls = properties.split(/\r?\n/).filter(line => /^\s*distributionUrl\s*=/.test(line));
    if (urls.length !== 1) return undefined;
    return (tool === 'gradle' ? /\/gradle-(\d+(?:\.\d+){1,2})-(?:bin|all)\.zip\s*$/ :
        /\/apache-maven-(\d+(?:\.\d+){1,2})-bin\.zip\s*$/).exec(urls[0])?.[1];
}

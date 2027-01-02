/** Only fixed DSL tokens and bounded HTTP statuses cross the provider boundary.
 * Keep values in memory and restore each protected line at its original position.
 */
export function repairContext(scenario: string, failure: string) {
    const lines = scenario.split(/\r?\n/);
    const header = lines[0].trim();
    if (!/^Scenario(?: Outline)?:/.test(header)) throw Error('Expected one scenario');
    const protectedLines = new Map<number, string>();
    let doc = false;
    const template = lines.map((line, i) => {
        if (i === 0) return header.split(':')[0] + ': selected';
        const marker = /^\s*"""/.test(line);
        if (marker) doc = !doc;
        if (
            !doc &&
            !marker &&
            /^\s*(?:Given|When|Then|And|But|\*)\s+(?:method\s+(?:get|put|post|patch|delete|head|options)|status\s+[1-5]\d\d)\s*$/i.test(
                line,
            )
        )
            {return line.trim();}
        const kind =
            !doc &&
            !marker &&
            /^\s*(?:Given|When|Then|And|But|\*)\s+(url|path|param|request|header|def|match|assert|retry|configure|print)\b/i.exec(
                line,
            );
        const token = '# PRIVATE_' + i + '_' + (kind ? kind[1].toLowerCase() : 'line');
        protectedLines.set(i, token);
        return token;
    });
    const category = /status code|status was/i.test(failure)
        ? 'HTTP status mismatch'
        : /match failed/i.test(failure)
          ? 'assertion mismatch'
          : /timeout/i.test(failure)
            ? 'timeout'
            : 'unclassified';
    const statuses = /status code was:\s*([1-5]\d\d)\b.*?expected:\s*([1-5]\d\d)\b/i.exec(failure);
    const prompt = [
        'Failure category ' + category,
        statuses ? 'Observed HTTP ' + statuses[1] + ', expected ' + statuses[2] : '',
        'Return this scenario with corrected method or status lines only. Preserve the header and every private marker in position. No explanations.',
        ...template,
    ].join('\n');
    return {
        prompt,
        restore(output: string) {
            const proposed = output.trim().split(/\r?\n/);
            if (proposed.length !== lines.length || proposed[0].trim() !== template[0])
                {throw Error('Repair changed protected structure');}
            return proposed
                .map((line, i) => {
                    if (!i || line.trim() === template[i]) return lines[i];
                    const edit =
                        /^(Given|When|Then|And|But|\*)\s+(method\s+(?:get|put|post|patch|delete|head|options)|status\s+[1-5]\d\d)$/i.exec(
                            line.trim(),
                        );
                    if (
                        protectedLines.has(i) ||
                        !edit ||
                        template[i].split(/\s+/)[1].toLowerCase() !== edit[2].split(/\s+/)[0].toLowerCase()
                    )
                        {throw Error('Repair changed protected input');}
                    return lines[i].slice(0, lines[i].length - lines[i].trimStart().length) + line.trim();
                })
                .join('\n');
        },
    };
}

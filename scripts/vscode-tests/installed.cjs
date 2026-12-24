const vscode = require('vscode');
const assert = require('node:assert/strict');
exports.run = async function () {
    const extension = vscode.extensions.getExtension('MuthuKumarKoodalingam.karate-test-generator');
    assert.equal(extension?.packageJSON.version, process.env.EXPECTED_VERSION);
    await extension.activate();
    const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'orders.feature');
    let document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);
    const cmd = (name, ...args) => vscode.commands.executeCommand('vscode.execute' + name + 'Provider', uri, ...args);
    for (let n = 0; n < 100; n++) {
        document = await vscode.workspace.openTextDocument(uri);
        if (document.languageId === 'karate-dsl') {
            break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(document.languageId, 'karate-dsl');
    const options = { tabSize: 2, insertSpaces: true };
    const edits = await cmd('FormatDocument', options);
    // The editor can reduce replacements to individual whitespace insertions.
    assert.ok(edits.length > 0, 'expected formatting edits');
    const range = await cmd('FormatRange', new vscode.Range(2, 0, 3, 0), options);
    let preview = document.getText();
    for (const edit of [...range].sort((a,b)=>b.range.start.compareTo(a.range.start))) {
        preview = preview.slice(0,document.offsetAt(edit.range.start)) + edit.newText + preview.slice(document.offsetAt(edit.range.end));
    }
    assert.equal(preview, document.getText().replace('* def orderId', '    * def orderId'));
    const variable = new vscode.Position(3, 23);
    const defs = await cmd('Definition', variable);
    assert.ok(defs.some((d) => d.range.start.line === 2));
    assert.ok((await cmd('Reference', new vscode.Position(2, 8))).some((r) => r.range.start.line === 3));
    assert.ok((await cmd('Hover', variable)).length);
    assert.ok(
        (await cmd('Definition', new vscode.Position(6, 28))).some(
            (d) => d.uri.path.endsWith('/auth.feature') && d.range.start.line === 2
        )
    );
    assert.ok((await cmd('DocumentSymbol')).some((s) => s.name === 'show order'));
    const completions = await cmd('CompletionItem', new vscode.Position(4, 12));
    assert.ok(completions.items.some((i) => i.label === 'get' || i.label === 'post'));
    const change = new vscode.WorkspaceEdit();
    change.set(uri, edits);
    const before = document.getText();
    assert.ok(await vscode.workspace.applyEdit(change));
    const expected = before.split(/\r?\n/).map((text,i)=>!i || !text ? text : (i===1 ? '\n  ' : '    ')+text).join('\n');
    assert.equal(document.getText().replace(/\r\n/g,'\n'),expected);
    assert.equal((await cmd('FormatDocument', options))?.length ?? 0, 0);
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), before);
    console.log('Installed VSIX acceptance passed on ' + process.platform + ' · ' + vscode.version);
};

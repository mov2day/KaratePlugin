const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {stub,install,uninstall} = require('./generation-tests/support/vscode-stub.cjs');

function state() {
    const data = new Map();
    return {get: (k,d) => data.get(k) ?? d, update: async (k,v) => data.set(k,v)};
}

test('fresh profile generates OpenAPI from expanded management before sidebar activation', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'kw-fresh-'));
    const spec = path.join(root,'api.json');
    fs.writeFileSync(spec,JSON.stringify({openapi:'3.0.3',info:{title:'Orders',version:'1'},
        paths:{'/orders':{get:{operationId:'listOrders',responses:{200:{description:'OK'}}}}}}));
    const messages = [];
    let receive;
    const webview = {onDidReceiveMessage: fn => { receive = fn; }, postMessage: m => messages.push(m)};
    stub.workspace.workspaceFolders = [{uri:stub.Uri.file(root)}];
    stub.workspace.getWorkspaceFolder = () => stub.workspace.workspaceFolders[0];
    stub.ViewColumn = {Active:1};
    stub.window.createWebviewPanel = () => ({webview,onDidDispose(){}});
    stub.window.showInformationMessage = stub.window.showWarningMessage = async () => undefined;
    install();
    try {
        const {KarateWebviewProvider} = require('../out/webview/WebviewProvider');
        const context = {workspaceState:state(),globalState:state(),extensionPath:path.resolve('.')};
        const provider = new KarateWebviewProvider(stub.Uri.file(context.extensionPath),context);
        provider._getHtmlForWebview = () => '';
        await provider.openExpandedWorkspace('create');
        await receive({command:'generateFromOpenAPI',filePath:spec,useCopilot:false});
        assert.deepEqual(messages.filter(m=>m.type==='error'),[]);
        const success = messages.find(m=>m.type==='success');
        assert.ok(success);
        assert.match(fs.readFileSync(success.filePath,'utf8'),/orders/i);
        assert.equal(messages.find(m=>m.type==='history').data[0].source,spec);
        assert.ok(context.workspaceState.get('karate.specMetadata')[spec].operations.length);
        const service = provider._generationService;
        provider.resolveWebviewView({webview:{...webview},onDidDispose(){}});
        assert.equal(provider._generationService,service);
    } finally { uninstall(); fs.rmSync(root,{recursive:true,force:true}); }
});

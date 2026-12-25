const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const exec = require('node:util').promisify(require('node:child_process').execFile);

module.exports = [{name:'Round 6 combined path and cookie serialization with nullable array response', async run() {
    const config=structuredClone(require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG);
    Object.assign(config.scenarios,{responseChecks:'contract',crud:false,categories:['positive']});
    const parameters=[
        {in:'path',name:'item',example:'a/b',schema:{type:'string'}},
        {in:'path',name:'style',example:42,style:'matrix',schema:{type:'integer'}},
        {in:'cookie',name:'regions',example:['eu','us'],schema:{type:'array',items:{type:'string'}}},
        {in:'cookie',name:'tenant',example:'acme',schema:{type:'string'}}
    ].map(p=>({...p,required:true}));
    const schema={type:['array','null'],items:false};
    const model=require('../../out/generation/adapters/openapi').buildOpenApiModel({openapi:'3.1.0',components:{securitySchemes:{auth:{type:'apiKey',in:'cookie',name:'session'}}},paths:{
        '/prefix-{item}.json/{style}':{get:{security:[{auth:[]}],parameters,responses:{200:{content:{'application/json':{schema}}}}}}
    }},'probe');
    const plan=require('../../out/generation/plan/OpenApiPlanner').planOpenApi(model,config,{inlineSchemas:true});
    const text=require('../../out/generation/render/FeatureRenderer').renderFeature(plan.features[0].feature,{style:config.style});
    assert.match(text,/regions=eu; regions=us; tenant=acme/);
    assert.match(text,/a%2Fb/);
    assert.match(text,/validateResponse/);
    if (!process.env.KARATE_TEST_JAR) return;
    const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'round6-wire-'));
    const hits=[];
    const server=require('node:http').createServer((req,res)=>{
        hits.push([req.url,req.headers.cookie]);
        res.setHeader('content-type','application/json');
        res.end('null');
    });
    try {
        await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
        fs.mkdirSync(path.join(cwd,'common'));
        fs.writeFileSync(path.join(cwd,'common/auth.feature'),"Feature: auth\nScenario: fixture\n* def apiKey = 'synthetic'\n");
        fs.writeFileSync(path.join(cwd,'wire.feature'),text);
        fs.writeFileSync(path.join(cwd,'karate-config.js'),"function fn(){return {baseUrl:'http://127.0.0.1:"+server.address().port+"'}}");
        const result=await exec('java',['-jar',path.resolve(process.env.KARATE_TEST_JAR),'run','-o','reports','wire.feature'],{cwd,timeout:60000}).catch(e=>e);
        assert.deepEqual(hits,[['/prefix-a%2Fb.json/;style=42','regions=eu; regions=us; tenant=acme; session=synthetic']], result.stdout+result.stderr);
        assert.equal(result.code || 0,0,result.stdout+result.stderr);
    } finally {server.close();fs.rmSync(cwd,{recursive:true,force:true});}
}}];

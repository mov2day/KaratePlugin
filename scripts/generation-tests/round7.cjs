const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const exec = require('node:util').promisify(require('node:child_process').execFile);

module.exports = [{name:'Round 7 actual JSON wire types and empty array oracle', async run() {
    const config=structuredClone(require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG);
    Object.assign(config.scenarios,{responseChecks:'contract',crud:false,categories:['positive']});
    const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'round7-'));
    const cases=[];
    const lines=['Feature: JSON wire assertions'];
    const hits=new Set();
    const server=require('node:http').createServer((req,res)=>{
        const id=Number(req.url.slice(1));
        hits.add(id);
        res.setHeader('content-type','application/json');
        res.end(cases[id]);
    });
    try {
        for(const {schema,id,body,oracle} of require('../fixtures/generation/round7-pairs.json')){
            const model=require('../../out/generation/adapters/openapi').buildOpenApiModel({openapi:'3.1.0',paths:{
                '/probe':{get:{responses:{200:{content:{'application/json':{schema}}}}}}
            }},'probe');
            for (const inlineSchemas of [false,true]){
                const plan=require('../../out/generation/plan/OpenApiPlanner').planOpenApi(model,config,{inlineSchemas});
                const scenario=plan.features[0].feature.scenarios[0];
                assert.ok(!scenario.draftReason,id);
                const def=scenario.steps.find(s=>s.text.startsWith('def validateResponse'));
                if (!def) {
                    assert.match(id,/^(number|boolean|string)-object-control$/);
                    continue;
                }
                const source=inlineSchemas ? def.docString : plan.files.find(f=>f.path.endsWith('.js')).content;
                assert.equal(new Function('return ('+source+')')()(body),oracle,id);
                const index=cases.length;
                const pad=id.endsWith('crlf')?'\r\n':id.endsWith('whitespace')?'  ':'';
                cases.push(pad+JSON.stringify(body)+pad);
                lines.push('Scenario: '+id+' '+index,"Given url baseUrl + '/"+index+"'","When method get","Then status 200");
                if(inlineSchemas) lines.push('* '+def.text,'"""',source,'"""');
                else {
                    fs.writeFileSync(path.join(cwd,index+'.js'),source);
                    lines.push("* def validateResponse = read('"+index+".js')");
                }
                const check=scenario.steps.find(s=>s.text.startsWith('assert validateResponse')).text.slice(7);
                lines.push('* assert ('+check+') == '+oracle);
            }
        }
        assert.equal(cases.length,128);
        if (!process.env.KARATE_TEST_JAR) return;
        await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
        fs.writeFileSync(path.join(cwd,'wire.feature'),lines.join('\n'));
        fs.writeFileSync(path.join(cwd,'karate-config.js'),"function fn(){return {baseUrl:'http://127.0.0.1:"+server.address().port+"'}}");
        const result=await exec('java',['-jar',path.resolve(process.env.KARATE_TEST_JAR),'run','-o','reports','wire.feature'],{cwd,timeout:120000,maxBuffer:16000000}).catch(e=>e);
        assert.equal(result.code || 0,0,(result.stdout+result.stderr).slice(-3500));
        assert.equal(hits.size,cases.length);
    } finally {server.close();fs.rmSync(cwd,{recursive:true,force:true});}
}}];

module.exports.push({name:'Round 7 pre-request credentials do not enter source or evidence',run(){
    const api=require('../../out/generation/adapters/postman');
    for (const field of ['password','parcel']) {
        const collection={info:{name:'probe'},item:[{name:'send',
            event:[{listen:'prerequest',script:{exec:["pm.environment.set('ordinary','CANARY');"]}}],
            request:{method:'POST',url:{raw:'https://example.test/items',host:['example','test'],path:['items']},
                body:{mode:'raw',raw:JSON.stringify({[field]:'{{ordinary}}'})}}}]};
        const plan=api.buildPostmanModel(collection,null,{config:require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG,collectionName:'probe'});
        const text=JSON.stringify([plan.features,plan.files]);
        assert.equal(text.includes('CANARY'),field==='parcel');
        assert.equal(api.redactedCollectionText(collection).includes('CANARY'),field==='parcel');
        if(field==='password') assert.match(text,/karate.sysenv/);
    }
}});

module.exports.push({name:'T01 manual draft and sanitized evidence omit later same-line credential assignments',run(){
    const api=require('../../out/generation/adapters/postman');
    const {InputSanitizer}=require('../../out/services/InputSanitizer');
    const {renderFeature}=require('../../out/generation/render/FeatureRenderer');
    const config=require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG;
    const script="pm.environment.set('field','password'); pm.environment.set('ordinary','SYNTHETIC_07_DYNAMIC_RAW');";
    for (const exec of [[script],script]) {
        const collection={
            info:{name:'dynamic-raw-key-pre'},variable:[{key:'field',value:'old'}],
            item:[{name:'dynamic-raw-key-pre',request:{
                method:'POST',url:'http://127.0.0.1:44795/dynamic-raw-key-pre',
                body:{mode:'raw',raw:'{"{{field}}":"{{ordinary}}"}',options:{raw:{language:'json'}}}
            },event:[
                {listen:'test',script:{exec:['pm.response.to.have.status(200);']}},
                {listen:'prerequest',script:{exec}}
            ]}]
        };
        const plan=api.buildPostmanModel(collection,null,{config,collectionName:collection.info.name});
        const feature=renderFeature(plan.features[0].feature,{style:config.style});
        const evidence=api.redactedCollectionText(collection);
        assert.match(feature,/@ignore/);
        assert.match(feature,/A pre-request assignment requires manual conversion/);
        assert.match(feature,/karate\.sysenv\('ORDINARY', ''\)/);
        assert.match(feature,/unresolvedCredential/);
        for (const output of [feature,JSON.stringify(plan),evidence,InputSanitizer.sanitizeSpec(evidence)]) {
            assert.doesNotMatch(output,/SYNTHETIC_07_DYNAMIC_RAW/);
        }
    }
}});

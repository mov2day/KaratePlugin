const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cases = [];
const test = (name,run) => cases.push({name:'Retest '+name,run});
const service = p => require('../../out/services/'+p);

test('D01–08 compare both generated modes to expanded schema oracle', async () => {
    const {buildOpenApiModel} = require('../../out/generation/adapters/openapi');
    const {planOpenApi} = require('../../out/generation/plan/OpenApiPlanner');
    const config = structuredClone(require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG);
    Object.assign(config.scenarios,{responseChecks:'contract',crud:false,categories:['positive']});
    config.data.externalize=false;
    const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'expanded-schema-'));
    const lines=['Feature: generated validators'];
    let evaluated=0, markers=0;
    try {
        for (const {id,schema,body,oracle} of [...require('../fixtures/generation/deep-response-pairs.json'), ...require('../fixtures/generation/round4-pairs.json'), ...require('../fixtures/generation/round5-pairs.json'), ...require('../fixtures/generation/round6-pairs.json')]) {
            for (const inlineSchemas of [false,true]) {
                const model=buildOpenApiModel({openapi:'3.1.0', paths:{'/probe':{get:{responses:{200:{content:{'application/json':{schema}}}}}}}},'probe');
                const plan=planOpenApi(model,config,{inlineSchemas});
                const scenario=plan.features[0].feature.scenarios[0];
                assert.ok(!scenario.draftReason,id);
                const fn=plan.files.find(f=>f.path.endsWith('.js'))?.content ?? scenario.steps.find(t=>t.text==='def validateResponse =')?.docString;
                if (!fn) {
                    assert.ok(['control','format-email-invalid','email-format','uuid-format','nested-uuid','root-true','maxLength-unicode','maxLength-combining'].includes(id),id);
                    markers++;
                    continue;
                }
                // The product uses a 10-digit multipleOf tolerance. The strict oracle uses binary remainder.
                const expected=id==='multi-of-floating' ? true : oracle;
                assert.equal(new Function('return ('+fn+')')()(body),expected,id);
                const i=evaluated++;
                // Reading .json through Karate evaluates embedded expressions such as #(1+1).
                // Parse raw text so the validator receives the same data as an HTTP response.
                fs.writeFileSync(path.join(cwd,i+'.txt'),JSON.stringify(body));
                lines.push('Scenario: '+id+' '+i);
                if (inlineSchemas) {lines.push('* def validateResponse =','"""',fn,'"""');}
                else {
                    fs.writeFileSync(path.join(cwd,i+'.js'),fn);
                    lines.push("* def validateResponse = read('"+i+".js')");
                }
                // A Karate def also interpolates expressions in assigned objects.
                lines.push("* assert validateResponse(JSON.parse(read('"+i+".txt'))) == "+expected);
            }
        }
        assert.equal(evaluated,428);
        assert.equal(markers,32);
        if (process.env.KARATE_TEST_JAR) {
            fs.writeFileSync(path.join(cwd,'expanded.feature'),lines.join('\n'));
            const r=require('node:child_process').spawnSync('java',['-jar',path.resolve(process.env.KARATE_TEST_JAR),'run','-o','reports','expanded.feature'],
                {cwd,encoding:'utf8',timeout:120000,maxBuffer:16000000});
            assert.equal(r.status,0,(r.stdout+r.stderr).slice(-2000));
            assert.match(r.stdout+r.stderr,new RegExp('passed:\\s*' + evaluated + '\\b'));
        }
    } finally {fs.rmSync(cwd,{recursive:true,force:true});}
});
test('D12 encoded, nested and XML credentials',()=>{
    for (const raw of ['%63redential=canary','auth[credential]=canary','auth%5Bpassword%5D=canary','client_credential=canary',
        '<x credential="canary"/>','<s:credential>canary</s:credential>']) {
        assert.doesNotMatch(service('scout/privacy').sanitizeBody(raw),/canary/);
    }
});
test('D16–18 JSON values stay literal independently of object key order',()=>{
    const a=service('workbench/AssertionBuilder'), adv=service('workbench/AdvancedAssertions');
    const value={state:'#number',id:1};
    for (const [step,wrap] of [[a.matchStep([],value,'value'),v=>v],
        [adv.advancedStepFor('contains',[],[value],JSON.stringify(value),{secret:false}),v=>[v]]]) {
        const check=new Function('response','return '+step.slice(7));
        assert.ok(check(wrap({id:1,state:'#number'})));
        assert.ok(!check(wrap({id:1,state:42})));
    }
    assert.match(adv.advancedStep('oneOf',[],'[warehouse]','[warehouse]'),/warehouse/);
});
test('D19 independently scoped Examples tables',async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'examples-'));
    try {
        const f=path.join(dir,'sample.feature');
        fs.writeFileSync(f,"Feature: f\nScenario Outline: example\nGiven path '<route>'\nWhen method get\n@ignore\nExamples:\n| route |\n| ignored |\nExamples:\n| route | n |\n| first | x |\nExamples:\n| n | route |\n| x | second |");
        const analyzer=new (service('coverageAnalyzer').CoverageAnalyzer)();
        for(const name of ['ignored','route','x','first','second']){
            assert.deepEqual(await analyzer.findMatchingScenarios({method:'GET',path:'/'+name},f),['first','second'].includes(name)?['example']:[],name);
        }
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('E149 point regenerated readers at unedited sidecars',()=>{
    const {OutputWriter}=require('../../out/generation/write/OutputWriter');
    const data=new Map([['src/data/input.json','edited']]);
    const api={exists:p=>data.has(p),write:(p,t)=>data.set(p,t),read:p=>data.get(p)};
    OutputWriter.write([{owner:'generated',path:'src/data/input.json',content:'{}'},
        {owner:'generated',path:'src/main.feature',content:"Feature: f\nScenario: send\n* def x = read('classpath:data/input.json')\n* def payload = \"read('classpath:data/input.json')\"\n* request { value: \"#(read('classpath:data/input.json').value)\" }"}],api,new Map(),{generatorVersion:'2.5.0'});
    assert.equal(data.get('src/data/input.json'),'edited');
    assert.match(data.get('src/main.feature'),/classpath:data\/input.generated.json/);
    assert.ok(data.get('src/main.feature').includes("#(read('classpath:data/input.generated.json').value)"));
    assert.ok(data.get('src/main.feature').includes(`payload = "read('classpath:data/input.json')"`));
});

test('D23 distinct services in a single recording retain separate evidence',()=>{
    const {runtimeCoverage,serviceBase}=service('recorder/RuntimeCoverage');
    const data={startedAt:123,complete:true,summary:{scenariosPassed:1,scenariosFailed:0},
        runtimes:[{file:'r.feature',status:'passed',steps:[{line:3,exchanges:['a','b'].map(host=>({
            request:{url:'https://'+host+'.test/orders',method:'GET'},response:{status:200}
        }))}]}]};
    const run=(host,type)=>runtimeCoverage(JSON.stringify({openapi:'3.1.0',paths:{'/orders':{get:{responses:{200:{content:{'application/json':{schema:{type}}}}}}}}}),data,serviceBase('https://'+host+'.test/')).evidence['GET /orders'];
    assert.equal(run('a','integer').evidenceStatus,'current');
    assert.equal(run('b','string').evidenceStatus,'current');
    assert.equal(run('a','string').evidenceStatus,'stale');
});
test('N07 N09 D09 extension order, trailing slash and actual union members',()=>{
    const api=new (service('graphql/GraphQLParser').GraphQLParser)().parseSDL(
        'extend schema { mutation: Update } schema { query: Root } type Root { message: [Item!]! } type Update { save: String! } type Parcel { id: ID! } type Box { name: String! } union Item = Parcel | Box');
    assert.deepEqual(api.mutations.map(m=>m.name),['save']);
    const plan=require('../../out/generation/adapters/graphql').buildGraphQLPlan(api,{endpointPath:'graphql/',config:require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG});
    const steps=plan.features.flatMap(f=>f.feature.scenarios.flatMap(s=>s.steps.map(x=>x.text)));
    assert.ok(steps.some(x=>x==="url baseUrl + '/graphql/'"));
    assert.ok(steps.some(x=>x.includes('Parcel') && x.includes('Box') && x.includes('includes')));
});
test('D14 D15 repeated form keys and unconverted assignments',()=>{
    const build = (pre,field="tag") => require('../../out/generation/adapters/postman').buildPostmanModel({
        info:{name:'forms'},variable:[{key:'field',value:field}],item:[{name:'send',
            event:[{listen:'test',script:{exec:['pm.response.to.have.status(200);']}},
                {listen:'prerequest',script:{exec:[pre]}}],
            request:{method:'POST',url:{raw:'https://example.test/items',host:['example','test'],path:['items']},
                body:{mode:'urlencoded',urlencoded:['a','b'].map(value=>({key:'{{field}}',value}))}}}]
    },null,{config:require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG,collectionName:'forms'}).features[0].feature.scenarios[0];
    assert.ok(build("pm.environment.set('field','NEW');").steps.some(s=>s.text.includes('[["NEW","a"],["NEW","b"]]')));
    for (const name of ['api_key','password']) {
        assert.doesNotMatch(JSON.stringify(build('',name).steps.map(s=>s.text)),/\"[ab]\"/);
    }
    assert.ok(build('').steps.some(s=>s.text.includes('[["tag","a"],["tag","b"]]')));
    assert.match(build("pm.environment.set('first','42'); pm.environment.set('second','43');").draftReason,/assignment/);
});
test('D20–22 parameter styles are serialized before Karate sees the request',()=>{
    const {buildOpenApiModel}=require('../../out/generation/adapters/openapi');
    const config=structuredClone(require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG);
    config.scenarios.categories=['positive'];
    const obj={role:'admin',name:'Alex'};
    const param=(name,location,style,explode,example)=>({name,in:location,style,explode,example,required:true,
        schema:Array.isArray(example)?{type:'array',items:{type:'string'}}:{type:'object',properties:{role:{type:'string'},name:{type:'string'}}}});
    for(const [style,explode,want] of [['simple',false,'a,b'],['label',false,'.a,b'],['label',true,'.a.b'],['matrix',true,';items=a;items=b']]){
        const parameters=[param('items','path',style,explode,['a','b']),param('filter','query','form',explode,obj),
            param('X-Items','header','simple',false,['a','b']),param('X-Filter','header','simple',true,obj)];
        const m=buildOpenApiModel({openapi:'3.1.0',paths:{'/probe/{items}':{get:{parameters,responses:{200:{description:'ok'}}}}}},'probe');
        const steps=require('../../out/generation/plan/OpenApiPlanner').planOpenApi(m,config).features[0].feature.scenarios[0].steps.map(s=>s.text);
        for(const step of ["def items = '"+want+"'", "header X-Items = 'a,b'", "header X-Filter = 'role=admin,name=Alex'",
            'params '+JSON.stringify(explode?obj:{filter:'role,admin,name,Alex'})]) assert.ok(steps.includes(step),JSON.stringify(steps));
    }
});
test('Round 4 multipart and XML privacy',()=>{
    for (const body of ['--xyz\r\nContent-Disposition: form-data; name="password"\r\n\r\ncanary\r\n--xyz--',
        '<ns:credential><![CDATA[canary]]></ns:credential>', '<ns:credential><id>canary</id></ns:credential>']) {
        assert.doesNotMatch(service('scout/privacy').sanitizeBody(body),/canary/);
    }
});
test('Round 4 literal membership and duplicates',()=>{
    for (const mode of ['containsOnly','containsAny']) {
        const step=service('workbench/AdvancedAssertions').advancedStep(mode,[],['#number'],'["#number","#number"]');
        const check=new Function('response','return '+step.slice(7));
        assert.equal(check(['#number','#number']),true);
        assert.equal(check(['#number']),mode==='containsAny');
        assert.equal(check([42,42]),false);
    }
});
test('Round 5 multipart preambles, encoded names and nested JSON',()=>{
    for (const [field,data] of [['%70assword','canary'],['metadata','{"password":"canary"}']]) {
        const input = 'preamble\r\n--xyz\r\nContent-Disposition: form-data; name="'+field+'"\r\n\r\n'+data+'\r\n--xyz--';
        assert.doesNotMatch(service('scout/privacy').sanitizeBody(input),/canary/);
    }
});
test('Round 5 effective Postman keys guard generated steps and collection evidence',()=>{
    const api=require('../../out/generation/adapters/postman');
    for (const [field,pre] of [['api_key',''],['old',"pm.environment.set('field','password');"],['old',"pm.environment.unset('field');"],['old',"pm.environment.set('field','new');"]]) {
        const collection={info:{name:'probe'},variable:[{key:'field',value:field}],item:[{name:'send',
            event:[{listen:'prerequest',script:{exec:[pre]}}],
            request:{method:'POST',url:{raw:'https://example.test/items?{{field}}=canary',host:['example','test'],path:['items']},
                header:[{key:'{{field}}',value:'canary'}],body:{mode:'raw',raw:'{"{{field}}":"canary"}'}}}]};
        const plan=api.buildPostmanModel(collection,null,{config:require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG,collectionName:'probe'});
        const scenario=plan.features[0].feature.scenarios[0];
        const steps=scenario.steps.flatMap(s=>[s.text,s.docString]).join('\n');
        assert.doesNotMatch(api.redactedCollectionText(collection),/canary/);
        if (pre.includes("'new'")) {
            for(const step of ['param new','header new','"new": "canary"']) assert.ok(steps.includes(step),steps);
        } else {
            assert.doesNotMatch(steps,/canary/);
            if(pre.includes('unset')) assert.ok(scenario.draftReason);
        }
    }
});
test('Round 6 credential reference tracing and multipart names',()=>{
    const api=require('../../out/generation/adapters/postman');
    for (const field of ['password','parcel']) {
        const collection={info:{name:'probe'},variable:[{key:'field',value:field},{key:'plain',value:'CANARY'}],item:[{name:'send',
            request:{method:'POST',url:{raw:'https://example.test/items',host:['example','test'],path:['items']},
                body:{mode:'formdata',formdata:[{key:'{{field}}',value:'{{plain}}',type:'text'}]}}}]};
        const plan=api.buildPostmanModel(collection,null,{config:require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG,collectionName:'probe'});
        const text=JSON.stringify([plan.features,plan.files]);
        assert.equal(text.includes('CANARY'),field==='parcel');
        assert.equal(api.redactedCollectionText(collection).includes('CANARY'),field==='parcel');
        assert.ok(text.includes(field));
        assert.doesNotMatch(text,/\{\{field\}\}/);
    }
    const input='--xyz\r\nContent-Disposition: form-data; name="password"\r\n\r\nbefore--xyzCANARY\r\n--xyz--';
    assert.doesNotMatch(service('scout/privacy').sanitizeBody(input),/CANARY/);
});
module.exports = cases;

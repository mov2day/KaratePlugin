const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const service = p => require('../../out/services/' + p);
const cases = [];
const check = (name, run) => cases.push({name:'PR27 ' + name, run});
check('E01 E06 E07 E08 literal paths, comments and shorthand safety', () => {
    const {indexUnit, Index, matchOperation} = service('language/Index');
    const {renamePlan} = service('language/Checks');
    const file = path.resolve('input.feature');
    const unit = indexUnit(file, "Feature: input\nScenario: send\n* def amount = 5 // read('absent.feature')\n* def body = ({ amount })\nGiven path '/'\nWhen method get\nGiven path 'hidden', 'me'\nWhen method delete");
    assert.equal(unit.links.length,0);
    const index = new Index();
    index.units.set(file, unit);
    assert.throws(() => renamePlan(index,unit.symbols.find(s=>s.name==='amount'),'quantity'), /safe rename/);
    const contract = service('language/Contracts').contract(JSON.stringify({openapi:'3.1.0',paths:{'/':{get:{}},'/hidden/me':{},'/hidden/{id}':{delete:{}}}}));
    assert.deepEqual(unit.requests.map(r=>matchOperation(r,contract).map(o=>o.key)),[['GET /'],[]]);
});
check('E02 filtered legacy metadata cannot prove additions', () => {
    const {SpecDiffAnalyzer} = service('specDiffAnalyzer');
    const diff = new SpecDiffAnalyzer().compareTracked({specHash:'old',endpoints:[]},{hash:'sha256:new',operations:[{key:'POST /items'}]});
    assert.equal(diff.added.length,0);
    assert.match(diff.summary,/unknown/i);
});
check('E13 E14 preserve payload spaces and ignore flags', () => {
    const {parseFeature} = service('workbench/GherkinSteps');
    const parsed = parseFeature('Feature: f\n@ignore\nScenario: hidden\n* method delete\nScenario: visible\n* text body =\n"""\nA  \nB\n"""');
    assert.equal(parsed.scenarios[0].ignored,true);
    assert.ok(!parsed.scenarios[1].ignored);
    assert.match(parsed.scenarios[1].steps[0].text,/A  \nB/);
});
check('E16–E19 E25 E27 E31 E32 numeric, tuple and array samples', () => {
    const {valueFor:v} = require('../../out/generation/plan/dataFactory');
    assert.equal(v({type:'integer',multipleOf:5}) % 5,0);
    assert.equal(v({type:'integer',minimum:2.5}),3);
    assert.equal(v({type:'integer',maximum:-1.5}),-2);
    const n=v({type:'number',exclusiveMinimum:.1,exclusiveMaximum:.2});
    assert.ok(n > .1 && n < .2);
    assert.equal(v({type:'integer',example:1,minimum:5,default:5}),5);
    assert.equal(v({type:'null'}),null);
    assert.equal(new Set(v({type:'array',items:{type:'integer'},minItems:6,uniqueItems:true})).size,6);
    assert.deepEqual(v({type:'array',maxItems:0}),[]);
    assert.deepEqual(v({type:'array',prefixItems:[{const:'a'},{const:2}],minItems:2,items:false}),['a',2]);
    assert.deepEqual(v({type:'array',contains:{const:42}}),[42]);
});
check('E71 E72 payload text survives migration', () => {
    const input = "Feature: demo\nScenario: payload\n* def body = { scope: 'caller', enabled: true, tag: '@parallel=false' }";
    assert.equal(service('KarateV2Migrator').KarateV2Migrator.migrate(input).content,input);
});
check('E82 E83 nested and deep values cannot expose credentials', () => {
    let v = {password:'private-canary'};
    assert.ok(!service('workbench/AssertionBuilder').literal(v).includes('private-canary'));
    for (let i=0;i<30;i++) v={node:v};
    assert.ok(!JSON.stringify(service('workbench/Redaction').maskDeep(v)).includes('private-canary'));
});
check('E91 E160 repairs preserve scenario tags and reject extra scenarios', () => {
    const locator = new (service('ci/ScenarioLocator').ScenarioLocator)();
    const input = 'Feature: demo\n@a\nScenario: a\n* print 1\n@b\nScenario: b\n* print 2';
    assert.equal(locator.replace(input,{name:'a'},'Scenario: a\n* print 3'),input.replace('print 1','print 3'));
    assert.equal(locator.replace(input,{name:'a'},'Scenario: a\n* print 3\nScenario: c'),undefined);
});
check('E135 incomplete or unknown bundle cannot count as complete', () => {
    const {parseRunBundle:parse} = service('recorder/RunBundle');
    for (const version of ['1','10']) assert.equal(parse(JSON.stringify({schema:'karate-run-bundle/'+version,complete:true,runtimes:[{id:'r',steps:[{exchanges:[{}]}]}]})),undefined);
    assert.equal(parse(JSON.stringify({schema:'karate-run-bundle/10',runtimes:[]})),undefined);
});
check('E143–E146 only executable, correlated requests count', async () => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'coverage-'));
    try {
        const f=path.join(dir,'sample.feature');
        fs.writeFileSync(f,"Feature: f\n@ignore\nScenario: muted\nGiven path 'orders'\nWhen method delete\nScenario: deleteOrder\nGiven path 'orders'\nWhen method get\nGiven path 'other'\nWhen method delete\nScenario Outline: actual\nGiven path 'orders'\nWhen method delete\nExamples:\n| n |\n| 1 |");
        const analyzer = new (service('coverageAnalyzer').CoverageAnalyzer)();
        assert.deepEqual(await analyzer.findMatchingScenarios({method:'DELETE',path:'/orders',operationId:'deleteOrder'},f,false),['actual']);
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
check('E183 E184 schema strings survive sanitization while secrets do not', () => {
    const {InputSanitizer} = service('InputSanitizer');
    const raw = {one:'start /*',two:'*/ end',body:{password:'raw-canary'}};
    const output = JSON.parse(InputSanitizer.sanitizeSpec(JSON.stringify(raw)));
    assert.equal(output.two,raw.two);
    assert.ok(!JSON.stringify(output).includes('raw-canary'));
});
check('E12 aggregate success requires corroborating counts', () => {
    const {missingFromReport} = service('execution/ReportCompleteness');
    const report = {status:'success',summary:{totalScenarios:58,failed:0}};
    assert.match(missingFromReport(report,'missing',Date.now(),undefined,true), /Cannot verify/);
    const recording = {summary:{scenariosPassed:66,scenariosFailed:0}};
    assert.match(missingFromReport(report,'missing',Date.now(),recording,true), /66 scenarios/);
    recording.summary.scenariosPassed = 58;
    assert.equal(missingFromReport(report,'missing',Date.now(),recording,true),undefined);
});
check('E98 mixed CI logs keep failing feature, scenario and request together', () => {
    const extractor = new (service('ci/CiFailureExtractor').CiFailureExtractor)();
    extractor.collectCandidateTexts = () => ['features/healthy.feature:3\nScenario: healthy control\n> GET http://localhost/healthy\n< 200\nactual failure features/broken.feature:19\nScenario: checkout rejected\n> POST http://localhost/orders\n< 500\nstatus code was: 500, expected: 201'];
    const r = extractor.extract({jobs:[],run:{id:5}});
    assert.deepEqual([r.featurePath,r.scenarioLine,r.scenarioName,r.httpRequest.method],['features/broken.feature',19,'checkout rejected','POST']);
});
check('E103–106 header bounds, optional Location and no invented page size', () => {
    const {responseChecksFor} = require('../../out/generation/plan/ResponseChecks');
    const checks = responseChecksFor({method:'GET'}, {status:'201',schema:{type:'array',minItems:3},contentType:'application/json',
        headers:[{name:'Location',required:false},{name:'X-Parcel-State',required:true},{name:'X-Total-Count',required:true,schema:{type:'integer',maximum:10}}]},
        {mode:'contract',requestParams:{size:2}});
    assert.deepEqual(checks.slice(0,3),["match header Content-Type == '#regex (?i)application/json *(;.*)?'","match header Location == '##string'","match header X-Parcel-State == '#string'"]);
    assert.match(checks[3], /Number\(_\) <= 10/);
    assert.deepEqual(checks.slice(4),['assert response.length >= 3']);
});
check('E111 an unrelated numeric path is never auto-confirmed', () => {
    const {inferDependencies} = service('scout/JourneyModel');
    const links = inferDependencies([{id:'order',url:'https://test/orders',response:{body:{id:42}}},{id:'customer',url:'https://test/customers/42'}]);
    assert.equal(links.length,1);
    assert.equal(links[0].confirmed,false);
});

check('N01–06 standalone response validators agree with 25 independent valid/invalid pairs', () => {
    const {responseValidator} = require('../../out/generation/plan/ResponseValidator');
    const pairs = require('../fixtures/generation/response-pairs.json');
    assert.equal(pairs.length, 50);
    for (const {id,schema,body,oracle} of pairs) {
        const source = responseValidator(schema);
        assert.ok(source, id);
        const validate = new Function('return (' + source + ')')();
        assert.equal(validate(body),oracle,id + ' ' + JSON.stringify(body));
    }
});
check('E16 E19–22 response constraints are enforced jointly', () => {
    const {responseValidator, needsValidator} = require('../../out/generation/plan/ResponseValidator');
    for (const [schema,good,bad] of [
        [{type:'number',multipleOf:0.1}, 0.3, 0.31],
        [{type:'string',pattern:'^[a-z]+$',maxLength:3},'abc','abcd'],
        [{type:'object',maxProperties:1,required:['a']},{a:1},{a:1,b:2}],
        [{type:'object',required:['a']},{a:1},{}],
        [{type:'array',uniqueItems:true},[{a:1},{a:2}],[{a:1,b:2},{b:2,a:1}]]
    ]) {
        assert.ok(needsValidator(schema));
        const validate = new Function('return (' + responseValidator(schema) + ')')();
        assert.equal(validate(good),true);
        assert.equal(validate(bad),false);
    }
});
check('E76 E77 E81 literal macros, UUID mixtures and commas', () => {
    const a=service('workbench/AssertionBuilder'), adv=service('workbench/AdvancedAssertions');
    const arr=['7c9e6679-7425-40de-944b-e07fc1f90ae7','ordinary'];
    assert.match(a.schemaStep([],arr),/#string/);
    assert.match(adv.advancedStep('eachType',[],arr),/#string/);
    assert.match(adv.advancedStep('oneOf',['s'],'Seattle, WA','Seattle, WA'),/Seattle, WA/);
    assert.doesNotMatch(a.matchStep(['s'],'#(1+1)','value'),/#\(/);
});
check('E146 literal route from outline Examples matches only its operation',async()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'outline-'));
    try {
        const f=path.join(dir,'sample.feature');
        fs.writeFileSync(f,"Feature: f\nScenario Outline: example\nGiven url baseUrl\nAnd path '<route>'\nWhen method get\nThen status 200\nExamples:\n| route |\n| outline |");
        const analyzer = new (service('coverageAnalyzer').CoverageAnalyzer)();
        assert.deepEqual(await analyzer.findMatchingScenarios({method:'GET',path:'/outline'},f),['example']);
        assert.deepEqual(await analyzer.findMatchingScenarios({method:'GET',path:'/other'},f),[]);
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
check('E112 form credentials are removed without hiding public fields',()=>{
    const text=service('scout/privacy').sanitizeBody('sort=asc&credential=hide-this&limit=1');
    assert.doesNotMatch(text,/hide-this/);
    assert.match(text,/sort=asc.*limit=1/);
});
check('N07–09 GraphQL extensions, code points and path suffixes',()=>{
    const gql=require('../../out/generation/adapters/graphql');
    const api=new (service('graphql/GraphQLParser').GraphQLParser)().parseSDL(String.raw`
        schema { query: Root }
        extend schema { mutation: Update }
        type Root { message(note: String = "\u{1F642}"): String }
        type Update { save: Boolean }
    `);
    assert.deepEqual(api.queries.map(q=>q.name),['message']);
    assert.deepEqual(api.mutations.map(q=>q.name),['save']);
    const endpointPath=gql.splitEndpointUrl('https://example.test/api/').endpointPath;
    assert.equal(endpointPath,'api/');
    const plan=gql.buildGraphQLPlan(api,{endpointPath,config:require('../../out/generation/config/GeneratorConfig').DEFAULT_GENERATOR_CONFIG});
    assert.match(JSON.stringify(plan.features), /🙂/);
    assert.match(JSON.stringify(plan.features), /url baseUrl \+ '\/api\/'/);
});
check('E133 a second evaluation of a recording cannot silently reset its baseline',()=>{
    const {runtimeCoverage,serviceBase}=service('recorder/RuntimeCoverage');
    const base=serviceBase('https://example.org/');
    const data={startedAt:123,complete:true,summary:{scenariosPassed:1,scenariosFailed:0},
        runtimes:[{file:'r.feature',status:'passed',steps:[{line:3,exchanges:[{request:{url:base.href+'books',method:'GET'},response:{status:200}}]}]}]};
    const run=type=>runtimeCoverage(JSON.stringify({openapi:'3.1.0',paths:{'/books':{get:{responses:{200:{content:{'application/json':{schema:{type}}}}}}}}}),data,base).evidence['GET /books'];
    assert.equal(run('string').evidenceStatus,'current');
    assert.equal(run('integer').evidenceStatus,'stale');
    assert.equal(run('string').evidenceStatus,'current');
});
if (process.env.KARATE_TEST_JAR) {
    check('N01–06 execute the complete validator matrix with the native Karate engine',()=>{
        const {spawnSync}=require('node:child_process');
        const {responseValidator}=require('../../out/generation/plan/ResponseValidator');
        const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'karate-response-pairs-'));
        try {
            const lines=['Feature: generated response validators'];
            const pairs=require('../fixtures/generation/response-pairs.json');
            pairs.forEach(({id,schema,body,oracle},i)=>{
                fs.writeFileSync(path.join(cwd,i+'.js'),responseValidator(schema));
                fs.writeFileSync(path.join(cwd,i+'.json'),JSON.stringify(body));
                lines.push('Scenario: '+id+' '+i,"* def validateResponse = read('"+i+".js')",
                    "* def sample = read('"+i+".json')","* assert validateResponse(sample) == "+oracle);
            });
            fs.writeFileSync(path.join(cwd,'matrix.feature'),lines.join('\n'));
            const r=spawnSync('java',['-jar',path.resolve(process.env.KARATE_TEST_JAR),'run','-o','reports','matrix.feature'],
                {cwd,encoding:'utf8',timeout:90000});
            assert.equal(r.status,0,r.stdout+r.stderr);
            assert.match(r.stdout+r.stderr,/passed:\s*50\b/);
        } finally {fs.rmSync(cwd,{recursive:true,force:true});}
    });
}
module.exports = cases;

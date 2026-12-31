const fs=require('node:fs');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'kw-row-'));
try {
    const jar=process.env.KARATE_TEST_JAR;
    fs.writeFileSync(path.join(dir,'probe.feature'),['Feature: row','Scenario Outline: same name','* match <id> == 2','Examples:','| id |','| 1 |','| 2 |',''].join('\n'));
    for(const line of [7,2]){
        const output='report'+line;
        const result=require('node:child_process').spawnSync('java',['-cp',jar,'com.intuit.karate.Main','probe.feature:'+line,'--output',output,'-f','cucumber:json'],{cwd:dir,encoding:'utf8',timeout:30000});
        console.log('Synthetic selection',line,result.status,result.stdout.slice(-700),result.stderr.slice(-400));
        for(const file of fs.readdirSync(dir,{recursive:true}).filter(f=>f.startsWith(output)&&f.endsWith('.json'))){
            console.log(file,fs.readFileSync(path.join(dir,file),'utf8').slice(0,1600));
        }
    }
}finally{fs.rmSync(dir,{recursive:true,force:true});}

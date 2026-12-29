// The only executable on PATH is this local Node stub. It runs the exact inline
// peer program with an in-memory fetch double and no Docker daemon or sockets.
export const cli = `#!${process.execPath}
const fs = require('node:fs');
const check = require('node:assert/strict');
const [verb,...args] = process.argv.slice(2);
const file = (name) => __dirname + '/' + name;
const mode = fs.readFileSync(file('mode'),'utf8');
const id = 'a'.repeat(64);
if(verb==='compose'){
  console.log(JSON.stringify({name:'probe',services:{api:{networks:{net:null},environment:{SES_ENDPOINT:'blocked'}}},networks:{net:{name:'probe_net',internal:mode!=='public' && mode!=='wide'}}}));
} else if (verb==='ps') {
  check.deepEqual(args,['--quiet','--no-trunc','--filter','label=com.docker.compose.project=bb-test','--filter','label=com.docker.compose.service=bb-mock-ses']);
  if(mode!=='absent') console.log(id);
  if(mode==='duplicate') console.log('b'.repeat(64));
} else if(verb==='port'){
  check.deepEqual(args,[id,'9090/tcp']);
  console.log(mode==='wide'?'0.0.0.0:11999':'127.0.0.1:11999');
} else if(verb==='exec' || verb==='peer'){
  if(mode==='remote-wait' && verb==='exec'){
    // The CLI is disposable. The simulated peer keeps its own lifetime, pipes
    // and environment and must exit even when the host kills that CLI.
    check.equal(process.env.SSH_AUTH_SOCK,file('agent.sock'));
    check(!JSON.stringify(args).includes(file('agent.sock')));
    const child=require('node:child_process').spawn(process.execPath,[__filename,'peer',...args],
      {stdio:['pipe','ignore','ignore'],shell:false,env:{}});
    child.stdin.end(fs.readFileSync(0));
    child.once('exit',()=>process.exit(23));
    return;
  }
  if(verb==='peer') check.equal(process.env.SSH_AUTH_SOCK,undefined);
  if(mode==='replaced'){fs.appendFileSync(file('execs'),args[1]);process.exit(1)}
  fs.appendFileSync(file('execs'),'x');
  check.deepEqual(args.slice(0,-1),['-i',id,'node','--input-type=module','--eval']);
  check.equal(args.length,6);
  const dir=file('.blackbox/tmp/');
  const services=JSON.parse(fs.readFileSync(dir+fs.readdirSync(dir)[0])).services;
  const peer=services['bb-mock-ses'];
  check.equal(services.api.environment.SES_ENDPOINT,'http://bb-mock-ses:8080');
  check.equal(peer.ports,undefined);
  const token=peer.environment.BLACKBOX_MOCK_TOKEN;
  check(!JSON.stringify(args).includes(token));
  check(!JSON.stringify(args).includes('body-canary'));
  check(!JSON.stringify(process.env).includes(token));
  check.equal(process.env.BLACKBOX_MOCK_TOKEN,undefined);
  process.env.BLACKBOX_MOCK_TOKEN=mode==='wrong-session'?'x'.repeat(64):token;
  process.env.BLACKBOX_MOCK_NAME=mode==='wrong-name'?'foreign':'ses';
  if(mode==='exit') {console.error('secret-canary');process.exit(23)}
  global.fetch = async (url,options)=>{
    fs.appendFileSync(file('requests'),url+'\\n');
    check.equal(options.redirect,'error');
    check.equal(options.headers.authorization,'Bearer '+token);
    check.equal(options.method,url.endsWith('/calls')?'GET':'POST');
    if(mode==='lost' || mode==='bad-ack'){
      fs.writeFileSync(file('accepted'),'yes');
      if(mode==='lost')process.exit(23);
      return Response.json({configured:false});
    }
    if(mode==='wait'||mode==='remote-wait'){
      process.once('exit',code=>fs.writeFileSync(file('peer-exit'),code+':'+process.uptime()));
      // A pending Promise alone will not keep Node alive. Exit 73 is a test
      // backstop if the production timer disappears.
      return new Promise(()=>setTimeout(()=>process.exit(73),6500));
    }
    if(mode==='hold-read'){
      check(url.endsWith('/calls'));
      await new Promise(resolve=>{
        const timer=setInterval(()=>{
          if(fs.existsSync(file('release'))){clearInterval(timer);resolve()}
        },10);
      });
    }
    if(mode==='invalid-reset'){
      check(url.endsWith('/reset'));
      return Response.json({total:1,omitted:0,calls:[]});
    }
    if(mode==='redirect') return new Response(null,{status:307});
    if(mode==='large') return new Response(' '.repeat(32769)+JSON.stringify({total:0,omitted:0,calls:[]}));
    if(url==='http://127.0.0.1:9090/use'){
      check.equal(JSON.parse(options.body).response.body.message,'body-canary');
      return Response.json({configured:true});
    }
    check(['http://127.0.0.1:9090/calls','http://127.0.0.1:9090/reset'].includes(url));
    if(url.endsWith('/reset')) check.equal(options.body,'{}');
    return Response.json({total:0,omitted:0,calls:[]});
  };
  import('data:text/javascript;base64,'+Buffer.from(args.at(-1)).toString('base64')).catch(()=>process.exit(9));
} else process.exit(42);
`;

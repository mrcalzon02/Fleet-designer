import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
const title='Cargo spine replacement batch';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(label, fn, ok, n=60){
  let value, lastError;
  for(let i=0;i<n;i++){
    try { value=await fn(); if(ok(value)) return value; } catch(e){ lastError=e; }
    await wait(500);
  }
  throw Error(label+' not observed: '+JSON.stringify(value), {cause:lastError});
}
const target = await until('packaged Electron page', async()=>{
  const r=await fetch('http://127.0.0.1:49231/json/list', {signal:AbortSignal.timeout(1500)});
  return (await r.json()).find(t=>t.type==='page' && t.url.startsWith('file:///') && /\/dist\/index\.html(?:[?#]|$)/.test(t.url));
}, Boolean, 120);
const endpoint=new URL(target.webSocketDebuggerUrl);
assert.ok(['127.0.0.1','localhost'].includes(endpoint.hostname));
const socket=new WebSocket(endpoint.href);
await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('CDP socket timeout')),10000);
  socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
  socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('CDP socket failed'));},{once:true});
});
let serial=0;
function cmd(method, params={}){
  const id=++serial;
  return new Promise((resolve,reject)=>{
    function receive({data}){
      const msg=JSON.parse(data);
      if(msg.id!==id) return;
      clearTimeout(timer);socket.removeEventListener('message',receive);
      msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
    }
    const timer=setTimeout(()=>{socket.removeEventListener('message',receive);reject(Error(method+' timeout'));},10000);
    socket.addEventListener('message',receive);
    socket.send(JSON.stringify({id,method,params}));
  });
}
async function evalPage(fn,...args){
  const r=await cmd('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',returnByValue:true});
  if(r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
  return r.result.value;
}
const state=()=>evalPage(name=>{
  const card=[...document.querySelectorAll('.data-card')].find(e=>e.querySelector('strong')?.textContent.trim()===name);
  const fields=[...document.querySelectorAll('[aria-label="company status"] span')].map(x=>x.textContent);
  const cash=fields.find(s=>s.startsWith('Cash:'))?.match(/-?\d[\d,]*(?:\.\d+)?/)?.[0];
  return {text:card?.innerText??'',status:card?.className??'',qty:card?.querySelector('input[type=number]')?.value??null,
    canDeliver:[...(card?.querySelectorAll('button')??[])].some(e=>e.textContent.trim()==='Deliver Verified Stock'&&!e.disabled),
    cycle:Number(fields.find(s=>s.startsWith('Cycle:'))?.slice(6)),cash:cash?Number(cash.replaceAll(',','')):null};
},title);
async function click(label, scoped=true){
  const point=await evalPage((name,button,scope)=>{
    const root=scope?[...document.querySelectorAll('.data-card')].find(e=>e.querySelector('strong')?.textContent.trim()===name):document;
    const node=[...(root?.querySelectorAll('button')??[])].find(e=>e.textContent.trim()===button&&!e.disabled);
    if(!node) throw Error('Unavailable button '+button);
    node.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    const box=node.getBoundingClientRect();
    const x=box.left+box.width/2,y=box.top+box.height/2;
    if(!node.contains(document.elementFromPoint(x,y))) throw Error('Non-clickable button '+button);
    return {x,y};
  },title,label,scoped);
  for(const type of ['mousePressed','mouseReleased']) await cmd('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
}
try {
  await until('startup cycle 7',state,x=>x?.cycle===7&&/verified delivered 0\/2/i.test(x.text));
  await click('Promise CS-A Modular Cargo Spine');
  await until('accepted design',state,x=>x?.status.split(' ').includes('accepted')&&x.text.includes('CS-A Modular Cargo Spine'));
  await click('Queue Promised Goods');
  await until('queued production',state,x=>/Production run: (queued|active)/i.test(x?.text??''));
  await click('Advance Cycle',false);
  const before=await until('two reserved units at cycle 8',state,x=>x?.cycle===8&&x.canDeliver&&x.qty==='2'&&/2 available/i.test(x.text));
  await click('Deliver Verified Stock');
  const after=await until('fulfilled contract',state,x=>x?.status.split(' ').includes('fulfilled')&&/verified delivered 2\/2/i.test(x.text));
  assert.ok(Number.isFinite(before.cash)&&Number.isFinite(after.cash));
  const cashCredit=after.cash-before.cash;
  assert.ok([2100000,1512000].includes(cashCredit),'Unexpected payout '+cashCredit);
  assert.equal(after.canDeliver,false);
  assert.doesNotMatch(after.text,/Verified stock ready/);
  assert.match(after.text,/Delivery manifest entries: 1\b/);
  await wait(500);
  assert.deepEqual(await state(),after);
  await mkdir('fleet-native-proof',{recursive:true});
  const shot=await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile('fleet-native-proof/fleet-delivery.png',Buffer.from(shot.data,'base64'));
  await writeFile('fleet-native-proof/fleet-delivery.json',JSON.stringify({before,after,cashCredit},null,2));
  console.log('Packaged UI delivered 2/2 at cycle 8; one cash credit '+cashCredit);
} finally {socket.close();}

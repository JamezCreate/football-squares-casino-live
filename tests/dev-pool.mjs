// Run with node --test tests/weekly-pool.mjs on Node 24. Never contacts Vercel.
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const store = `let data;
 export class BlobPreconditionFailedError extends Error {}
 export async function get(){return data && {stream:data,blob:{etag:'mock'}}}
 export async function put(key,body){data=body}`;
registerHooks({resolve(id,ctx,next){
 if(id==='@vercel/blob')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(store)};
 return next(id,ctx);
}});
process.env.SESSION_SECRET='local-test';
process.env.OWNER_SETUP_CODE='mock';
const {default:auth}=await import('../dev/api/auth.js');
const {default:admin}=await import('../dev/api/admin.js');
const headers={host:'pool.test',origin:'https://pool.test'};
async function post(body,status=200,handler=admin){
 const res={
  status(n){this.code=n;return this},
  setHeader(k,v){if(k==='Set-Cookie')headers.cookie=v.split(';')[0];return this},
  json(v){this.data=v}
 };
 await handler({method:'POST',headers,body},res);
 assert.equal(res.code,status,JSON.stringify(res.data));
 return res.data;
}
test('Owner workflow, locked results, blank weeks and stale edits',async()=>{
 await post({action:'newGame'},401);
 await post({action:'setup',password:'test-only-password',code:'mock'},200,auth);
 let rev=1,gameId='week-1';
 const save=async(action,props={},code=200)=>{
  const data=await post({revision:rev,gameId,action,...props},code);
  if(code===200)rev=data.revision;
  return data;
 };
 await save('name',{square:1,expected:'',name:'A'});
 await save('name',{square:1,expected:'',name:'B'},409);
 await save('score',{bengals:1,steelers:2},409);
 const digits=[0,1,2,3,4,5,6,7,8,9];
 await save('digits',{cols:digits,rows:digits});
 await save('lockDigits');
 await save('endQuarter');
 await save('endQuarter',{revision:rev-1},409);
 await save('clearCarriedNames',{confirm:'CLEAR_THIS_GAME_ONLY',squares:[1],expected:{1:'A'}},409);
 const state=await save('newGame',{label:'Second',topTeam:'East',sideTeam:'West'});
 assert.equal(state.games[0].winners[0].name,'A');
 assert.deepEqual(state.names,Array(100).fill(''));
 await save('name',{square:1,expected:'',name:'X'},409);
 gameId=state.activeId;
 const updated=await save('batchNames',{entries:[{square:100,name:'B',expected:''}]});
 assert.equal(updated.names[0],'');
 assert.equal(updated.names[99],'B');
 assert.equal(updated.games[0].names[0],'A');
 assert.equal(updated.owner,undefined);
});
const source=readFileSync(new URL('../dev/index.html',import.meta.url),'utf8').split('<script>')[1].split('</script>')[0];
new vm.Script(source);
test('Search, empty squares and keyboard jump',()=>{
 const cells=Array.from({length:100},(_,i)=>({dataset:{square:String(i+1)},classList:{toggle(){}},click(){selected=this.dataset.square},focus(){},scrollIntoView(){}}));
 let selected,open='false';
 const elements={board:{querySelectorAll:()=>cells,querySelector:()=>cells[selected-1]},jump:{},results:{},search:{value:'alex'},openOnly:{getAttribute:()=>open,setAttribute:(_,v)=>open=v}};
 const ctx={$:id=>elements[id],getGame:()=>({}),namesFor:()=>['Alex','ALEX',...Array(98).fill('')],selected:1};
 vm.runInNewContext(source.slice(source.indexOf('let matches='),source.indexOf('function render()'))+';this.highlight=highlight',ctx);
 ctx.highlight();
 assert.match(elements.results.textContent,/2 matches/);
 elements.jump.onclick();
 assert.equal(selected,'2');
 elements.openOnly.onclick();
 assert.match(elements.results.textContent,/98 matches/);
 open='false';elements.search.value='#100';ctx.highlight();
 elements.search.onkeydown({key:'Enter'});
 assert.equal(selected,'100');
 elements.search.value='nobody';ctx.highlight();
 assert.ok(elements.jump.disabled);
});
test('Unsaved score and number changes block confirmation',async()=>{
 let alerts=0;
 const fields={bInput:{value:'3'},sInput:{value:'7'},colDigits:{value:'1,0'},rowDigits:{value:'0,1'},lockDigits:{},endQuarter:{}};
 const ctx={$:id=>fields[id],getGame:()=>({id:'x',scores:[0,7],cols:[0,1],rows:[0,1]}),state:{activeId:'x'},parseDigits:s=>s.split(',').map(Number),alert:()=>alerts++};
 for(const id of ['endQuarter','lockDigits']){
  const line=source.slice(source.indexOf("$('"+id+"').onclick="));
  vm.runInNewContext(line.slice(0,line.indexOf('if(!confirm('))+"throw Error('unexpected confirmation')}",ctx);
  await fields[id].onclick();
 }
 assert.equal(alerts,2);
});
test('Full page script renders 100 squares, switches weeks and keeps unsaved scores during search',async()=>{
 function el(){
  return {value:'',children:[],dataset:{},style:{},classList:{toggle(){},add(){},remove(){}},
   setAttribute(k,v){this[k]=v},getAttribute(k){return this[k]},
   addEventListener(k,fn){this['on'+k]=fn},append(...nodes){this.children.push(...nodes)},
   replaceChildren(){this.children=[]},querySelectorAll(){return this.children.filter(b=>b.dataset.square)}};
 }
 const html=readFileSync(new URL('../dev/index.html',import.meta.url),'utf8');
 const ids=Object.fromEntries([...html.split('<script>')[0].matchAll(/id="([^"]+)"/g)].map(m=>[m[1],el()]));
 const document={getElementById:id=>ids[id],createElement:el,querySelector:el,querySelectorAll:()=>[],addEventListener(){}};
 const digits=Array.from({length:10},(_,i)=>i);
 const game={id:'a',label:'First',names:Array(100).fill(''),cols:digits,rows:digits,quarter:0,scores:[0,0],winners:[],digitsLocked:false};
 const state={activeId:'a',isOwner:true,revision:1,games:[game,{...game,id:'b',label:'Older',names:Array(100).fill('Sam')}]};
 const ctx={document,window:{addEventListener(){}},setInterval(){},matchMedia:()=>({matches:false}),fetch:async()=>({ok:true,json:async()=>state})};
 vm.runInNewContext(source,ctx);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(ids.board.querySelectorAll().length,100,ids.message.textContent);
 ids.bInput.value='21';ids.search.value='Sam';ids.search.oninput();
 assert.equal(ids.bInput.value,'21');
 ids.gameSelect.onchange({target:{value:'b'}});
 assert.equal(ids.playerName.value,'Sam');
 assert.ok(ids.saveName.disabled);
 ids.gameSelect.onchange({target:{value:'a'}});
 assert.equal(ids.playerName.value,'');
 assert.equal(ids.saveName.disabled,false);
});
test('Five sound arrangements schedule finite notes, percussion and distinct endings',()=>{
 const events=[];
 const valid=(x,t)=>{assert.ok(Number.isFinite(x)&&t>=0)};
 const param={setValueAtTime:valid,linearRampToValueAtTime:valid,exponentialRampToValueAtTime:valid};
 function node(){return {frequency:param,gain:{...param},connect(){return this},start(t){this.t=t},stop(t){assert.ok(t>this.t);events.push([this.t,t])}}}
 const context={sampleRate:44100,currentTime:0,createGain:node,createOscillator:node,createBufferSource:node,
 createBuffer:(_,len)=>({getChannelData:()=>new Float32Array(len)})};
 const ctx={startAudioContext:()=>context,$:()=>({value:60}),playingNodes:[],cueBus:null};
 vm.runInNewContext(source.slice(source.indexOf('function playCue'),source.indexOf('function playCrowd')),ctx);
 const patterns=new Set();
 for(const key of ['kickoff','score','touchdown','jackpot','final']){
   events.length=0;ctx.playCue(key);
   assert.ok(events.length>3);
   patterns.add(JSON.stringify(events));
 }
 assert.equal(patterns.size,5);
 assert.equal(ctx.scoreSound([0,7],[7,7]),'touchdown');
 assert.equal(ctx.scoreSound([3,7],[3,10]),'score');
});


import {strict as a} from 'node:assert';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {application} from '../src/http/api.js';
import {Access} from '../src/http/transport.js';
import {Store} from '../src/store/store.js';
import {bulletinAudit} from '../src/bulletin/review.js';

const registry=JSON.parse(readFileSync(
  new URL('../../examples/continuation-registry.json',import.meta.url),'utf8')) as {
    workers:{id:string}[];
  };

function firstSlot() {
  return {
    id:'first',production:'puppet',version:1,stage:'hall',starts:120,admission:100,capacity:30,
    crew:['aud','tech'],
    equipment:[
      {cue:'lamp',device:'light'},
      {cue:'overlay',device:'projector'},
      {cue:'follow',device:'projector'},
      {cue:'finale',device:'light'},
    ],
  };
}

function secondSlot() {
  return {
    id:'second',production:'puppet',version:1,stage:'hall',starts:360,admission:330,capacity:30,
    crew:['aud2','tech2'],
    equipment:[
      {cue:'lamp',device:'light'},
      {cue:'overlay',device:'backdrop'},
      {cue:'follow',device:'backdrop'},
      {cue:'finale',device:'light'},
    ],
  };
}

interface Harness {
  store:Store;
  base:string;
  keys:Record<string,string>;
  setTime:(x:number)=>void;
  close:()=>Promise<void>;
  get:(path:string,actor?:string)=>Promise<{status:number;json:any}>;
  post:(path:string,actor:string,body:unknown)=>Promise<{status:number;json:any}>;
  command:(actor:string,at:number,type:string,args?:unknown,target?:string|null,expectedStatus?:number)
    =>Promise<{json:any;envelope:unknown}>;
}

async function makeHarness(file=':memory:',keys?:Record<string,string>):Promise<Harness> {
  const store=new Store(file);
  store.initialize(registry as any);
  const keyMap=keys??Object.fromEntries(registry.workers.map(w=>[w.id,randomBytes(24).toString('hex')]));
  let at=1;
  let next=0;
  let latest=store.state().revision;
  const server=application({store,access:new Access(keyMap),now:()=>at});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const headers=(actor:string)=>({'X-Stage-Actor':actor,Authorization:'Bearer '+keyMap[actor]});
  const get=async(path:string,actor='chief')=>{
    const r=await fetch(base+path,{headers:headers(actor)});
    return {status:r.status,json:await r.json()};
  };
  const post=async(path:string,actor:string,body:unknown)=>{
    const r=await fetch(base+path,{method:'POST',headers:{...headers(actor),'Content-Type':'application/json'},
      body:JSON.stringify(body)});
    return {status:r.status,json:await r.json()};
  };
  const command:Harness['command']=async(actor,happens,type,args={},target='first',expectedStatus=200)=>{
    at=happens;
    const envelope={request:'pq-'+(++next),expected:latest,type,args,target:target??null};
    const res=await post('/ops/commands',actor,envelope);
    const json=res.json;
    a.equal(res.status,expectedStatus,JSON.stringify(json));
    if (res.status===200) latest=json.revision as number;
    return {json,envelope};
  };
  const close=async()=>{
    server.closeAllConnections();
    await new Promise<void>((ok,reject)=>server.close(e=>e?reject(e):ok()));
    store.close();
  };
  return {store,base,keys:keyMap,setTime:(x)=>{at=x;},close,get,post,command};
}

/** 演到中段：灯与口述已执行，原叠影投影机故障且不可恢复，场次停在中断点。 */
async function driveToInterruption(h:Harness) {
  await h.command('sched',10,'propose',{id:'go',title:'中段接续合成场',base:0,slots:[firstSlot(),secondSlot()]},null);
  await h.command('chief',11,'activate',{id:'go'},null);
  await h.command('chief',100,'open',{slot:'first',programme:1},null);
  await h.command('aud',101,'headcount',{kind:'in',quantity:20},'first');
  await h.command('aud',120,'check',{kind:'crew',key:'aud'},'first');
  await h.command('tech',120,'check',{kind:'crew',key:'tech'},'first');
  await h.command('aud',120,'check',{kind:'audience',key:'first'},'first');
  await h.command('chief',120,'check',{kind:'stage',key:'hall'},'first');
  await h.command('tech',120,'check',{kind:'device',key:'light'},'first');
  await h.command('tech',120,'check',{kind:'device',key:'projector'},'first');
  await h.command('chief',120,'attest',{phase:'content',pack:'pack-old',edition:1,description:'清点旧段素材'},'first');
  await h.command('tech',120,'attest',{phase:'technician',pack:'pack-old',edition:1,description:'旧素材空台播放正常'},'first');
  await h.command('chief',120,'start',{},'first');
  await h.command('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  await h.command('tech',125,'cue',{cue:'voice',action:'run'},'first');
  const trouble=await h.command('tech',132,'trouble',
    {id:'proj-dead',device:'projector',basis:'叠影投影无画面，原机无法恢复'},null);
  a.deepEqual(trouble.json.result.held,['first']);
  a.equal(h.store.state().turns[0].status,'held');
}

const goodPlan=()=>({
  id:'alt-backup',edition:3,title:'中段接续·备用背幕后半',
  transition:{id:'oral-bridge',title:'口述过渡',body:'演员以口述承接叠影缺失，引导观众进入背幕后半',cue:'bridge'},
  links:[
    {cue:'veil',afterOld:['lamp'],afterNew:[]},
    {cue:'drama',afterOld:['lamp'],afterNew:[]},
    {cue:'wrap',afterOld:['lamp'],afterNew:[]},
  ],
  equipment:[
    {cue:'veil',device:'backdrop'},
    {cue:'drama',device:'backdrop'},
    {cue:'wrap',device:'light'},
  ],
  replaces:[{old:'overlay',by:'veil',reason:'原叠影依赖的投影机不可恢复，由备用背幕接替画面承担等价前件'}],
  note:'从实际中断点 132 接续，不重演旧段',
});

test('负责人从中断点提出替代：候选写清保留前件/补足新提示/设备可用时刻，复验失效后沿真实路线恢复并完成等价后半段',async()=>{
  const root=await mkdtemp(join(tmpdir(),'pq-cont-'));
  const file=join(root,'state.sqlite');
  let h=await makeHarness(file);
  try {
    await driveToInterruption(h);

    // 错误候选：把从未执行的叠影当作保留前件，不能生效。
    const wrong=await h.command('chief',133,'continuation',{
      id:'alt-wrong',edition:3,title:'错误的从头备版',
      transition:{id:'bridge-wrong',title:'错误过渡',cue:'bridge'},
      links:[{cue:'veil',afterOld:['overlay'],afterNew:[]}],
      equipment:[{cue:'veil',device:'backdrop'},{cue:'drama',device:'backdrop'},{cue:'wrap',device:'light'}],
      replaces:[{old:'overlay',by:'veil',reason:'无视旧段实际执行'}],
    },'first');
    a.equal(wrong.json.result.review.eligible,false);
    a.ok(wrong.json.result.review.blockers.some((x:string)=>x.includes('old-prerequisite:overlay')));
    const wrongAdopt=await h.command('chief',134,'continue-adopt',{id:'alt-wrong'},'first',409);
    a.equal(wrongAdopt.json.error,'continuation-not-ready');
    a.equal(h.store.state().turns[0].continuationId,null);

    // 编排权不能提中段替代；观察员不能查后台。
    await h.command('sched',134,'continuation',goodPlan(),'first',403);
    a.equal((await h.get('/ops/continuation?slot=first','screen')).status,403);

    // 正确候选：提出时备用素材双岗核定与设备复验尚未齐。
    const proposed=await h.command('chief',135,'continuation',goodPlan(),'first');
    a.equal(proposed.json.result.candidate.state,'candidate');
    a.equal(proposed.json.result.review.eligible,false);
    a.ok(proposed.json.result.review.blockers.some((x:string)=>x.startsWith('backup-pack')));
    a.ok(proposed.json.result.review.blockers.some((x:string)=>x.includes('device-check:backdrop')));
    const reviewAtPropose=proposed.json.result.review;
    a.deepEqual(reviewAtPropose.retained.map((r:any)=>r.cue),['veil','drama','wrap']);
    a.deepEqual(reviewAtPropose.supplements.map((r:any)=>[r.old,r.by]),[['overlay','veil']]);
    const backdropDevice=reviewAtPropose.devices.find((d:any)=>d.device==='backdrop');
    a.equal(backdropDevice.compatible,true);
    a.ok(typeof backdropDevice.earliestReadyAt==='number');
    const secondCommitment=backdropDevice.commitments.find((c:any)=>c.slot==='second');
    a.ok(secondCommitment);
    a.equal(secondCommitment.irrevocable,false); // 尚未交接/开门，仅是已发布排期
    a.ok(backdropDevice.usage.end<=secondCommitment.start); // 本场剩余占用不侵入下一场背幕预约

    // 两套素材各自的空台核定（备用包在此补办双岗证据）与备用投影复验。
    await h.command('chief',136,'continue-attest',
      {id:'alt-backup',phase:'content',pack:'pack-back',edition:3,description:'负责人核对备用背幕素材包'},'first');
    await h.command('tech',137,'continue-attest',
      {id:'alt-backup',phase:'technician',pack:'pack-back',edition:3,description:'备用背幕空台检查通过'},'first');
    await h.command('tech',138,'check',{kind:'device',key:'backdrop'},'first');
    const readyReview=await h.get('/ops/continuation?id=alt-backup');
    a.equal(readyReview.json.review.eligible,true,JSON.stringify(readyReview.json.review.blockers));

    // 确认期间备用投影复验失效：新故障使候选重新不可启用。
    const recheckFail=await h.command('tech',139,'trouble',
      {id:'backdrop-recheck-fail',device:'backdrop',basis:'确认期间备用投影复验信号中断'},null);
    a.deepEqual(recheckFail.json.result.held,[]);
    const failedAdopt=await h.command('chief',140,'continue-adopt',{id:'alt-backup'},'first',409);
    a.equal(failedAdopt.json.error,'continuation-not-ready');
    const failedReview=await h.get('/ops/continuation?id=alt-backup');
    a.equal(failedReview.json.review.eligible,false);
    a.ok(failedReview.json.review.blockers.some((x:string)=>x.includes('device-fault:backdrop-recheck-fail')));

    // 旧段证据原样保留，场次仍暂停，公开节目说明仍是旧版。
    const oldDuringFail=await h.get('/ops/old-segment?slot=first');
    a.deepEqual(oldDuringFail.json.executed.map((e:any)=>e.cue),['lamp','voice']);
    a.equal(h.store.state().turns[0].status,'held');
    const pubDuringFail=await h.get('/programme');
    a.equal(pubDuringFail.json.slots[0].name,'叠影旧段·原场节目');
    a.ok(!JSON.stringify(pubDuringFail.json).includes('alt-backup'));

    // 照真实可用路线：修复并重新复验备用投影，再启用同一候选。
    await h.command('chief',141,'repair',{id:'backdrop-recheck-fail',resolution:'备用投影复验恢复，信号稳定'},null);
    await h.command('tech',142,'check',{kind:'device',key:'backdrop'},'first');
    const adopted=await h.command('chief',143,'continue-adopt',{id:'alt-backup'},'first');
    a.equal(adopted.json.result.continuation.state,'adopted');
    // 同一请求重放返回原回执。
    const replay=await h.post('/ops/commands','chief',adopted.envelope);
    a.equal(replay.status,200);
    a.deepEqual(replay.json,adopted.json);

    // 三类记录可分别查询：真实旧段、核定过渡、新段。
    const oldSeg=await h.get('/ops/old-segment?slot=first');
    a.deepEqual(oldSeg.json.executed.map((e:any)=>e.cue),['lamp','voice']);
    a.deepEqual(oldSeg.json.cues.filter((c:any)=>!c.execution).map((c:any)=>c.id),['overlay','follow','finale']);
    a.equal(oldSeg.json.sealed,true);
    const trans=await h.get('/ops/transition?slot=first');
    a.equal(trans.json.transitions.length,1);
    a.equal(trans.json.transitions[0].id,'oral-bridge');
    a.equal(trans.json.transitions[0].approved,true);
    const newSeg=await h.get('/ops/new-segment?slot=first');
    a.equal(newSeg.json.adopted,true);
    a.deepEqual(newSeg.json.cues.map((c:any)=>c.id),['bridge','veil','drama','wrap']);
    a.deepEqual(newSeg.json.review.retained[0].old.map((o:any)=>o.id),['lamp']);
    const report=await h.get('/ops/segments?slot=first');
    a.ok(report.json.old&&report.json.transition&&report.json.next);
    const board=await h.get('/ops/continuation?slot=first');
    a.equal(board.json.active.id,'alt-backup');
    a.deepEqual(board.json.candidates.map((c:any)=>c.id),['alt-wrong','alt-backup']);

    // 观众侧只呈现实际采用的节目说明；失效候选不公开。
    const pub=await h.get('/programme');
    a.equal(pub.json.slots[0].name,'备用背幕·后半段');
    a.equal(pub.json.slots[0].scheduledName,'叠影旧段·原场节目');
    a.equal(pub.json.slots[0].continuation.id,'alt-backup');
    a.ok(!JSON.stringify(pub.json).includes('alt-wrong'));
    const notices=await h.get('/notices?limit=100');
    const firstChanges=notices.json.items.filter((n:any)=>n.slot==='first'&&n.kind==='schedule-change');
    a.equal(firstChanges.length,2); // 首次排期生效 + 替代启用
    a.ok(firstChanges.at(-1).body.includes('备用背幕'));

    // 恢复后按新段时点与跨段前件执行等价后半段。
    await h.command('chief',144,'resume',{},'first');
    await h.command('tech',145,'cue',{cue:'veil',action:'run'},'first',409); // 口述过渡未办且未到时
    const bridge=await h.command('tech',146,'cue',{cue:'bridge',action:'run'},'first');
    a.equal(bridge.json.result.segment,'new');
    const veil=await h.command('tech',156,'cue',{cue:'veil',action:'run'},'first');
    a.equal(veil.json.result.segment,'new');
    a.equal(veil.json.result.device,'backdrop');
    await h.command('tech',189,'cue',{cue:'drama',action:'run'},'first');
    await h.command('tech',234,'cue',{cue:'wrap',action:'run'},'first');
    const sealedOld=await h.command('tech',235,'cue',{cue:'overlay',action:'run'},'first',409);
    a.equal(sealedOld.json.error,'segment-sealed');
    await h.command('chief',240,'end',{kind:'complete'},'first');

    // 值守总览同时呈现封存的旧段覆盖与启用的新段覆盖，公告审计仍一致。
    const turnView=await h.get('/ops/turn?id=first');
    a.equal(turnView.json.continuation.id,'alt-backup');
    a.equal(turnView.json.continuation.coverage.length,4);
    a.equal(turnView.json.coverage.find((c:any)=>c.id==='overlay').availability,'sealed');
    a.equal(bulletinAudit(h.store.state(),1).consistent,true);

    // 重开服务（同一临时库）后三类记录与公开说明仍在。
    await h.close();
    h=await makeHarness(file,h.keys);
    h.setTime(240);
    const reopenedNew=await h.get('/ops/new-segment?slot=first');
    a.equal(reopenedNew.json.adopted,true);
    a.equal(reopenedNew.json.executed.length,4);
    const reopenedOld=await h.get('/ops/old-segment?slot=first');
    a.deepEqual(reopenedOld.json.executed.map((e:any)=>e.cue),['lamp','voice']);
    const reopenedPub=await h.get('/programme');
    a.equal(reopenedPub.json.slots[0].name,'备用背幕·后半段');
  } finally {
    await h.close();
    await rm(root,{recursive:true,force:true});
  }
});

test('备用设备已承诺下一场的不可撤回资源时替代被拒、场次保持暂停，整表换备版仍被已开场次冻结',async()=>{
  const h=await makeHarness(':memory:');
  try {
    await driveToInterruption(h);
    // 下一场已通过另一班组接收交接：其设备承诺成为不可撤回资源。
    await h.command('chief',133,'handoff',{id:'hand-next',next:'second',reason:'备用背幕机已承诺下一场'},'first');
    await h.command('tech2',134,'receive',{id:'hand-next',confirmation:'observed'},'first');

    // 晚于承诺窗口提出的候选，其占用区间与下一场不可撤回的背幕机预约相交。
    await h.command('chief',300,'continuation',{
      id:'alt-late',edition:3,title:'过晚的替代',
      transition:null,
      links:[{cue:'veil',afterOld:['lamp'],afterNew:[]}],
      equipment:[{cue:'veil',device:'backdrop'},{cue:'drama',device:'backdrop'},{cue:'wrap',device:'light'}],
      replaces:[{old:'overlay',by:'veil',reason:'时间不足'}],
    },'first');
    const detail=await h.get('/ops/continuation?id=alt-late');
    a.equal(detail.json.review.eligible,false);
    a.ok(detail.json.review.blockers.some((x:string)=>x.startsWith('next-resource-locked:second:backdrop')));
    const adopt=await h.command('chief',301,'continue-adopt',{id:'alt-late'},'first',409);
    a.equal(adopt.json.error,'continuation-not-ready');
    const turn=h.store.state().turns[0];
    a.equal(turn.status,'held');
    a.equal(turn.continuationId,null);
    const pub=await h.get('/programme');
    a.equal(pub.json.slots[0].name,'叠影旧段·原场节目');
    a.ok(!JSON.stringify(pub.json).includes('alt-late'));

    // 试图把当前场次整表从头换成备版日程：已开门场次指纹冻结，run-pinned 拒绝。
    const swappedFirst={...firstSlot(),version:3,
      equipment:[
        {cue:'veil',device:'backdrop'},
        {cue:'drama',device:'backdrop'},
        {cue:'wrap',device:'light'},
      ]};
    await h.command('sched',302,'propose',{id:'swap-full',title:'从头换备版',base:1,slots:[swappedFirst,secondSlot()]},null);
    const swap=await h.command('chief',303,'activate',{id:'swap-full'},null,409);
    a.equal(swap.json.error,'run-pinned');
    a.equal(h.store.state().turns[0].edition.version,1);
    a.equal(h.store.state().programmes.length,2);
  } finally {
    await h.close();
  }
});

test('口述过渡可由负责人单独核定并在后台回读',async()=>{
  const h=await makeHarness(':memory:');
  try {
    await driveToInterruption(h);
    const tr=await h.command('chief',133,'continue-transition',
      {id:'oral-only',title:'现场口述承接',body:'演员向观众说明投影调整，继续剧情'},'first');
    a.equal(tr.json.result.approved,true);
    const view=await h.get('/ops/transition?slot=first');
    a.equal(view.json.transitions[0].id,'oral-only');
    await h.command('chief',134,'continue-transition',{id:'oral-only',title:'重复'},'first',409);
  } finally {
    await h.close();
  }
});

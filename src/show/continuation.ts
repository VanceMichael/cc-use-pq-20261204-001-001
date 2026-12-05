
import {check,choice,count,distinct,find,key,keys,list,shape,string} from '../domain/input.js';
import {
  note,recent,
  type Context,type ContinuationPlan,type ContinuationLink,type ContinuationReplacement,
  type Cue,type State,type TransitionRecord,type Turn,
} from '../domain/model.js';
import {notify,optionalBody} from '../bulletin/feed.js';
import {reservations,type Reservation} from '../program/capacity.js';
import type {PackLog,PackProof,PackRole,PackWithdrawal} from './pack.js';

/* ---------------------------------- 读取 ---------------------------------- */

export function continuationOf(s:State,t:Turn):ContinuationPlan|null {
  if (!t.continuationId) return null;
  const p=s.continuations.find(v=>v.id===t.continuationId);
  return p&&p.state==='adopted'?p:null;
}

export function planEdition(s:State,p:ContinuationPlan) {
  const ed=s.editions.find(e=>e.production===p.production&&e.version===p.edition);
  check(ed,'edition','找不到备用节目版本：'+p.production+':'+p.edition,404);
  return ed;
}

export function oldRows(t:Turn) {
  return t.execution.filter(e=>(e.segment??'old')==='old');
}

export function newRows(t:Turn) {
  return t.execution.filter(e=>e.segment==='new');
}

export function effectiveLabel(s:State,t:Turn):string {
  const plan=continuationOf(s,t);
  return plan?planEdition(s,plan).label:t.edition.label;
}

function activeProof(log:PackLog,phase:PackRole):PackProof|null {
  const recentProof=log.proofs.filter(v=>v.phase===phase).at(-1);
  const withdrawal=log.withdrawals.filter(v=>v.phase===phase).at(-1);
  if (!recentProof||(withdrawal&&withdrawal.ordinal>=recentProof.ordinal)) return null;
  return recentProof;
}

export function planPackClear(p:ContinuationPlan) {
  const content=activeProof(p.packLog,'content');
  const technical=activeProof(p.packLog,'technician');
  const initialized=[content,technical].every(v=>v?.pack===p.pack&&v?.edition===p.edition);
  const responsible=content!==null&&technical!==null&&content.inspector!==technical.inspector;
  return {clear:initialized&&responsible,content,technical};
}

export function pendingNewCritical(s:State,t:Turn,p:ContinuationPlan):string[] {
  const ed=planEdition(s,p);
  const done=new Set(newRows(t).filter(e=>e.action==='run').map(e=>e.cue));
  return ed.cues.filter(c=>c.critical&&!done.has(c.id)).map(c=>c.id);
}

export function segmentCatalog(s:State,t:Turn) {
  const plan=continuationOf(s,t);
  const old=new Map<string,Cue>(t.edition.cues.map(c=>[c.id,c]));
  const next=new Map<string,Cue>();
  if (plan) for (const c of planEdition(s,plan).cues) next.set(c.id,c);
  return {plan,old,next};
}

/* -------------------------------- 输入解析 -------------------------------- */

function parseTransition(raw:unknown):ContinuationPlan['transition'] {
  if (raw===null||raw===undefined) return null;
  const d=shape(raw,['id','title'],['body','cue']);
  const title=string(d.title,'过渡标题',120);
  const body=d.body===undefined||d.body===null?title:string(d.body,'过渡说明',360);
  const cue=d.cue===undefined||d.cue===null?null:key(d.cue,'过渡提示');
  return {id:key(d.id,'过渡编号'),title,body,cue};
}

function parseLinks(raw:unknown):ContinuationLink[] {
  if (raw===undefined) return [];
  return distinct(list(raw,'跨段前件',0,60,entry=>{
    const d=shape(entry,['cue'],['afterOld','afterNew']);
    return {
      cue:key(d.cue,'新段提示'),
      afterOld:keys(d.afterOld??[],'旧段前件',0,60),
      afterNew:keys(d.afterNew??[],'新段前件',0,60),
    };
  }),v=>v.cue,'跨段前件');
}

function parseBindings(raw:unknown):ContinuationPlan['equipment'] {
  if (raw===undefined) return [];
  return distinct(list(raw,'新段设备安排',0,100,entry=>{
    const d=shape(entry,['cue','device']);
    return {cue:key(d.cue,'提示'),device:key(d.device,'设备')};
  }),v=>v.cue,'同一新段提示的设备');
}

function parseReplaces(raw:unknown):ContinuationReplacement[] {
  if (raw===undefined) return [];
  return distinct(list(raw,'等价补足',0,60,entry=>{
    const d=shape(entry,['old','by'],['reason']);
    return {
      old:key(d.old,'不可重演旧提示'),
      by:key(d.by,'补足新提示'),
      reason:d.reason===undefined?'':string(d.reason,'补足说明',360),
    };
  }),v=>v.old,'同一旧提示的补足');
}

/* -------------------------------- 候选分析 -------------------------------- */

export interface NextCommitment {
  slot:string; stage:string; starts:number; admission:number;
  start:number; end:number; irrevocable:boolean; reason:string; source:'programme'|'turn'|'handoff';
}

export interface DeviceReview {
  cue:string; cueTitle:string; kind:string; critical:boolean;
  device:string|null; deviceName:string|null;
  compatible:boolean;
  fault:string|null;
  checkedAt:number|null; checkCurrent:boolean;
  setupSeconds:number;
  earliestReadyAt:number|null;
  usage:{start:number;end:number};
  commitments:NextCommitment[];
  overlapsLocked:boolean;
  overlapsPlanned:boolean;
}

export interface ContinuationReview {
  id:string; slot:string; state:ContinuationPlan['state']; at:number; anchorAt:number;
  target:{production:string;edition:number;label:string;pack:string;duration:number};
  transition:ContinuationPlan['transition'];
  pack:{clear:boolean;content:PackProof|null;technical:PackProof|null};
  retained:{cue:string;cueTitle:string;old:{id:string;title:string;at:number;operator:string}[]}[];
  supplements:{old:string;oldTitle:string;executed:boolean;by:string;byTitle:string;reason:string}[];
  newCues:{id:string;title:string;kind:string;critical:boolean;at:number;after:string[];
    execution:'run'|'skip'|null;waiting:string[]}[];
  devices:DeviceReview[];
  blockers:string[];
  warnings:string[];
  eligible:boolean;
}

function overlaps(a0:number,a1:number,b0:number,b1:number) {
  return Math.max(a0,b0)<Math.min(a1,b1);
}

export function reviewContinuation(s:State,p:ContinuationPlan,at:number):ContinuationReview {
  const t=find(s.turns,p.slot,'场次');
  const ed=planEdition(s,p);
  const stage=find(s.stages,t.slot.stage,'舞台');
  const oldCues=new Map(t.edition.cues.map(c=>[c.id,c]));
  const newCues=new Map(ed.cues.map(c=>[c.id,c]));
  const oldRun=new Map(oldRows(t).filter(e=>e.action==='run').map(e=>[e.cue,e]));
  const newExec=new Map(newRows(t).map(e=>[e.cue,e]));
  const blockers:string[]=[];
  const warnings:string[]=[];

  const pack=planPackClear(p);
  if (!pack.clear) blockers.push('backup-pack:备用素材的内容与技术空台核定未齐或版本不匹配');

  if (t.slot.crew.length<ed.minimumCrew) blockers.push('crew-short:新段需要至少 '+ed.minimumCrew+' 名本场场务');
  if (ed.stageKind!==stage.kind) blockers.push('stage-kind:备用节目台型与本场舞台不相容');

  // 跨段前件：旧提示必须真实执行过，才能继续承担后续前件。
  const retained:ContinuationReview['retained']=[];
  for (const link of p.links) {
    const nc=newCues.get(link.cue);
    if (!nc) { blockers.push('new-cue-missing:'+link.cue); continue; }
    const oldItems:ContinuationReview['retained'][number]['old']=[];
    for (const oldId of link.afterOld) {
      const oc=oldCues.get(oldId);
      if (!oc) { blockers.push('old-cue-missing:'+oldId); continue; }
      const row=oldRun.get(oldId);
      if (!row) { blockers.push('old-prerequisite:'+oldId+' 旧提示未真实执行，不能作为保留前件'); continue; }
      oldItems.push({id:oc.id,title:oc.title,at:row.at,operator:row.operator});
    }
    for (const newId of link.afterNew) if (!newCues.has(newId)) blockers.push('new-cue-missing:'+newId);
    if (oldItems.length) retained.push({cue:link.cue,cueTitle:nc.title,old:oldItems});
  }

  // 不可重演的旧动作必须由新段提示等价补足。
  const supplements:ContinuationReview['supplements']=[];
  for (const r of p.replaces) {
    const oc=oldCues.get(r.old);
    const nc=newCues.get(r.by);
    if (!oc) { blockers.push('replace-old-missing:'+r.old); continue; }
    if (!nc) { blockers.push('replace-by-missing:'+r.by); continue; }
    const executed=oldRun.has(r.old);
    if (executed) warnings.push('replace-already-run:'+r.old+' 旧提示已真实执行，应按保留前件而非补足处理');
    supplements.push({old:r.old,oldTitle:oc.title,executed,by:r.by,byTitle:nc.title,reason:r.reason});
  }

  if (p.transition?.cue) {
    const tc=newCues.get(p.transition.cue);
    if (!tc) blockers.push('transition-cue-missing:'+p.transition.cue);
    else if (tc.kind!=='narration') blockers.push('transition-kind:口述过渡必须是 narration 提示');
  }

  const newCueViews=ed.cues.map(c=>{
    const ex=newExec.get(c.id)??null;
    const waiting=c.after.filter(id=>{
      const dep=newExec.get(id);
      return !dep||dep.action!=='run';
    });
    return {id:c.id,title:c.title,kind:c.kind,critical:c.critical,at:c.at,after:[...c.after],
      execution:ex?ex.action:null,waiting};
  });

  // 必办且依赖设备的新段提示必须有设备绑定。
  for (const c of ed.cues) {
    if (c.critical&&c.kind!=='movement'&&c.kind!=='narration'&&!p.equipment.some(b=>b.cue===c.id)) {
      blockers.push('equipment-unbound:'+c.id+' 关键提示未安排新设备');
    }
  }

  const programme=recent(s);
  const devices:DeviceReview[]=[];
  for (const b of p.equipment) {
    const nc=newCues.get(b.cue);
    const dev=s.devices.find(d=>d.id===b.device);
    if (!nc) blockers.push('equipment-cue-missing:'+b.cue);
    if (!dev) { blockers.push('device-missing:'+b.device); continue; }
    const compatible=Boolean(nc&&nc.kind===dev.kind&&dev.stages.includes(t.slot.stage)&&
      stage.supported.includes(nc.kind));
    if (!compatible) blockers.push('equipment-compatible:'+b.cue+'/'+b.device+' 设备类别、舞台或提示不匹配');
    const fault=s.troubles.find(v=>v.device===dev.id&&v.resolvedAt===null)??null;
    if (fault) blockers.push('device-fault:'+fault.id+' 备用设备仍有未关闭故障');
    const check=t.checks.find(v=>v.kind==='device'&&v.key===dev.id)??null;
    const latestTrouble=s.troubles.filter(v=>v.device===dev.id).at(-1)??null;
    const checkCurrent=Boolean(check&&(!latestTrouble||(latestTrouble.resolvedAt!==null&&check.at>=latestTrouble.resolvedAt)));
    if (nc?.critical&&nc.kind!=='movement'&&nc.kind!=='narration'&&!checkCurrent) {
      blockers.push('device-check:'+dev.id+' 备用设备缺少当前有效的复验确认');
    }
    const usage={start:at,end:at+ed.duration+dev.removeSeconds};
    const commitments:NextCommitment[]=[];
    for (const ns of programme.slots) {
      if (ns.id===t.slot.id) continue;
      if (!ns.equipment.some(e=>e.device===dev.id)) continue;
      const nt=s.turns.find(x=>x.slot.id===ns.id)??null;
      let reservationsList:Reservation[];
      try { reservationsList=reservations(s,ns,nt).filter(r=>r.kind==='device'&&r.resource===dev.id); }
      catch { reservationsList=[]; }
      const confirmedHandoff=s.handovers.find(h=>h.next===ns.id&&h.state==='confirmed');
      for (const r of reservationsList) {
        if (r.start>=r.end) continue;
        let irrevocable=false; let reason='published'; let source:NextCommitment['source']='programme';
        if (nt&&nt.status!=='cancelled') { irrevocable=true; reason='next-opened'; source='turn'; }
        if (at>=r.start) { irrevocable=true; reason='window-started'; }
        if (confirmedHandoff) { irrevocable=true; reason='handoff-confirmed'; source='handoff'; }
        commitments.push({slot:ns.id,stage:ns.stage,starts:ns.starts,admission:ns.admission,
          start:r.start,end:r.end,irrevocable,reason,source});
      }
    }
    const locked=commitments.filter(c=>c.irrevocable&&overlaps(usage.start,usage.end,c.start,c.end));
    const planned=commitments.filter(c=>!c.irrevocable&&overlaps(usage.start,usage.end,c.start,c.end));
    for (const c of locked) blockers.push('next-resource-locked:'+c.slot+':'+dev.id+
      ' 与下一场不可撤回承诺冲突（'+c.reason+'，'+c.start+'-'+c.end+'）');
    for (const c of planned) warnings.push('next-resource-planned:'+c.slot+':'+dev.id+
      ' 与下一场已排计划相接（'+c.start+'-'+c.end+'），启用前应走日程调整');
    devices.push({
      cue:b.cue,cueTitle:nc?.title??b.cue,kind:nc?.kind??dev.kind,critical:nc?.critical??false,
      device:dev.id,deviceName:dev.name,compatible,fault:fault?.id??null,
      checkedAt:check?.at??null,checkCurrent,setupSeconds:dev.setupSeconds,
      earliestReadyAt:fault?null:checkCurrent?(check?.at??at):at+dev.setupSeconds,
      usage,commitments:commitments.sort((a,b)=>a.start-b.start),
      overlapsLocked:locked.length>0,overlapsPlanned:planned.length>0,
    });
  }

  return {
    id:p.id,slot:p.slot,state:p.state,at,anchorAt:p.anchorAt,
    target:{production:ed.production,edition:ed.version,label:ed.label,pack:ed.pack,duration:ed.duration},
    transition:p.transition,pack,
    retained,supplements,newCues:newCueViews,devices,
    blockers,warnings,eligible:blockers.length===0,
  };
}

/* -------------------------------- 办理命令 -------------------------------- */

export function proposeContinuation(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','edition','title'],['production','transition','links','equipment','replaces','note']);
  const id=key(d.id,'替代编号');
  check(!s.continuations.some(v=>v.id===id),'continuation-duplicate','替代编号已存在');
  check(t.status==='held','run-state','只能在暂停的实际中断点提出接续替代');
  const editionVersion=count(d.edition,'备用节目版本',1,1000000);
  const production=d.production===undefined?t.slot.production:key(d.production,'节目');
  const ed=s.editions.find(e=>e.production===production&&e.version===editionVersion);
  check(ed,'edition','找不到备用节目版本',404);
  const title=string(d.title,'替代方案名称',120);
  const noteText=optionalBody(d.note,'方案说明');
  const lastInterruption=t.interruptions.at(-1)??null;
  const plan:ContinuationPlan={
    id,slot:t.id,production,edition:editionVersion,pack:ed.pack,title,
    anchorAt:lastInterruption?.at??c.at,
    interruption:lastInterruption?{...lastInterruption}:null,
    transition:parseTransition(d.transition),
    links:parseLinks(d.links),
    equipment:parseBindings(d.equipment),
    replaces:parseReplaces(d.replaces),
    note:noteText,
    submittedBy:c.actor.id,submittedAt:c.at,
    packLog:{proofs:[],withdrawals:[]},
    state:'candidate',adoptedAt:null,adoptedBy:null,transitionId:null,startedAt:null,
  };
  const review=reviewContinuation(s,plan,c.at);
  s.continuations.push(plan);
  note(c,'continuation',t.id,{id,edition:editionVersion,eligible:review.eligible,blockers:review.blockers});
  return {candidate:plan,review};
}

export function attestContinuationPack(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','phase','pack','edition','description']);
  const p=find(s.continuations,key(d.id,'替代编号'),'替代方案');
  check(p.slot===t.id,'continuation-slot','替代方案属于另一场次');
  check(p.state==='candidate','continuation-state','只能在候选确认期间核定备用素材');
  const phase=choice(d.phase,['content','technician'],'素材复核类型');
  const claimed=key(d.pack,'素材包');
  const edition=count(d.edition,'节目版本',1,1000000);
  check(p.pack===claimed&&p.edition===edition,'pack-version','应核对替代方案冻结的备用素材版本');
  check((phase==='content'&&c.actor.role==='manager')||
    (phase==='technician'&&c.actor.role==='operator'&&t.slot.crew.includes(c.actor.id)),
    'pack-role','当前人员不能核定这类素材');
  const proof:PackProof={
    phase,pack:claimed,edition,inspector:c.actor.id,at:c.at,
    description:string(d.description,'核定说明',360),
    ordinal:p.packLog.proofs.length+p.packLog.withdrawals.length+1,
  };
  p.packLog.proofs.push(proof);
  note(c,'continuation-pack',t.id,proof);
  return planPackClear(p);
}

export function withdrawContinuationPack(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','phase','reason']);
  const p=find(s.continuations,key(d.id,'替代编号'),'替代方案');
  check(p.slot===t.id,'continuation-slot','替代方案属于另一场次');
  check(p.state==='candidate','continuation-state','已启用的替代不能撤回素材核定');
  const phase=choice(d.phase,['content','technician'],'素材复核类型');
  check(c.actor.role==='manager','pack-role','只有负责人可撤回核定');
  check(activeProof(p.packLog,phase),'pack-open','无有效备用素材核定可撤回');
  const row:PackWithdrawal={
    phase,inspector:c.actor.id,at:c.at,reason:string(d.reason,'撤回原因',360),
    ordinal:p.packLog.proofs.length+p.packLog.withdrawals.length+1,
  };
  p.packLog.withdrawals.push(row);
  note(c,'continuation-pack-withdraw',t.id,row);
  return planPackClear(p);
}

export function recordTransition(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','title'],['body','cue']);
  const id=key(d.id,'过渡编号');
  check(!t.transitions.some(v=>v.id===id),'transition-duplicate','过渡编号已经使用');
  check(t.status==='held'||t.status==='live','run-state','仅演出或暂停期间可核定口述过渡');
  const title=string(d.title,'过渡标题',120);
  const body=d.body===undefined||d.body===null?title:string(d.body,'过渡说明',360);
  let cue:string|null=null;
  if (d.cue!==undefined&&d.cue!==null) {
    cue=key(d.cue,'过渡提示');
    const plan=continuationOf(s,t);
    if (plan) {
      const ed=planEdition(s,plan);
      const cueRow=ed.cues.find(x=>x.id===cue);
      check(cueRow&&cueRow.kind==='narration','transition-cue','过渡提示须是新段中的口述提示');
    }
  }
  const row:TransitionRecord={id,at:c.at,by:c.actor.id,title,body,cue,continuation:t.continuationId,approved:true};
  t.transitions.push(row);
  t.changedAt=c.at;
  note(c,'transition',t.id,row);
  return row;
}

export function adoptContinuation(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id']);
  const p=find(s.continuations,key(d.id,'替代编号'),'替代方案');
  check(p.slot===t.id,'continuation-slot','替代方案属于另一场次');
  check(p.state==='candidate','continuation-state','替代候选已处理，不能重复启用');
  const review=reviewContinuation(s,p,c.at);
  check(review.eligible,'continuation-not-ready',
    '替代条件不足，场次保持暂停：'+review.blockers.join('；'));
  p.state='adopted';
  p.adoptedAt=c.at;
  p.adoptedBy=c.actor.id;
  t.continuationId=p.id;
  if (p.transition) {
    let record=t.transitions.find(v=>v.id===p.transition!.id)??null;
    if (!record) {
      record={
        id:p.transition.id,at:c.at,by:c.actor.id,title:p.transition.title,
        body:p.transition.body,cue:p.transition.cue,continuation:p.id,approved:true,
      };
      t.transitions.push(record);
    }
    p.transitionId=record.id;
  }
  t.changedAt=c.at;
  const label=planEdition(s,p).label;
  notify(s,c,{
    kind:'schedule-change',slot:t.id,title:label,
    body:'本场自实际中断点起改用核定替代方案「'+p.title+'」，此前已执行的旧段记录原样保留',
    programme:t.programme,
  });
  note(c,'continuation-adopt',t.id,{id:p.id,title:p.title,revision:s.revision});
  return {continuation:p,review};
}

/* -------------------------------- 后台查询 -------------------------------- */

export function oldSegmentView(s:State,slot:string) {
  const t=find(s.turns,slot,'场次');
  const rows=oldRows(t);
  const byCue=new Map(rows.map(e=>[e.cue,e]));
  return {
    slot,programme:t.programme,status:t.status,
    edition:{production:t.edition.production,version:t.edition.version,label:t.edition.label,
      pack:t.edition.pack,duration:t.edition.duration},
    anchorAt:t.interruptions.at(-1)?.at??t.actualStart??t.createdAt,
    interruptions:t.interruptions,
    cues:t.edition.cues.map(c=>({...c,execution:byCue.get(c.id)??null})),
    executed:rows,
    checks:t.checks,
    sealed:t.continuationId!==null,
  };
}

export function transitionView(s:State,slot:string) {
  const t=find(s.turns,slot,'场次');
  return {slot,transitions:t.transitions};
}

export function newSegmentView(s:State,slot:string,at:number) {
  const t=find(s.turns,slot,'场次');
  const p=continuationOf(s,t);
  if (!p) {
    return {slot,adopted:false,
      candidateCount:s.continuations.filter(v=>v.slot===slot).length,
      candidates:s.continuations.filter(v=>v.slot===slot).map(v=>({id:v.id,title:v.title,state:v.state}))};
  }
  const ed=planEdition(s,p);
  const rows=newRows(t);
  const by=new Map(rows.map(e=>[e.cue,e]));
  return {
    slot,adopted:true,
    continuation:{id:p.id,title:p.title,state:p.state,submittedBy:p.submittedBy,submittedAt:p.submittedAt,
      adoptedAt:p.adoptedAt,adoptedBy:p.adoptedBy,anchorAt:p.anchorAt,startedAt:p.startedAt,transitionId:p.transitionId},
    edition:{production:ed.production,version:ed.version,label:ed.label,pack:ed.pack,duration:ed.duration},
    pack:planPackClear(p),
    cues:ed.cues.map(c=>({...c,execution:by.get(c.id)??null,
      waiting:c.after.filter(a=>{const dep=by.get(a);return !dep||dep.action!=='run';})})),
    executed:rows,
    equipment:p.equipment,links:p.links,replaces:p.replaces,
    review:reviewContinuation(s,p,at),
  };
}

export function continuationBoard(s:State,slot:string,at:number) {
  const t=find(s.turns,slot,'场次');
  const plans=s.continuations.filter(p=>p.slot===slot)
    .sort((a,b)=>a.submittedAt-b.submittedAt||a.id.localeCompare(b.id,'en'));
  const active=continuationOf(s,t);
  return {
    slot,status:t.status,continuationId:t.continuationId,
    active:active?{id:active.id,title:active.title,adoptedAt:active.adoptedAt,startedAt:active.startedAt}:null,
    candidates:plans.map(p=>({
      id:p.id,title:p.title,state:p.state,submittedAt:p.submittedAt,submittedBy:p.submittedBy,
      adoptedAt:p.adoptedAt,eligible:reviewContinuation(s,p,at).eligible,
      review:reviewContinuation(s,p,at),
    })),
  };
}

export function continuationDetail(s:State,id:string,at:number) {
  const p=find(s.continuations,id,'替代方案');
  return {plan:p,review:reviewContinuation(s,p,at)};
}

export function segmentReport(s:State,slot:string,at:number) {
  return {
    slot,
    old:oldSegmentView(s,slot),
    transition:transitionView(s,slot),
    next:newSegmentView(s,slot,at),
    board:continuationBoard(s,slot,at),
  };
}

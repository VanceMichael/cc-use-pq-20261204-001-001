
import {check,find,key,shape,string} from '../domain/input.js';
import {note,type Context,type State,type Trouble,type Turn} from '../domain/model.js';
import {clearanceForPack} from './pack.js';
import {notify} from '../bulletin/feed.js';
import {continuationOf,effectiveLabel,newRows,oldRows,planEdition,planPackClear} from './continuation.js';

export function openTurns(s:State) {
  return s.turns.filter(t=>t.status!=='closed'&&t.status!=='cancelled');
}

export function deviceIssue(s:State,device:string):Trouble|undefined {
  return s.troubles.find(v=>v.device===device&&v.resolvedAt===null);
}

export function inside(t:Turn):number {
  return t.ticketedIn-t.ticketedOut;
}

export function pendingCues(t:Turn) {
  const completed=new Set(t.execution.map(v=>v.cue));
  return t.edition.cues.filter(c=>!completed.has(c.id));
}

export function checkIsCurrent(s:State,t:Turn,kind:string,key:string) {
  const item=t.checks.find(v=>v.kind===kind&&v.key===key);
  if (!item) return false;
  if (kind!=='device') return true;
  const latest=s.troubles.filter(v=>v.device===key).at(-1);
  return !latest || (latest.resolvedAt!==null && item.at>=latest.resolvedAt);
}

export function gate(s:State,t:Turn) {
  const lacking:string[]=[];
  if (!clearanceForPack(t).clear) lacking.push('pack');
  if (!checkIsCurrent(s,t,'stage',t.slot.stage)) lacking.push('stage:'+t.slot.stage);
  if (!checkIsCurrent(s,t,'audience',t.slot.id)) lacking.push('audience:'+t.slot.id);
  const crew=t.slot.crew.filter(id=>checkIsCurrent(s,t,'crew',id));
  if (crew.length<t.edition.minimumCrew) lacking.push('crew');
  if (!crew.some(id=>s.workers.find(v=>v.id===id)?.role==='operator')) lacking.push('operator');
  if (!crew.some(id=>s.workers.find(v=>v.id===id)?.role==='desk')) lacking.push('desk');
  const plan=continuationOf(s,t);
  if (plan) {
    // 已启用中段替代：恢复条件按核定的新段计算，旧段未办关键提示不再阻塞。
    if (!planPackClear(plan).clear) lacking.push('continuation-pack');
    const ed=planEdition(s,plan);
    const done=new Set(newRows(t).filter(e=>e.action==='run').map(e=>e.cue));
    const waitingNew=new Set(ed.cues.filter(c=>c.critical&&!done.has(c.id)).map(c=>c.id));
    const bindings=new Map(plan.equipment.map(b=>[b.cue,b.device]));
    for (const cueId of waitingNew) {
      const cue=ed.cues.find(c=>c.id===cueId)!;
      const device=bindings.get(cueId)??null;
      if (!device) {
        if (cue.kind!=='movement'&&cue.kind!=='narration') lacking.push('equipment:'+cueId);
        continue;
      }
      if (deviceIssue(s,device)) lacking.push('incident:'+device);
      else if (!checkIsCurrent(s,t,'device',device)) lacking.push('device:'+device);
    }
  } else {
    const waiting=new Set(pendingCues(t).filter(c=>c.critical).map(c=>c.id));
    for (const device of new Set(t.slot.equipment.filter(r=>waiting.has(r.cue)).map(v=>v.device))) {
      if (deviceIssue(s,device)) lacking.push('incident:'+device);
      else if (!checkIsCurrent(s,t,'device',device)) lacking.push('device:'+device);
    }
  }
  return {lacking,crew,inside:inside(t),ready:lacking.length===0};
}

export function markReady(s:State,ctx:Context,t:Turn,raw:unknown) {
  check(t.status==='admission'||t.status==='held','run-state','仅进场或暂停期间可确认准备');
  const d=shape(raw,['kind','key']);
  const keyValue=key(d.key,'确认对象');
  const kind=d.kind;
  if (kind==='crew') {
    check(t.slot.crew.includes(keyValue),'staff','此人不在本场计划');
    check(ctx.actor.id===keyValue||ctx.actor.role==='manager','staff-role','场务本人或值班负责人办理');
  } else if (kind==='stage') {
    check(ctx.actor.role==='manager'&&keyValue===t.slot.stage,'stage-role','仅负责人可确认本场舞台');
  } else if (kind==='audience') {
    check(ctx.actor.role==='desk'&&keyValue===t.slot.id,'audience-role','仅入口人员可确认本场观众区');
    check(t.slot.crew.includes(ctx.actor.id),'staff','工作人员不在本场计划');
  } else if (kind==='device') {
    check(ctx.actor.role==='operator'&&t.slot.crew.includes(ctx.actor.id),'device-role','仅本场操作人员可确认设备');
    const inSlot=t.slot.equipment.some(e=>e.device===keyValue);
    const inContinuation=s.continuations.some(p=>p.slot===t.id&&
      (p.state==='candidate'||p.state==='adopted')&&p.equipment.some(e=>e.device===keyValue));
    check(inSlot||inContinuation,'device','不属于本场安排的设备');
    check(!deviceIssue(s,keyValue),'device','设备仍在故障中');
  } else {
    check(false,'check','确认类型未知',400);
  }
  t.checks=t.checks.filter(v=>v.kind!==kind||v.key!==keyValue);
  t.checks.push({kind,key:keyValue,at:ctx.at,who:ctx.actor.id});
  note(ctx,'check',t.id,{kind,key:keyValue});
  return gate(s,t);
}

export function reportTrouble(s:State,ctx:Context,raw:unknown) {
  const d=shape(raw,['id','device','basis']);
  const id=key(d.id,'设备故障');
  const device=find(s.devices,key(d.device,'设备'),'设备');
  check(!s.troubles.some(v=>v.id===id),'trouble','故障编号已存在');
  check(!deviceIssue(s,device.id),'trouble-open','设备已有待解决的故障');
  const incident:Trouble={
    id,device:device.id,basis:string(d.basis,'观察依据',400),
    observedAt:ctx.at,reportedBy:ctx.actor.id,resolvedAt:null,resolution:null,
  };
  s.troubles.push(incident);
  const held:string[]=[];
  for (const t of openTurns(s)) {
    const oldBound=t.slot.equipment.filter(v=>v.device===device.id).map(v=>v.cue);
    const plans=s.continuations.filter(p=>p.slot===t.id&&
      (p.state==='candidate'||p.state==='adopted')&&p.equipment.some(e=>e.device===device.id));
    if (!oldBound.length&&!plans.length) continue;
    t.checks=t.checks.filter(v=>v.kind!=='device'||v.key!==device.id);
    const oldDone=new Set(oldRows(t).filter(e=>e.action==='run').map(e=>e.cue));
    const oldPendingCritical=t.edition.cues
      .filter(c=>c.critical&&!oldDone.has(c.id)&&oldBound.includes(c.id)).map(c=>c.id);
    let newPendingCritical:string[]=[];
    const active=continuationOf(s,t);
    if (active&&plans.some(p=>p.id===active.id)) {
      const ed=planEdition(s,active);
      const newDone=new Set(newRows(t).filter(e=>e.action==='run').map(e=>e.cue));
      const newBound=new Map(active.equipment.filter(e=>e.device===device.id).map(e=>[e.cue,true]));
      newPendingCritical=ed.cues.filter(c=>c.critical&&!newDone.has(c.id)&&newBound.has(c.id)).map(c=>c.id);
    }
    const blocksCritical=oldPendingCritical.length>0||newPendingCritical.length>0;
    if (t.status!=='live'||!blocksCritical) continue;
    t.status='held';
    t.changedAt=ctx.at;
    t.interruptions.push({at:ctx.at,code:'device',trouble:id,reason:'一项未办关键提示的设备故障'});
    held.push(t.id);
    notify(s,ctx,{kind:'held',slot:t.slot.id,title:effectiveLabel(s,t),body:'现场暂停，请听从场务安排',programme:t.programme});
  }
  note(ctx,'trouble',id,{device:device.id,held});
  return {incident,held};
}

export function clearTrouble(s:State,ctx:Context,raw:unknown) {
  const d=shape(raw,['id','resolution']);
  const item=find(s.troubles,key(d.id,'故障'),'故障');
  check(item.resolvedAt===null,'trouble-closed','故障已经关闭');
  item.resolvedAt=ctx.at;
  item.resolution=string(d.resolution,'复验结果',400);
  note(ctx,'repair',item.id,{device:item.device});
  return item;
}

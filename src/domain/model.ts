
import type {PackLog} from '../show/pack.js';

import type {Handover} from '../show/handover.js';

export type StageKind = 'platform'|'floor'|'street';
export type CueKind = 'lighting'|'sound'|'projection'|'movement'|'narration';
export type WorkerRole = 'planner'|'manager'|'desk'|'operator'|'observer';
export type RunState = 'admission'|'live'|'held'|'clearance'|'closed'|'cancelled';

export interface Worker {
  id:string;
  role:WorkerRole;
}

export interface Stage {
  id:string;
  name:string;
  kind:StageKind;
  audienceCap:number;
  turnSeconds:number;
  supported:CueKind[];
  entrance:string;
}

export interface Device {
  id:string;
  kind:CueKind;
  name:string;
  stages:string[];
  setupSeconds:number;
  removeSeconds:number;
}

export interface Cue {
  id:string;
  kind:CueKind;
  title:string;
  at:number;
  after:string[];
  critical:boolean;
}

export interface Edition {
  production:string;
  version:number;
  label:string;
  duration:number;
  stageKind:StageKind;
  minimumCrew:number;
  pack:string;
  cues:Cue[];
}

export interface Slot {
  id:string;
  production:string;
  version:number;
  stage:string;
  starts:number;
  admission:number;
  capacity:number;
  crew:string[];
  equipment: {cue:string;device:string}[];
}

export interface Proposal {
  id:string;
  base:number;
  title:string;
  slots:Slot[];
  submittedBy:string;
  state:'candidate'|'adopted'|'outdated';
  observedRevision:number|null;
}

export interface Programme {
  revision:number;
  title:string;
  slots:Slot[];
  publishedAt:number;
  publishedBy:string;
}

export interface Trouble {
  id:string;
  device:string;
  observedAt:number;
  basis:string;
  reportedBy:string;
  resolvedAt:number|null;
  resolution:string|null;
}

export interface Check {
  who:string;
  at:number;
  kind:'crew'|'stage'|'audience'|'device';
  key:string;
}

export interface CueExecution {
  cue:string;
  action:'run'|'skip';
  at:number;
  operator:string;
  note:string|null;
  device:string|null;
  /** 归属段落：旧段（中断前）或新段（核定替代后）。缺省视为旧段，兼容历史记录。 */
  segment?:'old'|'new';
}

/** 核定的口述过渡：中断点上由负责人核定、演员承接的口述段落。 */
export interface TransitionRecord {
  id:string;
  at:number;
  by:string;
  title:string;
  body:string;
  /** 若过渡对应新段中的一条口述提示，记录其提示编号。 */
  cue:string|null;
  continuation:string|null;
  approved:true;
}

/** 新段提示与旧段真实执行之间的跨段前件关系。 */
export interface ContinuationLink {
  cue:string;
  /** 旧节目中已真实执行 run、仍为该新提示承担前件的提示编号。 */
  afterOld:string[];
  /** 新段内部额外的前件提示（通常已包含在节目版本的 after 链中）。 */
  afterNew:string[];
}

/** 不可重演的旧提示（如原叠影）由哪条新段提示等价补足。 */
export interface ContinuationReplacement {
  old:string;
  by:string;
  reason:string;
}

/**
 * 从中断点提出的场次替代方案（接续计划）。
 * candidate 仅后台可见；adopted 后才成为本场实际采用的节目说明。
 */
export interface ContinuationPlan {
  id:string;
  slot:string;
  production:string;
  edition:number;
  pack:string;
  title:string;
  /** 实际中断点时刻（取自场次中断记录，而非提交时刻）。 */
  anchorAt:number;
  interruption:{at:number;code:string;trouble:string|null;reason:string}|null;
  transition:{id:string;title:string;body:string;cue:string|null}|null;
  links:ContinuationLink[];
  equipment:{cue:string;device:string}[];
  replaces:ContinuationReplacement[];
  note:string|null;
  submittedBy:string;
  submittedAt:number;
  packLog:PackLog;
  state:'candidate'|'adopted';
  adoptedAt:number|null;
  adoptedBy:string|null;
  transitionId:string|null;
  /** 新段计时原点：替代后首次 resume 的时刻。 */
  startedAt:number|null;
}

export interface Turn {
  id:string;
  programme:number;
  slot:Slot;
  edition:Edition;
  status:RunState;
  createdAt:number;
  changedAt:number;
  actualStart:number|null;
  actualEnd:number|null;
  ticketedIn:number;
  ticketedOut:number;
  admissionClosed:boolean;
  packLog:PackLog;
  resumptions:{at:number;after:number}[];
  checks:Check[];
  execution:CueExecution[];
  interruptions:{at:number;code:string;trouble:string|null;reason:string}[];
  messages:{at:number;kind:string;body:string;actor:string}[];
  denied:{at:number;code:string;quantity:number}[];
  /** 已核定并启用的中段替代方案编号；null 表示仍按冻结的旧版本演出。 */
  continuationId:string|null;
  /** 中断点核定的口述过渡记录。 */
  transitions:TransitionRecord[];
}

export interface Notice {
  sequence:number;
  kind:'programme'|'admission'|'live'|'held'|'resumed'|'completed'|'cancelled'|'schedule-change';
  slot:string;
  title:string;
  body:string;
  programme:number;
  at:number;
}

export interface Receipt {
  consumer:string;
  sequence:number;
  at:number;
}

export interface State {
  revision:number;
  workers:Worker[];
  stages:Stage[];
  devices:Device[];
  editions:Edition[];
  proposals:Proposal[];
  programmes:Programme[];
  troubles:Trouble[];
  turns:Turn[];
  notices:Notice[];
  receipts:Receipt[];
  handovers:Handover[];
  continuations:ContinuationPlan[];
}

export type Change = {type:string;subject:string;data:unknown};

export interface Context {
  actor:Worker;
  at:number;
  changes:Change[];
}

export function note(ctx:Context,type:string,subject:string,data:unknown) {
  ctx.changes.push({type,subject,data});
}

export function recent(s:State):Programme {
  return s.programmes.at(-1)!;
}

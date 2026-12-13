import type { SessionInfo } from '../../../../shared/api.js';

export const sidebarStorageKey=(owner:string,area:string)=>`codexweb.sidebar.${owner}.${area}`;
export function readSidebarValue<T>(owner:string,area:string,fallback:T):T {
  try {const value=localStorage.getItem(sidebarStorageKey(owner,area));return value===null?fallback:JSON.parse(value) as T;}
  catch{return fallback;}
}
export function saveSidebarValue(owner:string,area:string,value:unknown){try{localStorage.setItem(sidebarStorageKey(owner,area),JSON.stringify(value));}catch{/* the current browser view still works */}}
export function readExpansion(owner:string):Record<string,boolean>{
  const raw=readSidebarValue<unknown>(owner,'project-expansion',{});
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
  return Object.fromEntries(Object.entries(raw).filter(([key,value])=>key.length<=100&&typeof value==='boolean').slice(0,5000));
}
export function revealProjectPath(expansion:Record<string,boolean>,path:readonly string[],force:boolean){
  let next=expansion;
  for(const id of path){if(next[id]===true||(!force&&next[id]===false))continue;if(next===expansion)next={...expansion};next[id]=true;}
  return next;
}
/** Keep existing conversations in their visible positions. Newly discovered sessions go first. */
export function stableSessionOrder<T extends {id:string}>(previous:readonly string[],incoming:readonly T[]):T[]{
  const byId=new Map(incoming.map(item=>[item.id,item]));
  const previousSet=new Set(previous);
  const added=incoming.filter(item=>!previousSet.has(item.id));
  const known=[...new Set(previous)].flatMap(id=>{const item=byId.get(id);return item?[item]:[];});
  return [...added,...known];
}
export function rememberSessionOrder(owner:string,archived:boolean,incoming:SessionInfo[]):SessionInfo[]{
  const area=archived?'archived-order':'active-order';const raw=readSidebarValue<unknown>(owner,area,[]);
  const order=Array.isArray(raw)?raw.filter((id):id is string=>typeof id==='string'):[];
  const stable=stableSessionOrder(order,incoming);saveSidebarValue(owner,area,stable.map(s=>s.id));return stable;
}
export function readProjectIds(owner: string, area: string): string[] {
  const value = readSidebarValue<unknown>(owner, area, []);
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length <= 100))].slice(0, 5000) : [];
}

export function readConversationOrder(owner: string): Record<string, string[]> {
  const value = readSidebarValue<unknown>(owner, 'conversation-order', {});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, ids]) => id.length <= 120 && Array.isArray(ids))
    .map(([id, ids]) => [id, [...new Set((ids as unknown[]).filter((entry): entry is string => typeof entry === 'string' && entry.length <= 100))]]));
}

export function applyProjectOrder<T extends { id: string }>(order: readonly string[], projects: readonly T[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...projects].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
}

export function moveSidebarItem(ids: readonly string[], id: string, target: string, after: boolean): string[] {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return [...ids];
  const next = ids.filter(value => value !== id);
  next.splice(next.indexOf(target) + Number(after), 0, id);
  return next;
}

type ArchiveSession = Pick<SessionInfo, 'id' | 'title' | 'cwd' | 'archivedAt'>;

/** Keep older same-title records accessible without presenting them alongside a current conversation. */
export function splitArchiveVersions<T extends ArchiveSession>(archived: readonly T[], active: readonly ArchiveSession[]) {
  const identity = (session: ArchiveSession) => session.title.trim() ? JSON.stringify([session.cwd, session.title]) : null;
  const activeIds = new Set(active.map(session => session.id));
  const activeTitles = new Set(active.map(identity));
  const byTitle = new Map<string, T>();
  const rows = archived.filter(session => !activeIds.has(session.id));
  for (const session of rows) {
    const key = identity(session);
    if (key === null || activeTitles.has(key)) continue;
    const previous = byTitle.get(key);
    if (!previous || (session.archivedAt ?? 0) > (previous.archivedAt ?? 0)) byTitle.set(key, session);
  }
  const current: T[] = [];
  const history: T[] = [];
  for (const session of rows) {
    const key = identity(session);
    (key === null || byTitle.get(key)?.id === session.id ? current : history).push(session);
  }
  return { current, history };
}

/** A live session gets priority without disturbing the saved order within either group. */
export function runningFirst<T extends {running:boolean}>(items:readonly T[]):T[]{return [...items.filter(item=>item.running),...items.filter(item=>!item.running)];}
export interface ProjectActivity {total:number;running:number}
export function projectActivity(projects:readonly {id:string;parentId?:string}[],groups:ReadonlyMap<string,readonly {running:boolean}[]>):Map<string,ProjectActivity>{
  const parents=new Map(projects.map(p=>[p.id,p.parentId]));const result=new Map<string,ProjectActivity>();
  for(const [id,sessions] of groups){const total=sessions.length;const running=sessions.filter(s=>s.running).length;const seen=new Set<string>();let cursor:string|undefined=id;
    while(cursor&&!seen.has(cursor)){seen.add(cursor);const old=result.get(cursor)??{total:0,running:0};result.set(cursor,{total:old.total+total,running:old.running+running});cursor=parents.get(cursor);}
  }
  return result;
}

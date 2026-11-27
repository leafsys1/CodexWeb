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

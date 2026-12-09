import { randomUUID } from "node:crypto";
import { audioDescription } from "./provider.js";

export type MeshMember = { id:string; room:string; channel:string; seat:string; blocked:boolean; mic:boolean; listeners:Set<string> };
export type MeshGrant = { id:string; peer:string; initiator:boolean; send:boolean; receive:boolean };
type Edge = { id:string; a:string; b:string; ab:boolean; ba:boolean; phase:0|1|2; created:number; retries:number };
export const FREE_STUN = [{urls:"stun:stun.cloudflare.com:3478"}];
export class MeshRegistry {
  private edges = new Map<string,Edge>();
  private last = new Map<string,string>();
  private retry = new Map<string,number>();
  constructor(private emit:(id:string, event:string, payload:unknown)=>void) {}
  reconcile(room:string, members:MeshMember[]) {
    const group=members.filter(m=>m.room===room), byId=new Map(group.map(m=>[m.id,m]));
    const next=new Map<string,Edge>();
    for(let i=0;i<group.length;i++)for(let j=i+1;j<group.length;j++){
      const [a,b]=[group[i],group[j]].sort((x,y)=>x.id<y.id?-1:1);
      if(a.channel!==b.channel)continue;
      const ab=Boolean(a.seat&&!a.blocked&&a.mic&&b.listeners.has(a.id));
      const ba=Boolean(b.seat&&!b.blocked&&b.mic&&a.listeners.has(b.id));
      if(!ab&&!ba)continue;
      const key=a.id+":"+b.id, old=this.edges.get(key);
      next.set(key,old&&old.ab===ab&&old.ba===ba?old:{id:randomUUID(),a:a.id,b:b.id,ab,ba,phase:0,created:Date.now(),retries:0});
    }
    for(const [key,e] of this.edges)if(byId.has(e.a)||byId.has(e.b)||!members.some(m=>m.id===e.a)||!members.some(m=>m.id===e.b))this.edges.delete(key);
    for(const [key,e] of next)this.edges.set(key,e);
    for(const m of group){
      const grants:MeshGrant[]=[];
      for(const e of next.values()){
        if(e.a===m.id)grants.push({id:e.id,peer:e.b,initiator:true,send:e.ab,receive:e.ba});
        else if(e.b===m.id)grants.push({id:e.id,peer:e.a,initiator:false,send:e.ba,receive:e.ab});
      }
      const payload={channel:m.channel,grants}, raw=JSON.stringify(payload);
      if(this.last.get(m.id)!==raw){this.last.set(m.id,raw);this.emit(m.id,"voice:mesh-plan",payload);}
    }
    for(const id of this.last.keys())if(!members.some(m=>m.id===id))this.last.delete(id);
    for(const key of this.retry.keys())if(!this.edges.has(key))this.retry.delete(key);
  }
  signal(from:string,target:string,id:string,value:unknown):void {
    const key=[from,target].sort().join(":"), edge=this.edges.get(key);
    if(!edge||edge.id!==id||Date.now()-edge.created>30000)throw Error("Peer negotiation expired.");
    const initiator=edge.a===from, type=initiator?"offer":"answer";
    if(edge.phase!==(initiator?0:1))throw Error("Invalid negotiation order.");
    const description=audioDescription(value,type);
    const lines=description.sdp.split(/\r?\n/);
    const directions=lines.filter(l=>/^a=(sendrecv|sendonly|recvonly|inactive)$/.test(l));
    const send=initiator?edge.ab:edge.ba,receive=initiator?edge.ba:edge.ab;
    const expected="a="+(send?(receive?"sendrecv":"sendonly"):"recvonly");
    if(directions.length!==1||directions[0]!==expected)throw Error("Peer media direction not authorized.");
    edge.phase=initiator?1:2;
    this.emit(target,"voice:mesh-signal",{peer:from,id,description});
  }
  renew(from:string,target:string,id:string):boolean {
    const key=[from,target].sort().join(":"),edge=this.edges.get(key),now=Date.now();
    if(!edge||edge.id!==id||edge.retries>=1||now-edge.created<12000||(this.retry.get(key)||0)>now)return false;
    this.retry.set(key,now+60000);edge.id=randomUUID();edge.phase=0;edge.created=now;edge.retries++;return true;
  }
  get size(){return this.edges.size;}
}

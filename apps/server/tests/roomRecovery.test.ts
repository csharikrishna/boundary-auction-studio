import assert from "node:assert/strict";
import test from "node:test";
import { parseStoredParticipant,getResumeRoom,rememberResumeRoom,forgetResumeRoom,shouldResyncAfterWake,roomRecoveryDelay,RESUME_ROOM_KEY,stagePendingCredential,readPendingCredential,confirmPendingCredential,clearPendingCredential,withSeatEnrollment } from "../../web/lib/roomRecovery.js";
const credential = (seconds: number) => "p2."+seconds+"."+"a".repeat(32)+"."+"b".repeat(32);
function storageFixture() {
  const map=new Map<string,string>();
  return {getItem:(key:string)=>map.get(key)??null,setItem:(key:string,value:string)=>{map.set(key,value)},removeItem:(key:string)=>{map.delete(key)}};
}
test("resume only points to a room with a locally unexpired, well-formed credential",()=>{
  const storage=storageFixture();
  const now=Date.now();
  storage.setItem("boundary-pid-ABCD",credential(Math.floor(now/1000)+120));
  rememberResumeRoom(storage,"ABCD");
  assert.equal(storage.getItem(RESUME_ROOM_KEY),"ABCD");
  assert.equal(getResumeRoom(storage,now),"ABCD");
  assert.equal(getResumeRoom(storage,now+121000),"");
  storage.removeItem("boundary-pid-ABCD");
  assert.equal(getResumeRoom(storage,now),"");
});
test("invalid hints, credentials and storage failure never create a route or identity",()=>{
  const storage=storageFixture();
  storage.setItem(RESUME_ROOM_KEY,"../admin");
  assert.equal(getResumeRoom(storage),"");
  assert.equal(parseStoredParticipant("p2.fake"),"");
  assert.equal(parseStoredParticipant("p1."+"a".repeat(32)+"."+"b".repeat(32)).length,68);
  assert.equal(getResumeRoom({getItem(){throw new Error("denied")},setItem(){},removeItem(){}}),"");
});
test("forgetting one room does not delete another room's resume hint",()=>{
  const storage=storageFixture(); storage.setItem(RESUME_ROOM_KEY,"ABCD");
  forgetResumeRoom(storage,"WXYZ"); assert.equal(storage.getItem(RESUME_ROOM_KEY),"ABCD");
  forgetResumeRoom(storage,"ABCD"); assert.equal(storage.getItem(RESUME_ROOM_KEY),null);
});
test("long suspension and BFCache restore request revalidation, while backoff stays bounded",()=>{
  assert.equal(shouldResyncAfterWake(100,5099),false);
  assert.equal(shouldResyncAfterWake(100,5100),true);
  assert.equal(shouldResyncAfterWake(null,100,true),true);
  assert.equal(roomRecoveryDelay(0),1000);
  assert.equal(roomRecoveryDelay(99),30000);
});

test("prepared credential survives reload but cannot confer ownership without confirmation",()=>{
  const storage=storageFixture(), now=Math.floor(Date.now()/1000);
  const previous=credential(now+120), next=credential(now+240);
  storage.setItem("boundary-pid-ABCD",previous);
  stagePendingCredential(storage,"ABCD",next,previous);
  assert.equal(getResumeRoom(storage),"ABCD");
  assert.equal(readPendingCredential(storage,"ABCD")?.credential,next);
  assert.equal(confirmPendingCredential(storage,"ABCD",next,false),false);
  assert.equal(storage.getItem("boundary-pid-ABCD"),previous);
  assert.equal(confirmPendingCredential(storage,"ABCD",next,true),true);
  assert.equal(storage.getItem("boundary-pid-ABCD"),next);
  assert.equal(readPendingCredential(storage,"ABCD"),null);
});
test("pending confirmation cannot overwrite another tab's newer identity",()=>{
  const storage=storageFixture(), now=Math.floor(Date.now()/1000);
  const previous=credential(now+120), next=credential(now+240), newer=credential(now+360);
  storage.setItem("boundary-pid-ABCD",previous);
  stagePendingCredential(storage,"ABCD",next,previous);
  storage.setItem("boundary-pid-ABCD",newer);
  assert.equal(confirmPendingCredential(storage,"ABCD",next,true),false);
  assert.equal(storage.getItem("boundary-pid-ABCD"),newer);
  clearPendingCredential(storage,"ABCD",next);
  assert.equal(readPendingCredential(storage,"ABCD"),null);
});
test("invalid or expired pending values are rejected; blocked storage fails before mutation",()=>{
  const storage=storageFixture(), now=Math.floor(Date.now()/1000);
  storage.setItem("boundary-pending-pid-ABCD",JSON.stringify({credential:123,previous:""}));
  assert.equal(readPendingCredential(storage,"ABCD"),null);
  assert.throws(()=>stagePendingCredential(storage,"ABCD",credential(now-1),""));
  assert.throws(()=>stagePendingCredential({getItem:()=>null,setItem(){throw new Error("denied")},removeItem(){}},"ABCD",credential(now+120),""));
});
test("same-room enrollment is serialized even after a rejected operation",async()=>{
  const trace:string[]=[];
  const first=withSeatEnrollment("ABCD",async()=>{trace.push("first");throw new Error("failed");});
  const second=withSeatEnrollment("ABCD",async()=>{trace.push("second");return 2;});
  await assert.rejects(first);
  assert.equal(await second,2);
  assert.deepEqual(trace,["first","second"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { parseStoredParticipant,getResumeRoom,rememberResumeRoom,forgetResumeRoom,shouldResyncAfterWake,roomRecoveryDelay,RESUME_ROOM_KEY } from "../../web/lib/roomRecovery.js";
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

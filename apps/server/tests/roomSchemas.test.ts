import assert from "node:assert/strict";
import test from "node:test";
import { roomCreateSchema } from "../src/http/roomSchemas.js";

test("room creation schema retains defaults and AI difficulty contract", () => {
  const input=roomCreateSchema.parse({});
  assert.equal(input.bidTimerSeconds,10);
  assert.equal(input.startingPurseLakh,12000);
  assert.equal(input.aiBotsEnabled,false);
  assert.equal(input.auctionMode,"mega");
  assert.equal(roomCreateSchema.parse({aiBotsEnabled:true,aiDifficulty:"elite"}).aiDifficulty,"elite");
  assert.equal(roomCreateSchema.parse({creator:{managerName:"  Test  ",teamCode:"mi"}}).creator?.teamCode,"MI");
});

test("room creation schema rejects invalid limits, team colors, and unsupported webhooks", () => {
  for (const input of [{bidTimerSeconds:4},{bidTimerSeconds:61},{maxOverseasPlayers:11},{startingPurseLakh:50001},{aiDifficulty:"unfair"},{roomId:"bad room"},{webhookUrl:"https://example.com/hook"},{extraTeams:[{code:"AA",name:"Team",color:"red"}]}]) {
    assert.equal(roomCreateSchema.safeParse(input).success,false);
  }
});

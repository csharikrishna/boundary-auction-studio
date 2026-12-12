import test from "node:test";
import assert from "node:assert/strict";
import {checkConfiguration,checkLive,REQUIRED_RPCS} from "../lib/production-preflight.mjs";
const env = { NODE_ENV:"production", FRONTEND_ORIGIN:"https://web.invalid", NEXT_PUBLIC_API_URL:"https://api.invalid",NEXT_PUBLIC_SOCKET_URL:"https://api.invalid",SUPABASE_URL:"https://db.invalid", SUPABASE_SERVICE_ROLE_KEY:"sensitive-db-key", REDIS_URL:"rediss://default:secret@redis.invalid:6380", PARTICIPANT_SESSION_SECRET:"a".repeat(32),IMPORT_ADMIN_KEY:"b".repeat(32) };
test("configuration rejects malformed URLs, shared secrets and local bypass without exposing secrets",()=>{
  assert.ok(checkConfiguration(env).every(x=>x.status==="pass"));
  const bad=checkConfiguration({...env,NEXT_PUBLIC_API_URL:"https://user:secret@api.invalid",IMPORT_ADMIN_KEY:env.PARTICIPANT_SESSION_SECRET,ALLOW_LOCAL_ADMIN_BYPASS:"true"});
  assert.equal(bad.filter(x=>x.status==="fail").length,3);
  assert.ok(!JSON.stringify(bad).includes("secret@"));
  assert.ok(!JSON.stringify(bad).includes(env.PARTICIPANT_SESSION_SECRET));
});
test("failed config prevents all live traffic",async()=>{
  const results=await checkLive({...env,SUPABASE_URL:"http://db.invalid"},{fetcher:()=>{throw new Error("must not be called")}});
  assert.equal(results[0].status,"fail");
  assert.match(results[0].detail,/no network/);
});
test("read-only probes check hosted storage, CORS and discovered RPCs, not migration completion",async()=>{
  const calls=[];
  const fetcher=async(url,init)=>{
    calls.push({url,init});
    if(init.headers?.Origin==="https://boundary-untrusted.invalid")return new Response(null,{status:403});
    if(url.endsWith("/boundary-release.json"))return Response.json({version:"test"},{headers:{"cache-control":"no-store"}});
    if(url.endsWith("/api/admin/metrics")&&!init.headers?.["x-admin-key"])return new Response(null,{status:401});
    if(url.endsWith("/health")) return Response.json({ok:true,service:"boundary-auction-api",storage:{cacheMode:"redis",cacheConnected:true,supabaseEnabled:true}},{headers:{"access-control-allow-origin":env.FRONTEND_ORIGIN}});
    if(url.endsWith("/health/live"))return new Response(null,{status:204});
    if(url.endsWith("/api/admin/metrics"))return Response.json({playerEvidence:{status:"active",catalogSha256Match:true,verifiedRecords:83,totalRecords:466,invalidRecordsSkipped:0,sourceVersion:"evidence-v2-"+"a".repeat(64),artifactSha256:"b".repeat(64)},persistenceQueue:{failed:0,failedEvents:0}});
    if(url.endsWith("/rest/v1/"))return Response.json({paths:Object.fromEntries(REQUIRED_RPCS.map(x=>["/rpc/"+x,{post:{}}]))});
    return new Response("<html></html>",{headers:{"content-type":"text/html","content-security-policy":"script-src 'nonce-fixture'; frame-ancestors 'none'","x-content-type-options":"nosniff"}});
  };
  const results=await checkLive(env,{fetcher,expectedArtifactSha256:"b".repeat(64),checkRedis:async()=>[{name:"Redis ping",status:"pass",detail:"fixture"}]});
  assert.equal(results.find(x=>x.name==="Hosted evidence artifact match").status,"pass");
  assert.ok(results.every(x=>x.status!=="fail"));
  assert.ok(results.some(x=>x.status==="manual"&&x.name.includes("Migration")));
  assert.ok(calls.every(x=>x.init.method==="GET"&&x.init.redirect==="error"));
  assert.equal(calls.filter(x=>x.init.headers?.Authorization).length,1);
  assert.ok(!JSON.stringify(results).includes(env.SUPABASE_SERVICE_ROLE_KEY));
});
test("unhealthy hosted storage and missing RPC cannot report pass",async()=>{
  const results=await checkLive(env,{fetcher:async url=>url.endsWith("/health")?Response.json({ok:true,service:"boundary-auction-api",storage:{cacheMode:"memory"}}):url.endsWith("/rest/v1/")?Response.json({paths:{}}):new Response(null,{status:503})});
  assert.equal(results.find(x=>x.name==="Hosted storage").status,"fail");
  assert.equal(results.find(x=>x.name==="Supabase RPC discovery").status,"fail");
});

test("stale hosted artifact and absent enabled-feature RPCs are failures",async()=>{
  const fetcher=async url=>url.endsWith("/api/admin/metrics")?Response.json({playerEvidence:{status:"active",catalogSha256Match:true,verifiedRecords:83,totalRecords:466,invalidRecordsSkipped:0,sourceVersion:"evidence-v2-"+"a".repeat(64),artifactSha256:"b".repeat(64)}}):url.endsWith("/rest/v1/")?Response.json({paths:Object.fromEntries(REQUIRED_RPCS.map(x=>["/rpc/"+x,{post:{}}]))}):new Response(null,{status:503});
  const results=await checkLive({...env,ENABLE_COMPACT_BID_CHECKPOINTS:"true",ENABLE_ARCHIVE_CLEANUP:"true"},{fetcher,expectedArtifactSha256:"c".repeat(64)});
  assert.equal(results.find(x=>x.name==="Hosted evidence artifact match").status,"fail");
  const rpc=results.find(x=>x.name==="Supabase RPC discovery");
  assert.equal(rpc.status,"fail");
  assert.match(rpc.detail,/save_auction_bid_checkpoint/);
  assert.match(rpc.detail,/cleanup_auction_archives/);
});

test("preflight rejects unqualified compression and reused database secret",()=>{
 const bad=checkConfiguration({...env,WS_COMPRESSION_CONCURRENCY:"32",SUPABASE_SERVICE_ROLE_KEY:env.PARTICIPANT_SESSION_SECRET});
 assert.equal(bad.find(x=>x.name==="Compression qualification").status,"fail");
 assert.equal(bad.find(x=>x.name==="Session secret").status,"fail");
});
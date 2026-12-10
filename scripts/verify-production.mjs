import { Redis } from "ioredis";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { checkConfiguration, checkLive } from "./lib/production-preflight.mjs";

async function checkRedis(url) {
  const client = new Redis(url, {lazyConnect:true, connectTimeout:5000, commandTimeout:5000, enableOfflineQueue:false, maxRetriesPerRequest:0, retryStrategy:()=>null});
  client.on("error", () => {}); // Never log a provider URL or credentials.
  const out = [];
  try {
    await client.connect();
    out.push({name:"Redis ping",status:await client.ping()==="PONG"?"pass":"fail",detail:"Direct endpoint connectivity"});
    try {
      const info = await client.info("memory");
      const policy = /^maxmemory_policy:([^\r\n]+)/m.exec(info)?.[1];
      const used = /^used_memory:(\d+)/m.exec(info)?.[1];
      const limit = /^maxmemory:(\d+)/m.exec(info)?.[1];
      out.push({name:"Redis eviction policy",status:policy==="noeviction"?"pass":policy?"fail":"manual",detail:policy==="noeviction"?"noeviction confirmed":policy?"Authoritative locks require noeviction":"Provider did not disclose policy"});
      if (used && limit) out.push({name:"Redis memory",status:Number(limit)>0&&Number(used)>=Number(limit)*0.85?"warn":"pass",detail:"Used "+used+" bytes; reported limit "+limit+" bytes (0 means unlimited in Redis, not provider quota)"});
    } catch { out.push({name:"Redis eviction policy",status:"manual",detail:"INFO memory unavailable; verify provider settings manually"}); }
    return out;
  } finally { client.disconnect(); }
}

const args = process.argv.slice(2);
if (args.some(x => x !== "--live") || args.length > 1) {
  console.error("Usage: npm run verify:production -- [--live]");
  process.exitCode = 2;
} else {
  const configuration = checkConfiguration(process.env);
  const live = args.includes("--live");
  let expectedArtifactSha256;
  if (live) {
    try {
      const raw = readFileSync(new URL("../data/player-evidence.json", import.meta.url), "utf8").replace(/\r\n/g, "\n");
      expectedArtifactSha256 = createHash("sha256").update(raw).digest("hex");
    } catch {
      configuration.push({name:"Local release evidence artifact",status:"fail",detail:"Cannot read expected artifact from release checkout"});
    }
  }
  const results = [...configuration, ...(live && configuration.every(x=>x.status!=="fail") ? await checkLive(process.env,{checkRedis,expectedArtifactSha256}) : [{name:"Live probes",status:"manual",detail:"Not run; explicitly pass --live to contact configured services"}])];
  console.log(JSON.stringify({mode:live?"read-only-live":"configuration-only",results},null,2));
  if (results.some(x=>x.status==="fail")) process.exitCode=1;
  else if (results.some(x=>x.status==="manual")) process.exitCode=2;
}

// Read-only production/staging probe. Explicit targets only; never creates rooms or changes assets.
const [edgeRaw, originRaw, imagePath] = process.argv.slice(2);
function origin(raw) { const u=new URL(raw); if(u.protocol!=="https:"||u.username||u.password||u.pathname!=="/"||u.search||u.hash)throw Error("Supply an HTTPS origin");return u.origin; }
if(!edgeRaw||!originRaw||!imagePath||!/^\/player-images\/[a-z0-9_-]+\/[a-z0-9_-]+\.webp$/i.test(imagePath))throw Error("Usage: node scripts/probe-edge.mjs https://edge.example https://api.example /player-images/player/file.webp");
const edge=origin(edgeRaw),api=origin(originRaw);
async function probe(label,url,init={}) {
  const start=performance.now();
  const r=await fetch(url,{...init,redirect:"error",signal:AbortSignal.timeout(8000)});
  const bytes=(await r.arrayBuffer()).byteLength;
  const row={label,status:r.status,ms:Math.round(performance.now()-start),bytes,cache:r.headers.get("X-Edge-Cache"),control:r.headers.get("Cache-Control"),type:r.headers.get("Content-Type")};
  console.log(JSON.stringify(row));return row;
}
const direct=await probe("origin teams",api+"/api/teams");
const cold=await probe("edge teams",edge+"/edge-api/teams");
const warm=await probe("edge teams repeat",edge+"/edge-api/teams");
const img=await probe("asset",edge+imagePath);
const privateRoute=await probe("private route rejected",edge+"/edge-api/rooms/SMOKE");
const mutation=await probe("non-read rejected",edge+"/edge-api/teams",{method:"POST"});
if([direct,cold,warm,img].some(r=>r.status!==200)||!img.type?.startsWith("image/")||privateRoute.status!==404||mutation.status!==405)process.exitCode=1;
// A hit is not guaranteed: a PoP, TTL or concurrent deploy can differ.

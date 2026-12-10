import { parseArgs } from "node:util";
import { io } from "socket.io-client";
import { runSmoke, smokeOrigin } from "./lib/production-smoke.mjs";

try {
  const {values}=parseArgs({options:{origin:{type:"string"},confirm:{type:"string"},local:{type:"boolean",default:false},execute:{type:"boolean",default:false}}});
  if(!values.execute||!values.origin||!values.confirm)throw new Error("Explicit --execute --origin and --confirm required");
  const origin=smokeOrigin(values.origin,values.confirm,values.local);
  console.log(JSON.stringify(await runSmoke(origin,{connect:io}),null,2));
} catch {
  // Do not print transport errors, response bodies, URLs or credentials.
  console.error("Smoke verification failed. Check the supplied origin/authorization and inspect the isolated QA room in server logs; no automatic mutation retry was attempted.");
  process.exitCode=1;
}

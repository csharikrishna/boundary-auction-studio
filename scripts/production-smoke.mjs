import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import { io } from "socket.io-client";
import { runSmoke, smokeOrigin, SmokeFailure } from "./lib/production-smoke.mjs";

try {
  const {values}=parseArgs({options:{origin:{type:"string"},confirm:{type:"string"},local:{type:"boolean",default:false},execute:{type:"boolean",default:false}}});
  if(!values.execute||!values.origin||!values.confirm)throw new Error("Explicit --execute --origin and --confirm required");
  const origin=smokeOrigin(values.origin,values.confirm,values.local);
  const roomId="QA"+randomBytes(6).toString("hex").toUpperCase();
  console.log("Isolated smoke room: "+roomId);
  console.log(JSON.stringify(await runSmoke(origin,{connect:io,roomId}),null,2));
} catch (error) {
  if(error instanceof SmokeFailure) console.error(error.message);
  // Do not print transport errors, response bodies, URLs or credentials.
  console.error("Smoke verification failed. Check origin/authorization and inspect the reported isolated QA room in server logs; no automatic mutation retry was attempted.");
  process.exitCode=1;
}

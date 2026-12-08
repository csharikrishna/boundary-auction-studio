import {Worker} from "node:worker_threads";
import type {Archive} from "./projection.js";
import {renderPdf,renderXlsx} from "./render.js";
// Production build runs generators in isolated workers. TSX development uses
// the same bounded renderer directly so test runners need no custom loader.
export async function renderArchiveFile(archive:Archive,format:"pdf"|"xlsx"):Promise<Buffer>{
 if(!import.meta.url.endsWith(".js"))return format==="pdf"?renderPdf(archive):renderXlsx(archive);
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL("./exportWorker.js",import.meta.url),{workerData:{archive,format},resourceLimits:{maxOldGenerationSizeMb:64}});
  let settled=false;
  const finish=(error:unknown,data?:Uint8Array)=>{if(settled)return;settled=true;clearTimeout(timer);void worker.terminate();if(error)reject(error);else resolve(Buffer.from(data!));};
  const timer=setTimeout(()=>finish(new Error("Export generation timed out.")),15000);
  worker.once("message",(data:Uint8Array)=>finish(null,data));worker.once("error",err=>finish(err));worker.once("exit",()=>finish(new Error("Export worker exited before producing a file.")));
 });
}

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request } from "node:https";
import { checkServerIdentity } from "node:tls";
import { isAllowedWebhookDestination } from "../auction/rules.js";

const blocked = new BlockList();
for (const [network,bits] of [
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],
  ["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],
  ["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3]
] as const) blocked.addSubnet(network,bits,"ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::",3,"ipv6");
for (const [network,bits] of [["2001::",23],["2001:db8::",32],["2002::",16],["3fff::",20]] as const)
  blocked.addSubnet(network,bits,"ipv6");
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address,"ipv4");
  if (family === 6) return globalV6.check(address,"ipv6") && !blocked.check(address,"ipv6");
  return false;
}

/** DNS validation is tied to the actual connection; no redirects or second DNS lookup. */
export async function deliverWebhook(url: string, payload: string): Promise<void> {
  if (!isAllowedWebhookDestination(url) || Buffer.byteLength(payload) > 8192) throw new Error("Unsupported webhook delivery.");
  const u = new URL(url);
  let timer: NodeJS.Timeout | undefined;
  // lookup overload inference is avoided by resolving the explicit all-address result.
  const resolved = await Promise.race([
    lookup(u.hostname,{all:true,verbatim:true}),
    new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Webhook DNS timeout")),2000);})
  ]).finally(()=>{if(timer)clearTimeout(timer);});
  if (!resolved.length || resolved.some(entry=>!isPublicAddress(entry.address))) throw new Error("Webhook DNS returned a non-public destination.");
  const selected=resolved.find(entry=>entry.family===4) ?? resolved[0];
  await new Promise<void>((resolve,reject)=>{
    const req=request({
      hostname:selected.address, port:443, servername:u.hostname, path:u.pathname,
      method:"POST", agent:false, family:selected.family,
      checkServerIdentity:(_host,cert)=>checkServerIdentity(u.hostname,cert),
      headers:{Host:u.hostname,"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)},
      signal:AbortSignal.timeout(4000)
    },res=>{
      const status=res.statusCode ?? 500;
      res.destroy();
      if(status>=200&&status<300)resolve(); else reject(new Error("Webhook provider returned HTTP "+status));
    });
    req.once("error",reject);
    req.end(payload);
  });
}

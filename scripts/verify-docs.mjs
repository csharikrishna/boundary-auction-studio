import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { resolve, posix } from "node:path";
import { checkSourceContracts, staticEnvKeys } from "./lib/source-contracts.mjs";

const root=execFileSync("git",["rev-parse","--show-toplevel"],{encoding:"utf8"}).trim();
const tracked=execFileSync("git",["ls-files","-z"],{cwd:root,encoding:"utf8"}).split("\0").filter(Boolean);
const trackedSet=new Set(tracked);
const portraitChild=p=>/^(?:data\/player-images|apps\/web\/public\/player-images)\//.test(p);
const dirs=new Set(["."]);
for(const file of tracked){
  let dir=posix.dirname(file);
  while(dir!=="."){if(!portraitChild(dir))dirs.add(dir);dir=posix.dirname(dir);}
}
const errors=[];
for(const dir of dirs){
  const p=dir==="."?"README.md":dir+"/README.md";
  if(!trackedSet.has(p)||!existsSync(resolve(root,p)))errors.push("Missing directory README: "+p);
}
for(const p of ["AGENTS.md","CONTRIBUTING.md","apps/server/AGENTS.md","apps/web/AGENTS.md","apps/server/src/auction-intelligence/AGENTS.md"]){
  if(!trackedSet.has(p))errors.push("Missing agent/contribution guide: "+p);
}
const start="<!-- boundary-docs:begin -->",end="<!-- boundary-docs:end -->";
const readUtf8 = p => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n");
for(const p of tracked.filter(p=>p.endsWith(".md")&&!portraitChild(p))){
  const source=readUtf8(p);
  if(!source.includes(start))continue;
  const body=source.split(start)[1]?.split(end)[0];
  if(body===undefined||!source.includes(end)){errors.push("Invalid managed section: "+p);continue;}
  // Validate relative links in maintained documentation; historical material is not rewritten by this check.
  for(const match of body.matchAll(/\]\(([^\s)]+)\)/g)){
    const raw=match[1].split("#")[0];
    if(!raw||/^(?:[a-z]+:|\/)/i.test(raw))continue;
    try{
      const target=posix.normalize(posix.join(posix.dirname(p),decodeURIComponent(raw)));
      if(!trackedSet.has(target)&&!dirs.has(target))errors.push(p+": broken relative link "+raw);
    }catch{errors.push(p+": malformed link "+raw);}
  }
  const inventory=body.match(/<!-- module-inventory:begin -->\n([\s\S]*?)<!-- module-inventory:end -->/);
  if(inventory){
    const dir=posix.dirname(p);
    const prefix=dir==="."?"":dir+"/";
    const direct=new Set();
    for(const f of tracked){
      if(!f.startsWith(prefix))continue;
      const tail=f.slice(prefix.length),first=tail.split("/")[0];
      if(!first||first==="README.md"||first==="AGENTS.md")continue;
      direct.add(tail.includes("/")?first+"/":first);
    }
    const expected=[...direct].sort().map(x=>"- "+x).join("\n");
    if(inventory[1].trimEnd()!==expected)errors.push(p+": stale direct module inventory; update it with tracked files");
  }
}
const envDoc=readUtf8("docs/ENVIRONMENT.md");
for(const [file,marker] of [[".env.example","root-env"],["apps/web/.env.example","web-env"]]){
  const keys=[...readUtf8(file).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(m=>m[1]).sort();
  const actual=envDoc.split("<!-- "+marker+":begin -->")[1]?.split("<!-- "+marker+":end -->")[0]?.trim();
  if(actual!==keys.map(k=>"- "+k).join("\n"))errors.push("Stale environment inventory: "+file);
}
const contractPath="docs/MODULE-CONTRACTS.md";
errors.push(...checkSourceContracts(contractPath,readUtf8(contractPath),p=>{
  if(!trackedSet.has(p))throw new Error("Untracked source");
  return readUtf8(p);
}));
for(const [source,example] of [
  ["apps/server/src/infra/env.ts",".env.example"],
  ["apps/web/lib/apiUrls.ts","apps/web/.env.example"],
]){
  const declared=new Set([...readUtf8(example).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(m=>m[1]));
  for(const key of staticEnvKeys(source,readUtf8(source))) if(!declared.has(key))errors.push(source+": undocumented environment key "+key+" in "+example);
}
const pkg=JSON.parse(readFileSync(resolve(root,"package.json"),"utf8"));
for(const name of ["verify:docs","verify:architecture","verify:data","typecheck","test","test:load","build"]){
  if(!pkg.scripts?.[name])errors.push("Missing documented npm script: "+name);
}
if(errors.length){console.error(errors.join("\n"));process.exitCode=1;}
else console.log("Documentation verified: "+dirs.size+" tracked directories; managed links, inventories, source symbols, central configuration keys and commands.");

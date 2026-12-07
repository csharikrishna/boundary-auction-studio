import {writeFile,mkdir} from "node:fs/promises";
import {renderArchiveFile} from "../apps/server/dist/exports/exportService.js";
const a={roomId:"VERIFY1",version:1,completedAt:"2026-12-07T00:00:00Z",expiresAt:"2026-12-21T00:00:00Z",mode:"mega",startingPurseLakh:12000,teams:[{code:"CSK",name:"Chennai",manager:"=HYPERLINK(1)",purseLakh:11800,spentLakh:200,squad:[{id:"a",name:"Virat Kohli",role:"Batter",country:"India",overseas:false,priceLakh:200}],lineup:[],lineupStatus:"Not saved"}],rankings:[{rank:1,code:"CSK",name:"Chennai",score:91,grade:"A"}],trades:[]};
await mkdir("release-check",{recursive:true});
for(const format of ["pdf","xlsx"])await writeFile("release-check/final."+format,await renderArchiveFile(a,format));

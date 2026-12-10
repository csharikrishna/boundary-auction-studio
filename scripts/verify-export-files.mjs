import {writeFile,mkdir} from "node:fs/promises";
import {renderArchiveFile} from "../apps/server/dist/exports/exportService.js";
const a={roomId:"VERIFY1",version:1,completedAt:"2026-12-07T00:00:00Z",expiresAt:"2026-12-21T00:00:00Z",mode:"mega",startingPurseLakh:12000,teams:[{code:"CSK",name:"Chennai",manager:"=HYPERLINK(1)",purseLakh:11800,spentLakh:200,squad:[{id:"a",name:"Virat Kohli",role:"Batter",country:"India",overseas:false,priceLakh:200}],lineup:[],lineupStatus:"Not saved"}],rankings:[{rank:1,code:"CSK",name:"Chennai",score:91,grade:"A"}],trades:[]};
await mkdir("release-check",{recursive:true});
for(const format of ["pdf","xlsx"])await writeFile("release-check/final."+format,await renderArchiveFile(a,format));

const championship={...a,result:{policy:"championship-v1",outcome:"champion",targetSquad:18,targetLineup:11,roleTargets:{wk:3,bat:5,ar:4,bowl:6},processedLots:466,totalLots:466,competingTeams:2,leaderCodes:["CSK"],awards:[{category:"balance",teamCodes:["CSK"],points:30}]},rankings:[{...a.rankings[0],manager:"Manager",playersCount:18,verifiedPlayers:12,breakdown:{depth:25,balance:30,starXI:24,efficiency:12},scoringLineup:[{id:"a",name:"Virat Kohli",role:"Batter",overseas:false}]}]};
const sale={id:"a",name:"Virat Kohli",role:"Batter",currentTeam:"CSK",originalTeam:"CSK",auctionPriceLakh:200,basePriceLakh:100,bidCount:3,lot:1};
championship.analytics={soldCount:1,unsoldCount:465,remainingCount:0,totalBids:3,knownSales:1,missingSales:0,knownAuctionSpendLakh:200,sales:[sale],teams:[{code:"CSK",name:"Chennai",knownAuctionSpendLakh:200,knownAuctionBuys:1,netSpentLakh:200,remainingLakh:11800,adjustedBudgetLakh:12000,tradeNetLakh:0,budgetUsedPct:1.7,bids:3,squadSize:1}],highlights:{highest:[sale],bargains:[sale],lowestMarkup:2,mostActive:["CSK"],maxBids:3,mostTrades:[],maxTrades:0},cashTrades:0,swaps:0};
for(const format of ["pdf","xlsx"])await writeFile("release-check/championship."+format,await renderArchiveFile(championship,format));

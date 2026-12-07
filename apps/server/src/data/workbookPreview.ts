import { inflateRawSync } from "node:zlib";
import { posix } from "node:path";
import { SaxesParser } from "saxes";

const MAX_ENTRY = 16 * 1024 * 1024;
const MAX_ARCHIVE = 64 * 1024 * 1024;
const MAX_ENTRIES = 1000;
type Entry = { method: number; compressed: number; size: number; crc: number; offset: number };
const crcTable = Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++) n=(n&1)?(0xedb88320^(n>>>1)):(n>>>1);
  return n>>>0;
});
function checksum(bytes: Buffer): number {
  let crc=0xffffffff;
  for(const byte of bytes) crc=crcTable[(crc^byte)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}

/** Read only requested OOXML ZIP entries. Reject ZIP64, encrypted or oversized archives. */
class WorkbookArchive {
  private entries = new Map<string, Entry>();
  constructor(private bytes: Buffer) {
    let end = -1;
    for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--) {
      if(bytes.readUInt32LE(i)===0x06054b50 && i+22+bytes.readUInt16LE(i+20)===bytes.length){end=i;break;}
    }
    if(end<0) throw new Error("Invalid XLSX archive.");
    const count=bytes.readUInt16LE(end+10);
    const start=bytes.readUInt32LE(end+16), length=bytes.readUInt32LE(end+12);
    if(bytes.readUInt16LE(end+4)||bytes.readUInt16LE(end+6)||bytes.readUInt16LE(end+8)!==count||
       count>MAX_ENTRIES||count===0||start+length!==end) throw new Error("Unsupported or oversized XLSX archive.");
    let cursor=start, total=0;
    for(let i=0;i<count;i++){
      if(cursor+46>end||bytes.readUInt32LE(cursor)!==0x02014b50) throw new Error("Invalid XLSX entry.");
      const flags=bytes.readUInt16LE(cursor+8), method=bytes.readUInt16LE(cursor+10);
      const crc=bytes.readUInt32LE(cursor+16),compressed=bytes.readUInt32LE(cursor+20),size=bytes.readUInt32LE(cursor+24);
      const nameLength=bytes.readUInt16LE(cursor+28),extra=bytes.readUInt16LE(cursor+30),comment=bytes.readUInt16LE(cursor+32),offset=bytes.readUInt32LE(cursor+42);
      const next=cursor+46+nameLength+extra+comment;
      if(next>end||!nameLength||flags&1||![0,8].includes(method)||size>MAX_ENTRY||compressed>bytes.length||offset>=start) throw new Error("Unsupported or oversized XLSX entry.");
      const name=bytes.toString("utf8",cursor+46,cursor+46+nameLength);
      if(name.startsWith("/")||name.includes("\\")||name.split("/").includes("..")||this.entries.has(name)) throw new Error("Invalid XLSX entry path.");
      total+=size;if(total>MAX_ARCHIVE)throw new Error("XLSX expanded size exceeds the limit.");
      if(offset+30>start||bytes.readUInt32LE(offset)!==0x04034b50||bytes.readUInt16LE(offset+8)!==method)throw new Error("Invalid XLSX local header.");
      const localNameLength=bytes.readUInt16LE(offset+26),localExtra=bytes.readUInt16LE(offset+28);
      const dataOffset=offset+30+localNameLength+localExtra;
      if(dataOffset+compressed>start||bytes.toString("utf8",offset+30,offset+30+localNameLength)!==name)throw new Error("Invalid XLSX entry bounds.");
      this.entries.set(name,{method,compressed,size,crc,offset:dataOffset});
      cursor=next;
    }
    if(cursor!==end)throw new Error("Invalid XLSX central directory.");
  }
  has(name:string){return this.entries.has(name);}
  read(name:string):string{
    const entry=this.entries.get(name);if(!entry)throw new Error("Required XLSX part is missing.");
    const packed=this.bytes.subarray(entry.offset,entry.offset+entry.compressed);
    const plain=entry.method===0?packed:inflateRawSync(packed,{maxOutputLength:Math.max(1,entry.size)});
    if(plain.length!==entry.size||checksum(plain)!==entry.crc)throw new Error("Corrupt XLSX entry.");
    return plain.toString("utf8");
  }
}
const local=(name:string)=>name.split(":").at(-1)!;
function parseXml(xml:string, handlers:{
  open?:(name:string,attrs:Record<string,string>)=>void;
  close?:(name:string)=>void;
  text?:(text:string)=>void;
}){
  const parser=new SaxesParser({xmlns:false});
  parser.on("doctype",()=>{throw new Error("DTD is not allowed in XLSX XML.");});
  parser.on("error",()=>{throw new Error("Invalid XLSX XML.");});
  parser.on("opentag",tag=>handlers.open?.(local(tag.name),tag.attributes));
  parser.on("closetag",tag=>handlers.close?.(local(tag.name)));
  parser.on("text",text=>handlers.text?.(text));
  parser.on("cdata",text=>handlers.text?.(text));
  parser.write(xml).close();
}
function strings(xml:string):string[]{
  const out:string[]=[];let value="",inItem=false,inText=false;
  parseXml(xml,{open(name){if(name==="si"){inItem=true;value="";}if(name==="t"&&inItem)inText=true;},
    close(name){if(name==="t")inText=false;if(name==="si"){out.push(value);inItem=false;if(out.length>100000)throw new Error("Too many shared strings.");}},
    text(text){if(inText){value+=text;if(value.length>32767)throw new Error("XLSX cell text is too large.");}}});
  return out;
}
type Rows=Map<number,Map<number,string>>;
function sheetRows(xml:string,shared:string[]):Rows {
  const rows:Rows=new Map();let row=0,column=0,type="",value="",capture=false,cell=false;
  parseXml(xml,{
    open(name,attrs){
      if(name==="row"){row=Number(attrs.r);if(!Number.isInteger(row)||row<1||row>10000)throw new Error("Too many XLSX rows.");column=0;}
      if(name==="c"){
        if(!row)throw new Error("Invalid XLSX cell.");
        const letters=(attrs.r||"").match(/^([A-Z]+)[0-9]+$/)?.[1];
        column=letters?[...letters].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0):column+1;
        if(column>200)throw new Error("Too many XLSX columns.");
        type=attrs.t||"";value="";cell=true;
      }
      if(cell&&(name==="v"||name==="t"))capture=true;
    },
    text(text){if(capture){value+=text;if(value.length>32767)throw new Error("XLSX cell text is too large.");}},
    close(name){
      if(name==="v"||name==="t")capture=false;
      if(name==="c"){
        if(type==="s"){const index=Number(value);if(!Number.isInteger(index)||index<0||index>=shared.length)throw new Error("Invalid shared string index.");value=shared[index];}
        const cells=rows.get(row)||new Map<number,string>();cells.set(column,value.trim());rows.set(row,cells);
        cell=false;
      }
      if(name==="row")row=0;
    }
  });return rows;
}
function resolveTarget(target:string):string {
  const name=target.startsWith("/")?target.slice(1):posix.normalize("xl/"+target);
  if(!name.startsWith("xl/")||name.includes("\\")||name.split("/").includes(".."))throw new Error("Invalid workbook relationship.");
  return name;
}

/** Validate the reference workbook without importing a mutable spreadsheet object model. */
export function previewAuctionWorkbook(bytes:Buffer){
  const zip=new WorkbookArchive(bytes);
  const sheets=new Map<string,string>(), relationships=new Map<string,string>();
  let sharedPath="xl/sharedStrings.xml";
  parseXml(zip.read("xl/workbook.xml"),{open(name,attrs){if(name==="sheet"&&attrs.name&&attrs["r:id"])sheets.set(attrs.name,attrs["r:id"]);}});
  parseXml(zip.read("xl/_rels/workbook.xml.rels"),{open(name,attrs){
    if(name!=="Relationship"||attrs.TargetMode==="External"||!attrs.Target)return;
    if(attrs.Type?.endsWith("/worksheet"))relationships.set(attrs.Id,resolveTarget(attrs.Target));
    if(attrs.Type?.endsWith("/sharedStrings"))sharedPath=resolveTarget(attrs.Target);
  }});
  const shared=zip.has(sharedPath)?strings(zip.read(sharedPath)):[];
  function getSheet(name:string):Rows {
    const id=sheets.get(name), target=id&&relationships.get(id);
    if(!target)throw new Error("Workbook must contain 'All Purchases' and 'Team Summary' sheets.");
    return sheetRows(zip.read(target),shared);
  }
  const purchases=getSheet("All Purchases"),summary=getSheet("Team Summary");
  const header=(rows:Rows,index:number,title:string)=>[...(rows.get(index)||[])].find(([,value])=>value===title)?.[0];
  const nameCol=header(purchases,4,"Player Name"),teamCol=header(purchases,4,"Team Code"),idCol=header(purchases,4,"Player ID");
  const summaryHeader=header(summary,4,"Players Bought") ? 4 : 3;
  const countCol=header(summary,summaryHeader,"Players Bought");
  if(!nameCol||!teamCol||!idCol||!countCol)throw new Error("Workbook header row is missing required columns.");
  const warnings:string[]=[];let count=0,summaryTotal=0;const seen=new Set<string>();
  for(const [index,row] of purchases){
    if(index<5||!row.get(nameCol))continue;count++;
    const id=row.get(idCol)||"",team=row.get(teamCol)||"";
    if(!id||!team)warnings.push("A purchase row is missing a player ID or team code.");
    if(id&&seen.has(id))warnings.push("Duplicate player ID in purchases.");
    seen.add(id);
  }
  for(let i=summaryHeader+1;i<=summaryHeader+10;i++){
    const raw=summary.get(i)?.get(countCol)||"0",value=Number(raw);
    if(!Number.isSafeInteger(value)||value<0)throw new Error("Invalid team summary player count.");
    summaryTotal+=value;
  }
  if(summaryTotal!==count)warnings.push("All Purchases contains "+count+" detail rows, while Team Summary reports "+summaryTotal+" players. The workbook was parsed but not activated.");
  return { purchases:count, teamSummaryPlayers:summaryTotal, warnings:[...new Set(warnings)] };
}

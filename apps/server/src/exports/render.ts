import {deflateRawSync} from "node:zlib";
import {reportSheets,workbookSheets,type Archive,type Cell} from "./projection.js";
const crcTable=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(b:Buffer){let c=0xffffffff;for(const v of b)c=crcTable[(c^v)&255]!^(c>>>8);return (c^0xffffffff)>>>0;}
function zip(files:Record<string,string>):Buffer{
 const blocks:Buffer[]=[],central:Buffer[]=[];let offset=0;
 for(const [name,value] of Object.entries(files)){
  const n=Buffer.from(name),raw=Buffer.from(value),body=deflateRawSync(raw),crc=crc32(raw);
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(8,8);h.writeUInt32LE(crc,14);h.writeUInt32LE(body.length,18);h.writeUInt32LE(raw.length,22);h.writeUInt16LE(n.length,26);
  const d=Buffer.alloc(46);d.writeUInt32LE(0x02014b50);d.writeUInt16LE(20,4);d.writeUInt16LE(20,6);d.writeUInt16LE(8,10);d.writeUInt32LE(crc,16);d.writeUInt32LE(body.length,20);d.writeUInt32LE(raw.length,24);d.writeUInt16LE(n.length,28);d.writeUInt32LE(offset,42);
  blocks.push(h,n,body);central.push(d,n);offset+=h.length+n.length+body.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...blocks,directory,end]);
}
function xml(v:string){return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");}
export function spreadsheetString(v:string){return /^[\s]*[=+\-@]/.test(v)?"'"+v:v;}
function cell(v:Cell,i:number,j:number){const ref=String.fromCharCode(65+j)+(i+1);return typeof v==="number"&&Number.isFinite(v)?'<c r="'+ref+'"><v>'+v+'</v></c>':'<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xml(spreadsheetString(String(v)))+'</t></is></c>';}
export function renderXlsx(a:Archive){
 const sheets=workbookSheets(a),files:Record<string,string>={};
 const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main",rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships",pkg="http://schemas.openxmlformats.org/package/2006/relationships";
 files["[Content_Types].xml"]='<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("")+'</Types>';
 files["_rels/.rels"]='<Relationships xmlns="'+pkg+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>';
 files["xl/workbook.xml"]='<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets>'+sheets.map((s,i)=>'<sheet name="'+xml(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join("")+'</sheets></workbook>';
 files["xl/_rels/workbook.xml.rels"]='<Relationships xmlns="'+pkg+'">'+sheets.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join("")+'</Relationships>';
 sheets.forEach((s,i)=>{files["xl/worksheets/sheet"+(i+1)+".xml"]='<worksheet xmlns="'+ns+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="11" width="22" customWidth="1"/></cols><sheetData>'+s.rows.map((row,j)=>'<row r="'+(j+1)+'">'+row.map((v,k)=>cell(v,j,k)).join("")+'</row>').join("")+'</sheetData></worksheet>';});
 return zip(files);
}
// Built-in PDF fonts: printable ASCII fallback; workbook retains Unicode.
function ascii(v:unknown){return String(v??"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/₹/g,"INR ").replace(/[^\x20-\x7e]/g,"?");}
function escapePdf(v:unknown){return ascii(v).replace(/([\\()])/g,"\\$1");}
function wrap(v:string,width=72){const out:string[]=[];let s=ascii(v);while(s.length>width){let i=s.lastIndexOf(" ",width);if(i<1)i=width;out.push(s.slice(0,i));s=s.slice(i).trimStart();}out.push(s);return out;}
export function renderPdf(a:Archive){
 const pages:string[][]=[];
 for(const sheet of reportSheets(a)){
  const heading=sheet.name,rows=sheet.rows.map(row=>wrap(row.join("  |  ")));let lines=[heading,""];
  for(const row of rows){if(lines.length+row.length>43){pages.push(lines);lines=[heading+" (continued)","",...wrap(sheet.rows[0].join("  |  ")),""];}lines.push(...row);}pages.push(lines);
 }
 const objs:string[]=["<< /Type /Catalog /Pages 2 0 R >>","","<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"],kids:number[]=[];
 pages.forEach((lines,i)=>{const p=objs.length+1,stream=p+1;kids.push(p);
 const content="0.06 0.13 0.29 rg 0 780 595 62 re f\n1 1 1 rg BT /F2 20 Tf 36 807 Td (Boundary | Final Auction Report) Tj ET\n0.1 0.15 0.25 rg BT /F1 10 Tf 36 760 Td (Room "+escapePdf(a.roomId)+" | "+escapePdf(a.mode)+") Tj ET\n"+lines.map((l,j)=>"BT /"+(j===0?"F2 16":"F1 10")+" Tf 36 "+(734-j*15)+" Td ("+escapePdf(l)+") Tj ET").join("\n")+"\n0.35 0.4 0.5 rg BT /F1 9 Tf 36 32 Td (Boundary Auction Studio | Page "+(i+1)+" of "+pages.length+") Tj ET";
 objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents "+stream+" 0 R >>","<< /Length "+Buffer.byteLength(content)+" >>\nstream\n"+content+"\nendstream");});
 objs[1]="<< /Type /Pages /Count "+kids.length+" /Kids ["+kids.map(k=>k+" 0 R").join(" ")+"] >>";
 let pdf="%PDF-1.4\n";const offsets=[0];objs.forEach((o,i)=>{offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+" 0 obj\n"+o+"\nendobj\n";});const x=Buffer.byteLength(pdf);pdf+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(v=>String(v).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+x+"\n%%EOF\n";return Buffer.from(pdf);
}

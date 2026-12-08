"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
export default function ArchivePage(){
 const [ids,setIds]=useState<string[]>([]),[ready,setReady]=useState(false),[theme,setTheme]=useState<"light"|"dark">("light");
 useEffect(()=>{try{if(localStorage.getItem("boundary-theme")==="dark")setTheme("dark");const saved=JSON.parse(localStorage.getItem("boundary-recent-rooms")||"[]");if(Array.isArray(saved))setIds(saved.filter((x):x is string=>typeof x==="string"&&/^[A-Z0-9-]{4,16}$/.test(x)).slice(0,30));}catch{}finally{setReady(true);}},[]);
 return <main className="arena-shell archive-page" data-theme={theme}><Link href="/" className="secondary-button">Back to lobby</Link><h1>My recent auctions</h1><p>Rooms remembered on this device. Access and retention are checked by the server when opened.</p>{!ready?<p role="status">Loading…</p>:ids.length?ids.map(id=><article className="arena-card archive-section" key={id}><Link href={"/room/"+id}>Open auction {id} →</Link></article>):<p>No remembered auctions yet.</p>}</main>;
}

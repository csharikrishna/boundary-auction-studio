"use client";
import {useEffect,useRef,type ReactNode} from "react";
export function TradeReviewDialog({titleId,busy,onClose,children}:{titleId:string;busy:boolean;onClose:()=>void;children:ReactNode}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const el=ref.current;const previous=document.activeElement as HTMLElement|null;if(el&&!el.open)el.showModal();return()=>{if(el?.open)el.close();previous?.focus();};},[]);
 return <dialog ref={ref} className="arena-card trade-confirm-modal trade-native-dialog" role="dialog" aria-labelledby={titleId} aria-modal="true" onCancel={e=>{e.preventDefault();if(!busy)onClose();}} onKeyDown={e=>{e.stopPropagation();}}>{children}</dialog>;
}

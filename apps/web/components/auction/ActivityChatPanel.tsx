"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Download, Gavel, MessageSquare, Send, Share2 } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { QUICK_CHEERS, formatRelativeAgo } from "../../lib/squadUtils";
import { downloadSquadCardPng } from "../../lib/squadCard";
import { formatMoney, getTeamMeta } from "../../lib/teams";

interface ActivityChatPanelProps {
  ctrl: AuctionRoomController;
  variant?: "card" | "docked";
}

export function ActivityChatPanel({ ctrl, variant = "card" }: ActivityChatPanelProps) {
  const { room, feedItems, teamLookup, myParticipant, chatText, setChatText, sendChat, shareWhatsApp } = ctrl;
  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const [filter, setFilter] = useState<"all" | "auction" | "chat">("all");
  const [awayFromLive, setAwayFromLive] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const pinnedRef = useRef(true);
  const liveFeed=feedItems.filter(item=>filter==="all"||(filter==="chat"?item.kind==="chat":item.kind==="event")).slice(0,75).reverse();
  const [frozen,setFrozen]=useState<typeof liveFeed|null>(null);
  const seenRef=useRef(new Set<string>());
  const chronologicalFeed=frozen??liveFeed;
  const latestItemKey=liveFeed.at(-1)?.id??"";
  const jump=()=>{pinnedRef.current=true;setFrozen(null);setAwayFromLive(false);setUnreadCount(0);};
  useLayoutEffect(()=>{
    const el=feedScrollRef.current;
    if(!el)return;
    const keys=new Set(liveFeed.map(item=>item.id));
    if(!pinnedRef.current){
      const count=liveFeed.filter(item=>!seenRef.current.has(item.id)).length;
      if(count)setUnreadCount(n=>n+count);
    }else{
      el.scrollTop=el.scrollHeight;
      setUnreadCount(0);
    }
    seenRef.current=keys;
  },[latestItemKey,liveFeed.length,filter,frozen]);
  if (!room) return null;

  const content = (
    <>
      <div className="feed-filter-bar" aria-label="Activity filters">
        {(["all","auction","chat"] as const).map((key) => <button key={key} type="button" aria-pressed={filter===key} onClick={() => { jump();setFilter(key); }}>{key==="all"?"All":key==="auction"?"Auction":"Chat"}</button>)}
        {awayFromLive && <button type="button" onClick={()=>jump()}>{unreadCount > 0 ? `Jump to live (${unreadCount}) ↓` : "Jump to live ↓"}</button>}
      </div>
      <div className="feed-scroll" ref={feedScrollRef} onScroll={()=>{const el=feedScrollRef.current;if(!el)return;const near=el.scrollHeight-el.scrollTop-el.clientHeight<48;if(near){if(!pinnedRef.current)jump();}else if(pinnedRef.current){pinnedRef.current=false;setFrozen(liveFeed);setAwayFromLive(true);}}}>
        {chronologicalFeed.length === 0 ? (
          <div className="feed-empty">{filter === "all" ? "Activity and live manager chat will appear here." : filter === "chat" ? "No chat messages yet." : "No auction activity yet."}</div>
        ) : (
          chronologicalFeed.map((item) => {
            if (item.kind === "chat") {
              const c = item.chat;
              const teamObj = c.teamCode ? teamLookup.get(c.teamCode) : undefined;
              const meta = getTeamMeta(c.teamCode, teamObj);
              if (c.isSystem) {
                return (
                  <div key={c.id} className="feed-system-note">
                    ⚙ {c.message}
                  </div>
                );
              }
              return (
                <div key={c.id} className="feed-chat-bubble">
                  <span className="chat-avatar" style={{ background: meta.color }}>
                    {c.senderName.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="chat-body">
                    <div className="chat-meta">
                      <strong>{c.senderName}</strong>
                      {c.teamCode && <span style={{ color: meta.accent || meta.color }}>{meta.shortName}</span>}
                    </div>
                    <p>{c.message}</p>
                  </div>
                </div>
              );
            }

            const ev = item.event;
            if (ev.type === "PLAYER_SOLD") {
              const soldTeam = ev.teamCode ? teamLookup.get(ev.teamCode) : undefined;
              const meta = getTeamMeta(ev.teamCode, soldTeam);
              return (
                <div key={ev.id} className="feed-sold-card" style={{ "--team-color": meta.color } as CSSProperties}>
                  <div className="sold-card-top">
                    <span className="team-badge-sq" style={{ background: meta.color }}>
                      {meta.code.slice(0, 1)}
                    </span>
                    <div>
                      <strong>
                        {ev.playerName} → {formatMoney(ev.priceLakh || 0)}
                      </strong>
                      <small>
                        {meta.fullName}{soldTeam?.ownerName?` (${soldTeam.ownerName})`:""} {meta.cheer}
                      </small>
                    </div>
                    <span className="sold-pill">SOLD</span>
                  </div>
                  {soldTeam && (
                    <div className="sold-card-actions">
                      <button type="button" onClick={() => downloadSquadCardPng(soldTeam, room.roomId)}>
                        <Download size={12} /> Save Squad PNG
                      </button>
                      <button type="button" onClick={shareWhatsApp}>
                        <Share2 size={12} /> Share
                      </button>
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div key={ev.id} className="feed-event-line">
                <span className="feed-event-icon">
                  <Gavel size={12} />
                </span>
                <span className="feed-event-text">{ev.teamCode&&teamLookup.get(ev.teamCode)?.ownerName&&<strong>{ev.teamCode} ({teamLookup.get(ev.teamCode)?.ownerName}) · </strong>}{ev.message}</span>
                <time className="feed-event-time">{formatRelativeAgo(ev.at)}</time>
              </div>
            );
          })
        )}
      </div>

      <div className="chat-composer-wrap">
        <div className="quick-cheers">
          {QUICK_CHEERS.map((cheer) => (
            <button
              key={cheer.label}
              type="button"
              disabled={!myParticipant}
              title={cheer.message}
              onClick={() => void sendChat(cheer.message)}
            >
              {cheer.label}
            </button>
          ))}
        </div>
        <form
          className="chat-form"
          onSubmit={(e) => {
            e.preventDefault();
            void sendChat();
          }}
        >
          <input
            type="text"
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            placeholder={myParticipant ? "Type a message..." : "Join a team to chat..."}
            disabled={!myParticipant}
            maxLength={280}
          />
          <button type="submit" disabled={!myParticipant || !chatText.trim()} aria-label="Send message">
            <Send size={15} />
          </button>
        </form>
      </div>
    </>
  );

  if (variant === "docked") {
    return (
      <aside className="desk-chat-card" aria-label="Activity and Chat">
        <div className="desk-chat-head">
          <strong>
            <MessageSquare size={15} /> Activity &amp; Chat
          </strong>
          <span className="desk-count-badge">{feedItems.length}</span>
        </div>
        {content}
      </aside>
    );
  }

  return <section className="arena-card feed-panel">{content}</section>;
}

#!/usr/bin/env python3
"""Research-only contextual skill calibration, historical candidate selection and export.
All ratings are derived from observed delivery outcomes; not a live provider.
"""
import argparse, collections, hashlib, json, math, re, zipfile
from pathlib import Path
import numpy as np
from scipy.stats import spearmanr
from scipy.special import expit

VERSION="contextual-career-research-v1"
WICKET_VALUE=8.0  # experimental policy, not a player score or learned causal value
MIN_CELL=300
CREDITED={"bowled","caught","caught and bowled","lbw","stumped","hit wicket"}
NON_DISMISSAL={"retired hurt","retired not out"}
ALIASES={"NatWest T20 Blast":"T20 Blast","Vitality Blast":"T20 Blast","Vitality Blast Men":"T20 Blast",
         "CSA Pro20":"CSA T20 Challenge","MiWAY T20 Challenge":"CSA T20 Challenge","Ram Slam T20 Challenge":"CSA T20 Challenge",
         "HRV Cup":"Super Smash","HRV Twenty20":"Super Smash"}

def sha(path):
    with Path(path).open("rb") as f: return hashlib.file_digest(f,"sha256").hexdigest()

def load(archive,as_of):
    rows=[]; records={}; match_ids=set(); counts=collections.Counter()
    def person(rid):
        return records.setdefault(rid,{"names":collections.Counter(),"teams":collections.Counter(),"matches":0,
              "ipl_matches":0,"first":None,"last":None,"bat_innings":0,"runs":0,"balls":0,"dismissals":0,
              "bowl_innings":0,"legal_balls":0,"bowling_runs":0,"wickets":0,"catches":0,"stumpings":0,"runouts":0})
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            if not re.fullmatch(r"[0-9]+\.json",item.filename): continue
            mid=int(item.filename[:-5])
            if mid in match_ids: raise ValueError("Duplicate match ID")
            match_ids.add(mid)
            m=json.loads(z.read(item)); info=m["info"]; day=info["dates"][0]
            if info.get("gender")!="male" or info.get("match_type")!="T20" or info.get("overs")!=20 or info.get("balls_per_over")!=6 or day>as_of: continue
            league="T20I" if info.get("team_type")=="international" else info.get("event",{}).get("name")
            if not league: continue
            league=ALIASES.get(league,league); year=int(day[:4]); counts["matches"]+=1
            registry=info.get("registry",{}).get("people",{})
            seen=set()
            for team,names in info.get("players",{}).items():
                for name in names:
                    rid=registry.get(name)
                    if not rid or rid in seen: continue
                    seen.add(rid); p=person(rid); p["names"][name]+=1;p["teams"][team]+=1
                    p["matches"]+=1;p["ipl_matches"]+=int(league=="Indian Premier League")
                    p["first"]=min(p["first"] or day,day);p["last"]=max(p["last"] or day,day)
            # Shortened/altered innings are retained in raw stats, not in contextual comparisons.
            eligible=not info.get("outcome",{}).get("method") and len([i for i in m.get("innings",[]) if not i.get("super_over")])==2
            target=[i for i in m.get("innings",[]) if not i.get("super_over")]
            eligible=eligible and target[1].get("target",{}).get("overs")==20 if len(target)==2 else False
            groups=collections.defaultdict(lambda:[0,0.0,0.0])
            for ix,inn in enumerate(target):
                if ix>1: continue
                bat_seen=set();bowl_seen=set()
                for over in inn.get("overs",[]):
                    phase=0 if over["over"]<6 else 1 if over["over"]<15 else 2
                    for dv in over["deliveries"]:
                        extras=dv.get("extras",{}); wide=extras.get("wides",0);nb=extras.get("noballs",0)
                        legal=not wide and not nb
                        br=dv["runs"]["batter"];total=dv["runs"]["total"]
                        con=total-sum(extras.get(x,0) for x in ("byes","legbyes","penalty"))
                        batter=registry.get(dv.get("batter")); non=registry.get(dv.get("non_striker"));bowler=registry.get(dv.get("bowler"))
                        wickets=dv.get("wickets",[])
                        striker_out=sum(w["kind"] not in NON_DISMISSAL and w.get("player_out")==dv.get("batter") for w in wickets)
                        bw=sum(w["kind"] in CREDITED for w in wickets)
                        for rid in (batter,non):
                            if rid: bat_seen.add(rid)
                        if batter:
                            p=person(batter);p["runs"]+=br;p["balls"]+=int(not wide)
                            if eligible and not wide:
                                v=br-WICKET_VALUE*striker_out
                                a=groups[(batter,0,ix,phase)];a[0]+=1;a[1]+=v;a[2]+=v*v
                        if bowler:
                            bowl_seen.add(bowler);p=person(bowler);p["legal_balls"]+=int(legal);p["bowling_runs"]+=con;p["wickets"]+=bw
                            if eligible:
                                v=-con+WICKET_VALUE*bw
                                a=groups[(bowler,1,ix,phase)];a[0]+=1;a[1]+=v;a[2]+=v*v
                        for w in wickets:
                            out=registry.get(w.get("player_out"))
                            if out and w["kind"] not in NON_DISMISSAL: person(out)["dismissals"]+=1
                            fielders=w.get("fielders",[])
                            if w["kind"]=="caught and bowled" and not fielders and bowler: person(bowler)["catches"]+=1
                            for f in fielders:
                                rid=registry.get(f.get("name"))
                                if not rid: continue
                                p=person(rid)
                                if w["kind"] in ("caught","caught and bowled"):p["catches"]+=1
                                elif w["kind"]=="stumped":p["stumpings"]+=1
                                elif w["kind"]=="run out":p["runouts"]+=1
                for rid in bat_seen:person(rid)["bat_innings"]+=1
                for rid in bowl_seen:person(rid)["bowl_innings"]+=1
            if groups:
                counts["context_matches"]+=1
                for (rid,skill,inn,phase),(n,s,ss) in groups.items():
                    rows.append((mid,day,year,league,rid,skill,inn,phase,n,s,ss))
    return rows,records,dict(counts)

def keys(row):
    _,_,year,league,_,skill,inn,phase,*_=row
    return ((league,skill,inn,phase,year//3),(league,skill,inn,phase),(league,skill,phase),(league,skill))

def reference(rows,cutoff):
    acc=collections.defaultdict(lambda:[0,0.0,0.0])
    for row in rows:
        if row[1]>cutoff:continue
        n,s,ss=row[-3:]
        for k in keys(row):
            a=acc[k];a[0]+=n;a[1]+=s;a[2]+=ss
    out={}
    for k,(n,s,ss) in acc.items():
        var=(ss-s*s/n)/(n-1) if n>1 else 0
        if n>=MIN_CELL and var>1e-9:out[k]=(s/n,math.sqrt(var))
    return out

def residuals(rows,ref):
    result=[];missing=0;fallback=0
    for row in rows:
        for i,k in enumerate(keys(row)):
            if k in ref:break
        else:
            missing+=row[-3];continue
        mean,sd=ref[k];n,s,_=row[-3:]
        fallback+=n*int(i>0)
        result.append((*row[:6],n,(s-n*mean)/sd))
    return result,{"missing_events":missing,"fallback_events":fallback}

def bridge(res,cutoff):
    # Shared player-year, one averaged vote per player and league pair.
    by=collections.defaultdict(lambda:collections.defaultdict(lambda:[0,0.0,set()]))
    for mid,day,year,league,rid,skill,n,z in res:
        if day>cutoff:continue
        a=by[(rid,year,skill)][league];a[0]+=n;a[1]+=z;a[2].add(mid)
    votes=collections.defaultdict(lambda:collections.defaultdict(list))
    for (rid,year,skill),ls in by.items():
        a=sorted((l,x[1]/x[0]) for l,x in ls.items() if x[0]>=60 and len(x[2])>=3)
        for i,(l,x) in enumerate(a):
            for r,y in a[i+1:]:votes[(skill,l,r)][rid].append(x-y)
    offsets={};edges=[];anchor="Indian Premier League"
    for (skill,l,r),v in sorted(votes.items()):
        if len(v)>=5:edges.append((skill,l,r,float(np.mean([np.mean(a) for a in v.values()])),len(v)))
    for skill in (0,1):
        conn={anchor}
        while True:
            old=len(conn)
            for sk,l,r,z,n in edges:
                if sk==skill and (l in conn or r in conn):conn.update((l,r))
            if len(conn)==old:break
        others=sorted(conn-{anchor});idx={l:i for i,l in enumerate(others)}
        X=[];Y=[]
        for sk,l,r,z,n in edges:
            if sk!=skill or l not in conn or r not in conn:continue
            a=np.zeros(len(others))
            if l!=anchor:a[idx[l]]=math.sqrt(n)
            if r!=anchor:a[idx[r]]=-math.sqrt(n)
            X.append(a);Y.append(z*math.sqrt(n))
        vals=np.linalg.lstsq(np.asarray(X),Y,rcond=None)[0] if others else []
        offsets[(skill,anchor)]=0.0
        offsets.update({(skill,l):float(vals[i]) for l,i in idx.items()})
    return offsets,edges

def matches(res,offsets):
    out=collections.defaultdict(lambda:[0,0.0])
    disconnected=0
    for mid,day,year,league,rid,skill,n,z in res:
        if (skill,league) not in offsets:
            disconnected+=n;continue
        a=out[(rid,skill,mid,day)];a[0]+=n;a[1]+=z-n*offsets[(skill,league)]
    groups=collections.defaultdict(list)
    for (rid,skill,mid,day),(n,z) in out.items():
        groups[(rid,skill)].append((day,n,float(np.clip(z/math.sqrt(n),-5,5))))
    for g in groups.values():g.sort()
    return groups,disconnected

def summary(g,as_of,half_life=None,start=None,end=None):
    import datetime
    a=datetime.date.fromisoformat(as_of).toordinal()
    w=n=s=0.0;count=0
    for day,events,value in g:
        if day>as_of or (start and day<start) or (end and day>end):continue
        age=a-datetime.date.fromisoformat(day).toordinal()
        weight=1.0 if half_life is None else 2**(-age/half_life)
        w+=weight;n+=weight*events;s+=weight*value;count+=1
    return (s/w,w,n,count) if w>0 else None

def fit_scale(groups,cutoff):
    scale={}
    for sk in (0,1):
        vals=[x[0] for (rid,skill),g in groups.items() if skill==sk and (x:=summary(g,cutoff)) and x[1]>=10]
        if len(vals)<20:raise ValueError("Insufficient reference players")
        center=float(np.median(vals));temperature=float(max(.05,np.std(vals)))
        scale[sk]=(center,temperature,len(vals))
    return scale

def evaluate(groups,scale,train,val_end,eval_end):
    # Fixed training reference. Tune prior and recency on 2024; evaluate later once.
    results={}
    for sk in (0,1):
        center=scale[sk][0]
        def pairs(end,start):
            out=[]
            for (rid,skill),g in groups.items():
                if skill!=sk:continue
                future=summary(g,end,start=start)
                hist=summary(g,train)
                if hist and hist[3]>=3 and future and future[3]>=3:out.append((g,hist,future[0]))
            return out
        import datetime
        nxt=lambda x:(datetime.date.fromisoformat(x)+datetime.timedelta(days=1)).isoformat()
        val=pairs(val_end,nxt(train));test=pairs(eval_end,nxt(val_end))
        if not val or not test:raise ValueError("Insufficient validation players")
        def prediction(g,k,h):
            mu,w,_,_=summary(g,train,h)
            return center+(mu-center)*w/(w+k)
        def loss(p,k,h):return float(np.mean([(prediction(g,k,h)-y)**2 for g,_,y in p]))
        choices=[(loss(val,k,h),k,h) for k in (3,10,20,40,80) for h in (None,365,730,1460)]
        best=min(choices,key=lambda x:x[0]);_,k,h=best
        pred=[prediction(g,k,h) for g,_,y in test];actual=[y for _,_,y in test]
        results[sk]={"validation_players":len(val),"evaluation_players":len(test),"prior_matches":k,"half_life_days":h,
                     "validation_mse":best[0],"historical_mse":loss(test,k,h),
                     "constant_mse":float(np.mean([(center-y)**2 for y in actual])),
                     "unshrunk_mse":float(np.mean([(hist[0]-y)**2 for _,hist,y in test])),
                     "spearman":float(spearmanr(pred,actual).statistic)}
    return results

def rating(g,sk,scale,params,as_of,mode):
    center,temp,_=scale[sk];k=params[sk]["prior_matches"]
    if mode=="prime":
        opts=[]
        for year in range(2008,int(as_of[:4])+1):
            q=summary(g,as_of,start=f"{year}-01-01",end=f"{year+2}-12-31")
            if q and q[3]>=20:
                mu,w,n,c=q;conf=w/(w+k);adj=0.5+conf*(float(expit((mu-center)/temp))-.5)
                opts.append((adj,year,q))
        if not opts:return None
        _,year,q=max(opts,key=lambda x:(x[0],-x[1]))
        window=f"{year}–{year+2}"
    else:
        half=(params[sk]["half_life_days"] or 730) if mode=="current" else None
        q=summary(g,as_of,half);window=None
        if not q:return None
    mu,w,n,count=q;raw=float(expit((mu-center)/temp));conf=w/(w+k)
    return {"raw_score":100*raw,"confidence":conf,"adjusted_score":100*(.5+conf*(raw-.5)),
            "matches":count,"effective_matches":w,"weighted_events":n,"mean_context_impact":mu,"prime_window":window}

def generate(archive,current_path,people_path,as_of):
    source=sha(archive);rows,raw,inventory=load(archive,as_of)
    train="2023-12-31";val="2024-12-31"
    train_ref=reference(rows,train);validation_ref_count=len(train_ref);r,diag=residuals(rows,train_ref);off,edges=bridge(r,train);g,dis=matches(r,off)
    scale=fit_scale(g,train);validation=evaluate(g,scale,train,val,as_of)
    del r,g,train_ref
    full_ref=reference(rows,as_of);r,diagfull=residuals(rows,full_ref);offfull,edgesfull=bridge(r,as_of);g,disfull=matches(r,offfull)
    full_scale=fit_scale(g,as_of)
    import csv
    register={x["identifier"]:x["name"] for x in csv.DictReader(open(people_path,encoding="utf-8"))}
    current=json.load(open(current_path,encoding="utf-8"))["players"]
    def skill(rid,sk):
        return {mode:rating(g.get((rid,sk),[]),sk,full_scale,validation,as_of,mode) for mode in ("current","career","prime")}
    rec={}
    for rid,p in raw.items():
        if not p["matches"]:continue
        name=register.get(rid) or (min(p["names"],key=lambda x:(-p["names"][x],x)) if p["names"] else rid)
        rec[rid]={"registry_id":rid,"name":name,"raw":{k:v for k,v in p.items() if k not in ("names","teams")},
                  "batting":skill(rid,0),"bowling":skill(rid,1)}
    ipl=[v for v in rec.values() if v["raw"]["ipl_matches"]>0]
    def best(v):
        return max((s["adjusted_score"] for k in ("batting","bowling") if (s:=v[k]["career"]) and s["matches"]>=30),default=-1)
    other=sorted((v for v in rec.values() if not v["raw"]["ipl_matches"] and best(v)>=0),key=lambda v:(-best(v),v["registry_id"]))
    master=sorted(ipl,key=lambda v:v["registry_id"])+other[:max(0,1000-len(ipl))]
    for v in master:v["candidate_status"]="registry_observed_role_review_required";v["selection"]="ipl_roster" if v["raw"]["ipl_matches"] else "non_ipl_contextual_research_shortlist"
    cur=[]
    for p in current:
        rid=p.get("registry_id");v=rec.get(rid);eligible=p["internal_provisional_eligible"] and v is not None
        row={"player_id":p["player_id"],"name":p["player_name"],"registry_id":rid,"role":p["role_catalogue"],
             "identity_status":p["registry_match_status"],"provisional_eligible":eligible,"public_release_approved":False,
             "raw":p["t20"],"batting":v["batting"] if eligible else None,"bowling":v["bowling"] if eligible else None}
        row["overall"]={}
        for mode in ("current","career","prime"):
            bat=v["batting"][mode] if eligible else None;bowl=v["bowling"][mode] if eligible else None
            role=p["role_catalogue"];selected=[bat,bowl] if role=="ar" else [bowl] if role=="bowl" else [bat]
            row["overall"][mode]=None if any(x is None for x in selected) else float(np.mean([x["adjusted_score"] for x in selected]))
        cur.append(row)
    if source!=sha(archive):raise ValueError("Archive changed")
    return {"version":VERSION,"status":"research_only_not_for_production","source_sha256":source,"current_input_sha256":sha(current_path),
            "register_sha256":sha(people_path),"source_url":"https://cricsheet.org/downloads/","license":"ODC-By 1.0",
            "as_of":as_of,"inventory":inventory,"model":{"wicket_run_value":WICKET_VALUE,"min_cell_events":MIN_CELL,"aliases":ALIASES,
            "validation_reference_cells":validation_ref_count,"full_reference_cells":len(full_ref),"validation_bridge_edges":len(edges),
            "full_bridge_edges":len(edgesfull),"validation_scale":scale,"descriptive_scale":full_scale,
            "validation_disconnected_events":dis,"descriptive_disconnected_events":disfull,
            "validation_residual_diagnostics":diag,"descriptive_residual_diagnostics":diagfull},
            "validation":validation,"current_players":cur,"master_candidates":master,
            "limitations":["Research proxy, not complete causal WPA; wicket value and clipping experimental",
                           "Descriptive full-history scores use same-period reference, not predictive certification",
                           "Prime window selected retrospectively; selection bias not independently calibrated",
                           "Role of historical candidates not approved; keeper/fielding opportunities missing",
                           "Current mode fallback 730-day half-life if career model won historical validation",
                           "Historical evaluation period previously inspected; independent promotion holdout absent",
                           "Identity/licence/public release gates remain blocked"]}

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archive",required=True);p.add_argument("--current",required=True);p.add_argument("--people",required=True)
    p.add_argument("--as-of",default="2026-12-11");p.add_argument("--out",required=True)
    a=p.parse_args();result=generate(a.archive,a.current,a.people,a.as_of)
    with open(a.out,"x",encoding="utf-8") as f:json.dump(result,f,allow_nan=False,sort_keys=True,separators=(",",":"))
    print(json.dumps({k:v for k,v in result.items() if k not in ("current_players","master_candidates")},indent=2))

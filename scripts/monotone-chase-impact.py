#!/usr/bin/env python3
"""Offline monotone chase research and associated impact ledger. Never live ratings."""
import argparse
from collections import Counter, defaultdict
import hashlib
import importlib.util
import json
from pathlib import Path
import zipfile
import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier
from threadpoolctl import threadpool_limits

spec = importlib.util.spec_from_file_location("chase_audit", Path(__file__).with_name("chase-probability-audit.py"))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
VERSION = "monotone-chase-research-v2"
PARAMS = dict(max_iter=90, max_leaf_nodes=31, learning_rate=0.10,
              min_samples_leaf=80, l2_regularization=0.02,
              monotonic_cst=[1,-1,1,0], categorical_features=[False,False,False,True],
              early_stopping=False, random_state=42)

def matrix(rows, partition, codes):
    x, y, w = [], [], []
    for _, _, league, won, split, states in rows:
        if split != partition:
            continue
        unique = list(dict.fromkeys(states))
        x.extend((*state,codes.get(league,-1)) for state in unique)
        y.extend([won]*len(unique))
        w.extend([1/len(unique)]*len(unique))
    if not x:
        raise ValueError("Empty partition")
    return np.asarray(x,dtype=np.float32), np.asarray(y), np.asarray(w)

def fit(rows):
    codes = {name:i for i,name in enumerate(sorted({r[2] for r in rows if r[4]==0}))}
    x,y,w = matrix(rows,0,codes)
    model = HistGradientBoostingClassifier(**PARAMS).fit(x,y,sample_weight=w)
    return model,codes

def metrics(model, data):
    x,y,w = data
    q = np.clip(model.predict_proba(x)[:,1],1e-9,1-1e-9)
    ece=0.0
    for i in range(10):
        sel=(q>=i/10)&(q<(i+1)/10)
        if sel.any():
            ece+=abs(np.sum(w[sel]*(q[sel]-y[sel])))
    return dict(states=len(x),match_weight=float(w.sum()),
                brier=float(np.average((q-y)**2,weights=w)),
                log_loss=float(np.average(-y*np.log(q)-(1-y)*np.log1p(-q),weights=w)),
                ece=float(ece/w.sum()))

def grid_check(model,codes):
    b=sorted({1,120,*range(3,121,3)})
    r=sorted({1,350,*range(2,351,2)})
    B,R,W=np.meshgrid(b,r,range(1,11),indexing="ij")
    base=np.stack([B.ravel(),R.ravel(),W.ravel()],axis=1)
    comparisons=violations=0
    largest=0.0
    for c in [*codes.values(),-1]:
        g=np.column_stack([base,np.full(len(base),c)])
        q=model.predict_proba(g)[:,1].reshape(B.shape)
        for direction,axis in ((1,0),(-1,1),(1,2)):
            delta=direction*np.diff(q,axis=axis)
            comparisons+=delta.size
            violations+=int(np.sum(delta < -1e-12))
            largest=max(largest,float(max(0,-delta.min())))
    return dict(comparisons=comparisons,violations=violations,largest=largest,
                scope="sampled grid: balls 1,3..120 step 3; runs 1,2..350 step 2; all wickets and training leagues plus unseen")

def classify(delivery, registry):
    """Score-side associations, not causal attribution. Official bowler-credit
    wickets stay with the bowler; fielding involvement is a separate nonadditive
    view. Ambiguous extras and run-outs remain residual.
    """
    extras=delivery.get("extras",{})
    wickets=delivery.get("wickets",[])
    batter=registry.get(delivery.get("batter"))
    bowler=registry.get(delivery.get("bowler"))
    if len(wickets)>1:
        return None,None
    if any(extras.values()):
        if not wickets and not any(extras.get(k,0) for k in ("byes","legbyes","penalty")):
            if extras.get("wides",0) or extras.get("noballs",0):
                return None,bowler
        return None,None
    if wickets:
        w=wickets[0]
        if w.get("player_out")!=delivery.get("batter"):
            return None,None
        if w.get("kind") not in {"bowled","lbw","hit wicket","caught","caught and bowled","stumped"}:
            return None,None
    return batter,bowler


def impact_and_catalogue(archive,rows,model,codes,as_of):
    # Only evaluation-period chases, never score training deliveries as out of sample.
    by_id={r[0]:r for r in rows if r[4]!=0}
    players=defaultdict(lambda:{"names":Counter(),"teams":Counter(),"matches":0,
                                "ipl_matches":0,"first":None,"last":None})
    impacts=defaultdict(lambda:defaultdict(lambda:{"events":0,"delta":0.0,"match_ids":set()}))
    balances={"bat":{"assigned":0.0,"residual":0.0,"events":0,"residual_events":0},
              "bowl":{"assigned":0.0,"residual":0.0,"events":0,"residual_events":0}}
    fielding_involvement=defaultdict(lambda:{"events":0,"associated_delta":0.0})
    max_error=0.0
    total_chase_delta=0.0
    # Predict all eligible states in one batch, preserving canonical per-match sequence.
    seq=[r for r in rows if r[4]!=0]
    x=np.asarray([(*state,codes.get(r[2],-1)) for r in seq for state in r[5]],dtype=np.float32)
    probabilities=model.predict_proba(x)[:,1]
    cursor=0; per_match={}
    for r in seq:
        n=len(r[5])
        per_match[r[0]]=probabilities[cursor:cursor+n]
        cursor+=n
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            if not item.filename.endswith(".json"):
                continue
            match_id=int(item.filename[:-5])
            m=json.loads(z.read(item)); info=m["info"]
            if info.get("gender")!="male" or info.get("match_type")!="T20" or info.get("overs")!=20 or info.get("balls_per_over")!=6:
                continue
            day=audit.iso_day(info["dates"][0])
            if day>as_of:
                continue
            registry=info.get("registry",{}).get("people",{})
            league="T20I" if info.get("team_type")=="international" else info.get("event",{}).get("name")
            if not league:
                continue
            seen=set()
            for team,names in info.get("players",{}).items():
                for name in names:
                    rid=registry.get(name)
                    if not rid or rid in seen:
                        continue
                    seen.add(rid); rec=players[rid]
                    rec["names"][name]+=1; rec["teams"][team]+=1
                    rec["matches"]+=1; rec["ipl_matches"]+=int(league=="Indian Premier League")
                    rec["first"]=min(rec["first"] or day,day); rec["last"]=max(rec["last"] or day,day)
            if match_id not in by_id:
                continue
            row=by_id[match_id]
            ds=[d for o in [i for i in m["innings"] if not i.get("super_over")][1]["overs"] for d in o["deliveries"]]
            q=per_match[match_id]
            if len(q)!=len(ds):
                raise ValueError("Chase delivery count mismatch")
            deltas=np.diff(np.r_[q,float(row[3])])
            expected=float(row[3])-float(q[0]); total_chase_delta+=expected
            assigned={"bat":0.0,"bowl":0.0}; residual={"bat":0.0,"bowl":0.0}
            for delivery,delta in zip(ds,deltas):
                bat,bowl=classify(delivery,registry)
                for wicket in delivery.get("wickets",[]):
                    if wicket.get("kind") not in {"caught","caught and bowled","stumped","run out"}:
                        continue
                    fielders={registry.get(f.get("name")) for f in wicket.get("fielders",[])}
                    if wicket.get("kind")=="caught and bowled" and not fielders:
                        fielders={registry.get(delivery.get("bowler"))}
                    for rid in fielders-{None}:
                        f=fielding_involvement[rid];f["events"]+=1;f["associated_delta"]-=float(delta)
                for skill,rid,value in (("bat",bat,float(delta)),("bowl",bowl,-float(delta))):
                    b=balances[skill]; b["events"]+=1
                    if rid is None:
                        b["residual"]+=value; b["residual_events"]+=1; residual[skill]+=value
                    else:
                        b["assigned"]+=value; assigned[skill]+=value
                        stat=impacts[rid][skill]; stat["events"]+=1; stat["delta"]+=value; stat["match_ids"].add(match_id)
            max_error=max(max_error,abs(assigned["bat"]+residual["bat"]-expected),
                          abs(assigned["bowl"]+residual["bowl"]+expected))
    def best(c):
        return sorted(c,key=lambda k:(-c[k],k))[0] if c else None
    def stats(rid,skill):
        s=impacts.get(rid,{}).get(skill)
        if not s:
            return None
        return {"events":s["events"],"matches":len(s["match_ids"]),"net_delta":s["delta"],
                "delta_per_event":s["delta"]/s["events"]}
    catalogue=[]
    for rid,p in sorted(players.items()):
        if p["ipl_matches"]==0:
            continue
        catalogue.append(dict(registry_id=rid,observed_name=best(p["names"]),observed_aliases=sorted(p["names"]),
                              most_observed_team=best(p["teams"]),t20_roster_matches=p["matches"],
                              ipl_roster_matches=p["ipl_matches"],first_date=p["first"],last_date=p["last"],
                              identity_status="registry_observed_review_required",role=None,
                              batting_chase=stats(rid,"bat"),bowling_chase=stats(rid,"bowl")))
    impact_records={rid:{skill:stats(rid,skill) for skill in ("bat","bowl")} for rid in sorted(impacts)}
    for rid,stats in fielding_involvement.items():
        impact_records.setdefault(rid,{"bat":None,"bowl":None})["fielding_nonadditive"]=stats
    return catalogue,impact_records,dict(matches=len(seq),total_chase_delta=total_chase_delta,
        sides=balances,max_match_reconciliation_error=max_error,
        global_registry_ids=len(players),ipl_registry_ids=len(catalogue))

def sha(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archive",required=True,type=Path)
    p.add_argument("--out",required=True,type=Path)
    p.add_argument("--train-through",default="2023-12-31")
    p.add_argument("--validation-through",default="2024-12-31")
    p.add_argument("--as-of",default="2026-12-11")
    a=p.parse_args()
    if not audit.iso_day(a.train_through)<audit.iso_day(a.validation_through)<audit.iso_day(a.as_of):
        raise ValueError("Invalid chronological cutoffs")
    source=sha(a.archive)
    rows,inventory=audit.read_archive(a.archive,a.train_through,a.validation_through,a.as_of)
    with threadpool_limits(limits=4):
        model,codes=fit(rows)
        report={"version":VERSION,"status":"research_only_not_for_production","sklearn":sklearn.__version__,
                "source_sha256":source,"source_url":"https://cricsheet.org/downloads/","license":"ODC-By 1.0",
                "license_url":"https://cricsheet.org/licensing/","parameters":PARAMS,
                "split":{"train":a.train_through,"validation":a.validation_through,"as_of":a.as_of},
                "inventory":inventory,"validation":metrics(model,matrix(rows,1,codes)),
                "historical_evaluation":metrics(model,matrix(rows,2,codes)),"monotonicity":grid_check(model,codes)}
        candidates,impact_records,ledger=impact_and_catalogue(a.archive,rows,model,codes,a.as_of)
    if report["monotonicity"]["violations"] or ledger["max_match_reconciliation_error"]>1e-9:
        raise ValueError("Failed monotonicity or ledger reconciliation")
    if source!=sha(a.archive):
        raise ValueError("Source changed")
    report.update(ledger=ledger,ipl_candidate_catalogue=candidates,impact_by_registry=impact_records,
                  limitations=["Previously inspected historical holdout, not untouched final evaluation",
                  "Conditional decisive standard chase only; no first innings, altered targets, ties or super overs",
                  "Bowler-credit wickets are associated with the bowler; fielding involvement is nonadditive; ambiguous extras and run-outs remain residual",
                  "No role approval, career/prime ratings, or production eligibility inferred"])
    with a.out.open("x",encoding="utf8") as f:
        json.dump(report,f,allow_nan=False,sort_keys=True,separators=(",",":"))
    print(json.dumps({k:v for k,v in report.items() if k not in ("ipl_candidate_catalogue","impact_by_registry")},indent=2))

if __name__=="__main__":
    main()

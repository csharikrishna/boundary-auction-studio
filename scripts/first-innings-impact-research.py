#!/usr/bin/env python3
"""First-innings probability research with a conserved, noncausal match ledger."""
import argparse, collections, importlib.util, json, zipfile
from pathlib import Path
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from threadpoolctl import threadpool_limits

def import_file(name,filename):
    s=importlib.util.spec_from_file_location(name,Path(__file__).with_name(filename))
    m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m

mon=import_file("monotone","monotone-chase-impact.py")
VERSION="first-innings-research-v1"

def first_states(archive,rows):
    eligible={r[0]:r for r in rows};out=[]
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            if not item.filename.endswith(".json"):continue
            mid=int(item.filename[:-5])
            if mid not in eligible:continue
            m=json.loads(z.read(item));r=eligible[mid]
            inning=[i for i in m["innings"] if not i.get("super_over")][0]
            balls=score=wickets=0;states=[]
            for over in inning["overs"]:
                for dv in over["deliveries"]:
                    states.append((120-balls,score,10-wickets))
                    score+=dv["runs"]["total"]
                    wickets+=sum(w["kind"] not in ("retired hurt","retired not out") for w in dv.get("wickets",[]))
                    e=dv.get("extras",{});balls+=int(not e.get("wides") and not e.get("noballs"))
            if not states:raise ValueError("Empty eligible first innings")
            out.append((mid,r[1],r[2],1-r[3],r[4],states))
    if len(out)!=len(rows):raise ValueError("First innings coverage mismatch")
    return out

def fit_first(rows,codes):
    x,y,w=mon.matrix(rows,0,codes)
    p=dict(mon.PARAMS);p["monotonic_cst"]=[1,1,1,0]
    return HistGradientBoostingClassifier(**p).fit(x,y,sample_weight=w)

def grid_first(model,codes):
    b=sorted({1,120,*range(3,121,3)});r=list(range(0,351,2))
    B,R,W=np.meshgrid(b,r,range(1,11),indexing="ij")
    base=np.stack([B.ravel(),R.ravel(),W.ravel()],axis=1)
    count=viol=0
    for c in [*codes.values(),-1]:
        q=model.predict_proba(np.column_stack([base,np.full(len(base),c)]))[:,1].reshape(B.shape)
        for ax in (0,1,2):
            delta=np.diff(q,axis=ax);count+=delta.size;viol+=int(np.sum(delta < -1e-12))
    return {"comparisons":count,"violations":viol,"scope":"sampled score/resources grid across observed leagues and missing league"}

def ledger(archive,first,chase,first_model,chase_model,codes):
    a=[r for r in first if r[4]!=0];b={r[0]:r for r in chase if r[4]!=0}
    x=np.asarray([(*state,codes.get(r[2],-1)) for r in a for state in r[5]],dtype=np.float32)
    prob=first_model.predict_proba(x)[:,1]
    initial_chase=chase_model.predict_proba(np.asarray([(*b[r[0]][5][0],codes.get(r[2],-1)) for r in a],dtype=np.float32))[:,1]
    per={};i=0
    for r,qc in zip(a,initial_chase):
        n=len(r[5]);per[r[0]]=(prob[i:i+n],float(qc));i+=n
    impact=collections.defaultdict(lambda:collections.defaultdict(lambda:[0,0.0,set()]))
    stats={"bat":{"assigned":0.0,"residual":0.0,"events":0,"residual_events":0},
           "bowl":{"assigned":0.0,"residual":0.0,"events":0,"residual_events":0}}
    maxerr=0.;bridge_delta=0.;total=0.;full_total=0.;full_error=0.
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            if not item.filename.endswith(".json"):continue
            mid=int(item.filename[:-5])
            if mid not in per:continue
            m=json.loads(z.read(item));reg=m["info"].get("registry",{}).get("people",{})
            first_inn=[i for i in m["innings"] if not i.get("super_over")][0]
            ds=[d for o in first_inn["overs"] for d in o["deliveries"]]
            q,qc=per[mid]
            if len(q)!=len(ds):raise ValueError("First innings transition mismatch")
            # The final delivery also spans a model change. Keep that entire
            # transition in the residual instead of claiming individual credit.
            delta=np.diff(np.r_[q,1-qc]);expected=1-qc-float(q[0])
            total+=expected;bridge_delta+=float(delta[-1])
            subtotal={"bat":0.0,"bowl":0.0}
            for j,(dv,dd) in enumerate(zip(ds,delta)):
                bat,bowl=(None,None) if j==len(ds)-1 else mon.classify(dv,reg)
                for skill,rid,v in (("bat",bat,float(dd)),("bowl",bowl,-float(dd))):
                    s=stats[skill];s["events"]+=1;subtotal[skill]+=v
                    if rid is None:s["residual"]+=v;s["residual_events"]+=1
                    else:
                        s["assigned"]+=v;g=impact[rid][skill];g[0]+=1;g[1]+=v;g[2].add(mid)
            maxerr=max(maxerr,abs(subtotal["bat"]-expected),abs(subtotal["bowl"]+expected))
            chase_delta=float(b[mid][3])-qc
            outcome_delta=1-float(b[mid][3])-float(q[0])
            full_total+=outcome_delta
            full_error=max(full_error,abs(expected-chase_delta-outcome_delta))
    out={rid:{sk:{"events":g[0],"net_delta":g[1],"matches":len(g[2]),"delta_per_event":g[1]/g[0]} for sk,g in values.items()} for rid,values in impact.items()}
    return out,{"matches":len(a),"sides":stats,"first_innings_total_delta":total,"innings_boundary_unassigned_delta":bridge_delta,
                "maximum_reconciliation_error":maxerr,"full_match_delta":full_total,"maximum_full_match_reconciliation_error":full_error,
                "note":"First-batting-team probability uses negative chase-team delta after the innings transition; no double-counted winner bonus."}

def run(archive,rows,chase_model,codes):
    first=first_states(archive,rows)
    with threadpool_limits(limits=4):
        model=fit_first(first,codes)
        validation=mon.metrics(model,mon.matrix(first,1,codes));historical=mon.metrics(model,mon.matrix(first,2,codes))
        check=grid_first(model,codes);records,accounting=ledger(archive,first,rows,model,chase_model,codes)
    if check["violations"] or accounting["maximum_reconciliation_error"]>1e-9 or accounting["maximum_full_match_reconciliation_error"]>1e-9:
        raise ValueError("First innings release research check failed")
    return {"version":VERSION,"status":"research_only_not_for_production","source_sha256":mon.sha(archive),
            "validation":validation,"historical_evaluation":historical,"monotonicity":check,"ledger":accounting,
            "impact_by_registry":records,"limitations":["First innings probability is observational, not causal.",
            "Final first innings delivery/model boundary remains unassigned.",
            "Only ordinary decisive matches from existing audit; previous evaluation is not untouched.",
            "No player rating promotion. Fielding and keeping opportunity model remains unvalidated."]}

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--archive",required=True);p.add_argument("--out",required=True)
    a=p.parse_args();digest=mon.sha(a.archive)
    rows,_=mon.audit.read_archive(a.archive,"2023-12-31","2024-12-31","2026-12-11")
    with threadpool_limits(limits=4):chase,codes=mon.fit(rows)
    report=run(a.archive,rows,chase,codes)
    if digest!=mon.sha(a.archive):raise ValueError("Archive changed")
    with open(a.out,"x",encoding="utf-8") as f:json.dump(report,f,allow_nan=False,sort_keys=True,separators=(",",":"))
    print(json.dumps({k:v for k,v in report.items() if k!="impact_by_registry"},indent=2))

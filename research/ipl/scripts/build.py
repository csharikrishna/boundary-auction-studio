"""Offline IPL historical rating + future impact benchmark. No runtime ML dependency."""
import argparse, json, re, subprocess
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, ndcg_score
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline
import joblib

SOURCES = {
    "history": ("aadi-jn/indian-premier-league", "2210d56413c742e858ec746f3f54945b9d823429"),
    "career": ("yashaskshetty/cricket-analytics", "0b3e26870ae4b8701151b794250e1c5486489c33"),
    "recent": ("sachin-dul/openIPL", "a39ba0ae2759fc9e3002f67a6fdd79cc94d85e66"),
}
KEY = ["player_id", "year"]
TOTALS = ["matches","runs","balls_faced","outs","fours","sixes","wickets","balls_bowled","runs_conceded","catches","run_outs","stumpings","bat_impact","bowl_impact","field_impact"]
def download(root):
    root.mkdir(parents=True, exist_ok=True)
    for key, (repo, sha) in SOURCES.items():
        p = root / key
        if not p.exists():
            p.mkdir()
            subprocess.run(["git","init","-q",str(p)],check=True)
            subprocess.run(["git","-C",str(p),"fetch","--depth=1",f"https://github.com/{repo}.git",sha],check=True)
            subprocess.run(["git","-C",str(p),"checkout","--detach","FETCH_HEAD"],check=True)
        actual = subprocess.check_output(["git","-C",str(p),"rev-parse","HEAD"],text=True).strip()
        if actual != sha: raise ValueError(f"Unexpected revision for {key}: {actual}")

def read_data(root):
    b = root/"history/data/base"
    match = pd.read_parquet(b/"matches.parquet")
    match["match_id"] = match.filename.str.extract(r"(\d+)")[0].astype(int)
    match["year"] = pd.to_datetime(match.date).dt.year
    # The 2025 abandoned/rescheduled game still represents real deliveries;
    # keep its actual played balls and report any source coverage differences.
    assert not match.match_id.duplicated().any()
    assert set(match.year)==set(range(2008,2027))
    roster = pd.read_parquet(b/"match_players.parquet")
    roster["match_id"] = roster.filename.str.extract(r"(\d+)")[0].astype(int)
    roster = roster.merge(match[["match_id","year"]],on="match_id",validate="many_to_one")
    roster = roster.drop_duplicates(["match_id","player_id"])
    assert roster.player_id.notna().all()
    people = pd.read_parquet(b/"people.parquet")[["identifier","name"]].drop_duplicates("identifier")
    lookup = roster[["match_id","player_name","player_id","year"]].drop_duplicates()
    if lookup.duplicated(["match_id","player_name"]).any(): raise ValueError("Ambiguous match player identity")
    global_names = roster[["player_name","player_id"]].drop_duplicates()
    unique_names = global_names[~global_names.duplicated("player_name",keep=False)].set_index("player_name").player_id
    def attach(df, col):
        df = df.merge(lookup,left_on=["match_id",col],right_on=["match_id","player_name"],how="left",validate="many_to_one")
        df["player_id"] = df.player_id.fillna(df[col].map(unique_names))
        df["year"] = df.year.fillna(df.match_id.map(match.set_index("match_id").year)).astype(int)
        if df.player_id.isna().any(): raise ValueError("Unresolved player identity: "+str(df.loc[df.player_id.isna(),col].unique()[:15]))
        return df
    bat = pd.read_parquet(b/"batter_scorecard.parquet")
    bowl = pd.read_parquet(b/"bowler_scorecard.parquet")
    deliveries = pd.read_parquet(b/"deliveries.parquet")
    counts = {"matches":len(match),"raw_deliveries":len(deliveries),"duplicate_roster_rows_removed":int(pd.read_parquet(b/"match_players.parquet").shape[0]-len(roster))}
    bat = attach(bat[bat.innings.le(2)].drop_duplicates(["match_id","innings","batter"]),"batter")
    bowl = attach(bowl[bowl.innings.le(2)].drop_duplicates(["match_id","innings","bowler"]),"bowler")
    d = deliveries[deliveries.innings.le(2)].copy()
    bat["outs"] = bat["out"].astype(int)
    bat["bat_impact"] = 0.0
    bowl["bowl_impact"] = 0.0
    # Run-equivalent impact: scoring above league rate, plus a share of runs
    # and wicket value. Explicit design choices, not official IPL ratings.
    for year,g in bat.groupby("year"):
        r = g.total_runs.sum()/max(1,g.total_balls_faced.sum())
        bat.loc[g.index,"bat_impact"] = .35*g.total_runs + (g.total_runs-r*g.total_balls_faced) - 5*g.outs
    for year,g in bowl.groupby("year"):
        r = g.runs.sum()/max(1,g.balls.sum())
        bowl.loc[g.index,"bowl_impact"] = 20*g.wickets + r*g.balls-g.runs
    field = d[d.fielder.notna() & d.fielder.ne("")].copy()
    field["dismissal_kind"] = field.dismissal_kind.fillna("").str.lower().str.replace("_"," ")
    field = field[field.dismissal_kind.isin(["caught","caught and bowled","run out","stumped"])]
    # Multi-fielder strings cannot be safely split without a registry match.
    field = field.merge(lookup,left_on=["match_id","fielder"],right_on=["match_id","player_name"],how="left",validate="many_to_one")
    field["player_id"] = field.player_id.fillna(field.fielder.map(unique_names))
    counts["unresolved_fielding_events"] = int(field.player_id.isna().sum())
    field = field.dropna(subset=["player_id"]).copy()
    field["year"] = field.match_id.map(match.set_index("match_id").year)
    field["catches"] = field.dismissal_kind.isin(["caught","caught and bowled"]).astype(int)
    field["run_outs"] = field.dismissal_kind.eq("run out").astype(int)
    field["stumpings"] = field.dismissal_kind.eq("stumped").astype(int)
    field["field_impact"] = 6*field.catches+8*field.run_outs+8*field.stumpings
    # Some historical substitute fielders and recorded performers are absent
    # from the published XI. Union observed participation, never invent games.
    appearance_key = ["player_id","year","match_id"]
    original = roster[appearance_key].drop_duplicates()
    observed = pd.concat([original,bat[appearance_key],bowl[appearance_key],field[appearance_key]],ignore_index=True).drop_duplicates()
    counts["additional_observed_appearances"] = len(observed)-len(original)
    stats = observed.groupby(KEY).match_id.nunique().rename("matches").to_frame()
    ba = bat.groupby(KEY).agg(runs=("total_runs","sum"),balls_faced=("total_balls_faced","sum"),outs=("outs","sum"),fours=("fours","sum"),sixes=("sixes","sum"),bat_impact=("bat_impact","sum"))
    bo = bowl.groupby(KEY).agg(wickets=("wickets","sum"),balls_bowled=("balls","sum"),runs_conceded=("runs","sum"),bowl_impact=("bowl_impact","sum"))
    fi = field.groupby(KEY)[["catches","run_outs","stumpings","field_impact"]].sum()
    s = stats.join(ba,how="outer").join(bo,how="outer").join(fi,how="outer").fillna(0).reset_index()
    if s.matches.eq(0).any(): raise ValueError("Performance without roster appearance")
    assert not s.duplicated(KEY).any()
    s["impact"] = s.bat_impact+s.bowl_impact+s.field_impact
    s["impact_per_match"] = s.impact/s.matches
    s["season_rating"] = s.groupby("year").impact_per_match.transform(lambda v: v.rank(pct=True)*100)
    s["source"] = "https://github.com/"+SOURCES["history"][0]
    names = people.set_index("identifier").name
    fallback = roster.drop_duplicates("player_id").set_index("player_id").player_name
    s["name"] = s.player_id.map(names).fillna(s.player_id.map(fallback))
    # Source 2: merge by unambiguous name -> ID, never add overlapping totals.
    ref = pd.read_csv(root/"career/data/processed/player_stats.csv")
    ref["player_id"] = ref.player.map(unique_names)
    counts["career_source_rows"] = len(ref)
    counts["career_unmatched_rows"] = int(ref.player_id.isna().sum())
    ref = ref.dropna(subset=["player_id"])
    ambiguous = ref.player_id.duplicated(keep=False)
    counts["career_ambiguous_rows"] = int(ambiguous.sum())
    ref = ref[~ambiguous][["player_id","runs","wickets","balls","balls_bowled","runs_conceded"]].rename(columns=lambda c: c if c=="player_id" else "reference_"+c)
    # Source 3: stable identity registry, team/role & 2026 match counts.
    recent = pd.read_csv(root/"recent/data/2026/players.csv")
    registry = pd.read_csv(root/"recent/data/2026/player_registry.csv")
    recent = recent.merge(registry,on="player",how="left",validate="many_to_one").rename(columns={"cricsheet_id":"player_id","matches":"recent_source_matches","team":"team_2026","role":"role_2026"})
    recent["player_id"] = recent.player_id.fillna(recent.player.map(unique_names))
    counts["recent_source_rows"] = len(recent)
    counts["recent_unmatched_rows"] = int(recent.player_id.isna().sum())
    recent = recent.dropna(subset=["player_id"])
    ambiguous = recent.player_id.duplicated(keep=False)
    counts["recent_ambiguous_rows"] = int(ambiguous.sum())
    recent = recent[~ambiguous][["player_id","recent_source_matches","team_2026","role_2026"]]
    career = s.groupby("player_id")[TOTALS].sum()
    career["seasons"] = s.groupby("player_id").year.nunique()
    career["first_year"] = s.groupby("player_id").year.min()
    career["last_year"] = s.groupby("player_id").year.max()
    career["name"] = s.groupby("player_id").name.first()
    career["historical_impact_per_match"] = (career.bat_impact+career.bowl_impact+career.field_impact)/career.matches
    # Shrink small samples toward league mean, weight sustained performance.
    league = s.impact.sum()/s.matches.sum()
    career["historical_score_raw"] = ((career.historical_impact_per_match*career.matches+league*12)/(career.matches+12)) + 2*np.log1p(career.matches)
    career["career_rating"] = career.historical_score_raw.rank(pct=True)*100
    career["career_rank"] = career.historical_score_raw.rank(method="min",ascending=False).astype(int)
    career["batting_average"] = career.runs/career.outs.replace(0,np.nan)
    career["batting_strike_rate"] = 100*career.runs/career.balls_faced.replace(0,np.nan)
    career["bowling_economy"] = 6*career.runs_conceded/career.balls_bowled.replace(0,np.nan)
    career["bowling_average"] = career.runs_conceded/career.wickets.replace(0,np.nan)
    career = career.reset_index().merge(ref,on="player_id",how="left",validate="one_to_one").merge(recent,on="player_id",how="left",validate="one_to_one")
    for col in ["runs","wickets","balls_bowled","runs_conceded"]:
        career["delta_"+col] = career[col]-career["reference_"+col]
    current = s[s.year.eq(2026)].set_index("player_id").matches
    career["canonical_2026_matches"] = career.player_id.map(current)
    career["delta_2026_matches"] = career.canonical_2026_matches-career.recent_source_matches
    counts.update({"players":len(career),"player_seasons":len(s),"career_matched_players":int(career.reference_runs.notna().sum()),"recent_matched_players":int(career.recent_source_matches.notna().sum()),"season_match_counts":{str(k):int(v) for k,v in match.groupby("year").size().items()},"career_run_mismatches":int(career.delta_runs.dropna().ne(0).sum()),"career_wicket_mismatches":int(career.delta_wickets.dropna().ne(0).sum())})
    return s, career, counts

FEATURES=["career_matches","career_seasons","career_rate","recent_rate","last_rate","recent_runs","recent_wickets","recent_balls_faced","recent_balls_bowled","recent_field","gap","recent_matches"]
def features(s, year):
    h=s[s.year.lt(year)].copy()
    if h.empty: return pd.DataFrame(columns=["player_id"]+FEATURES)
    h=h.sort_values("year")
    c=h.groupby("player_id").agg(career_matches=("matches","sum"),career_seasons=("year","nunique"),career_impact=("impact","sum"),last_year=("year","max"))
    c["career_rate"]=c.career_impact/c.career_matches
    c["gap"]=year-c.last_year
    last=h.groupby("player_id").tail(1).set_index("player_id")
    c["last_rate"]=last.impact_per_match
    recent=h[h.year.ge(year-3)].groupby("player_id")[["matches","impact","runs","wickets","balls_faced","balls_bowled","field_impact"]].sum().reindex(c.index).fillna(0)
    c["recent_rate"]=recent.impact/recent.matches.replace(0,np.nan)
    c["recent_rate"]=c.recent_rate.fillna(c.career_rate)
    for col in ["runs","wickets","balls_faced","balls_bowled","matches"]:
        c["recent_"+col]=recent[col]
    c["recent_field"]=recent.field_impact
    return c.reset_index()[["player_id"]+FEATURES]

def metrics(y,p):
    # NDCG needs nonnegative relevance; affine shift preserves ranking.
    relevance=y-y.min()
    return {"mae":float(mean_absolute_error(y,p)),"spearman":float(pd.Series(y).rank().corr(pd.Series(p).rank())),"ndcg_at_20":float(ndcg_score([relevance],[p],k=min(20,len(y))))}

def train(s, career, out):
    samples=[]
    for year in range(2009,2027):
        target=s[s.year.eq(year)&s.matches.ge(3)][["player_id","impact_per_match"]]
        z=features(s,year).merge(target,on="player_id",validate="one_to_one")
        z["target_year"]=year
        samples.append(z)
    dataset=pd.concat(samples,ignore_index=True)
    tr=dataset[dataset.target_year.le(2023)]
    validation=dataset[dataset.target_year.between(2024,2025)]
    test=dataset[dataset.target_year.eq(2026)]
    assert len(tr)>100 and len(validation)>30 and len(test)>30
    models={"ridge":make_pipeline(StandardScaler(),Ridge(alpha=10)),"hist_gradient_boosting":HistGradientBoostingRegressor(max_iter=180,max_leaf_nodes=15,l2_regularization=5,random_state=42)}
    report={"train_rows":len(tr),"validation_rows":len(validation),"test_rows":len(test),"train_years":"2009-2023","validation_years":"2024-2025","test_year":2026,"target":"observed next-season impact per appearance; >=3 appearances; returning players only","validation":{}}
    for name, model in models.items():
        model.fit(tr[FEATURES],tr.impact_per_match)
        report["validation"][name]=metrics(validation.impact_per_match.to_numpy(),model.predict(validation[FEATURES]))
    report["validation"]["recent_rate_baseline"]=metrics(validation.impact_per_match.to_numpy(),validation.recent_rate.to_numpy())
    best=min(models,key=lambda n:report["validation"][n]["mae"])
    model=models[best]
    dev=pd.concat([tr,validation])
    model.fit(dev[FEATURES],dev.impact_per_match)
    report["selected_model"]=best
    report["test_model"]=metrics(test.impact_per_match.to_numpy(),model.predict(test[FEATURES]))
    report["test_baseline"]=metrics(test.impact_per_match.to_numpy(),test.recent_rate.to_numpy())
    report["beats_baseline_mae"]=report["test_model"]["mae"] < report["test_baseline"]["mae"]
    # Refit only after the holdout evaluation; next-season forecast is
    # conditional on participation, not an availability/retirement forecast.
    model.fit(dataset[FEATURES],dataset.impact_per_match)
    joblib.dump({"model":model,"features":FEATURES,"report":report},out/"player_impact_model.joblib")
    x=features(s,2027)
    x["predicted_impact_2027"]=model.predict(x[FEATURES])
    x["prediction_eligible"]=x.gap.le(3)&x.career_matches.ge(3)
    x.loc[~x.prediction_eligible,"predicted_impact_2027"]=np.nan
    x["forecast_rating"]=x.predicted_impact_2027.rank(pct=True)*100
    career=career.merge(x[["player_id","predicted_impact_2027","forecast_rating","prediction_eligible"]],on="player_id",validate="one_to_one")
    # Historical ML ratings: strictly walk-forward predictions, weighted by
    # actual appearances. Players without sufficient prior observations
    # retain the observed career rating, with zero ML coverage.
    retrospective=[]
    for year in range(2012,2027):
        past=dataset[dataset.target_year.lt(year)]
        yr=dataset[dataset.target_year.eq(year)]
        if len(past)<100 or yr.empty: continue
        # Fixed ridge specification avoids tuning on future years.
        historical_model=make_pipeline(StandardScaler(),Ridge(alpha=10))
        historical_model.fit(past[FEATURES],past.impact_per_match)
        z=yr[["player_id","target_year"]].copy()
        z["prediction"]=historical_model.predict(yr[FEATURES])
        z=z.merge(s[["player_id","year","matches"]],left_on=["player_id","target_year"],right_on=["player_id","year"],validate="one_to_one")
        z["weighted"]=z.prediction*z.matches
        retrospective.append(z)
    if retrospective:
        h=pd.concat(retrospective).groupby("player_id").agg(ml_covered_matches=("matches","sum"),ml_weighted=("weighted","sum"))
        h["ml_historical_impact"]=h.ml_weighted/h.ml_covered_matches
        h["ml_historical_rating"]=h.ml_historical_impact.rank(pct=True)*100
        career=career.merge(h[["ml_covered_matches","ml_historical_impact","ml_historical_rating"]],on="player_id",how="left",validate="one_to_one")
    else:
        career["ml_covered_matches"]=0
        career["ml_historical_impact"]=np.nan
        career["ml_historical_rating"]=np.nan
    career["ml_covered_matches"]=career.ml_covered_matches.fillna(0).astype(int)
    career["ml_coverage"]=career.ml_covered_matches/career.matches
    weight=.25*career.ml_coverage.clip(0,1)
    # Overall historical ranking is a hybrid, not the future forecast.
    career["overall_rating"]=(1-weight)*career.career_rating+weight*career.ml_historical_rating.fillna(career.career_rating)
    career["overall_rank"]=career.overall_rating.rank(method="min",ascending=False).astype(int)
    report["historical_ml_covered_players"]=int(career.ml_covered_matches.gt(0).sum())
    report["historical_blend"]="observed career percentile + up to 25% walk-forward ML percentile, scaled by coverage; fixed design weight"
    return career.sort_values(["overall_rank","player_id"]), report

def export(s,c,counts,report,out):
    out.mkdir(parents=True,exist_ok=True)
    cols=["overall_rank","player_id","name","overall_rating","career_rank","career_rating","ml_historical_rating","ml_coverage","forecast_rating","predicted_impact_2027","prediction_eligible","matches","seasons","first_year","last_year","role_2026","team_2026"]
    c=c[cols+[x for x in c.columns if x not in cols]]
    c.to_csv(out/"player_master.csv",index=False)
    s.to_csv(out/"player_seasons.csv",index=False)
    (out/"quality.json").write_text(json.dumps(counts,indent=2))
    (out/"evaluation.json").write_text(json.dumps(report,indent=2))
    sources=pd.DataFrame([{"purpose":k,"repository":f"https://github.com/{r}","commit":sha,"notes":"Overlapping Cricsheet-derived records; never summed across repos"} for k,(r,sha) in SOURCES.items()])
    qa=pd.DataFrame([{"metric":k,"value":json.dumps(v) if isinstance(v,dict) else v} for k,v in counts.items()])
    evaluation=pd.DataFrame([{"metric":k,"value":json.dumps(v) if isinstance(v,dict) else v} for k,v in report.items()])
    recon=c[["player_id","name","runs","reference_runs","delta_runs","wickets","reference_wickets","delta_wickets","canonical_2026_matches","recent_source_matches","delta_2026_matches"]]
    with pd.ExcelWriter(out/"IPL_Player_Master_2008_2026.xlsx",engine="xlsxwriter",engine_kwargs={"options":{"strings_to_formulas":False,"strings_to_urls":False}}) as w:
        for name,df in [("Player Master",c),("Player Seasons",s),("Reconciliation",recon),("Coverage QA",qa),("Model Evaluation",evaluation),("Sources",sources)]:
            df.to_excel(w,sheet_name=name,index=False)
            sh=w.sheets[name]; sh.freeze_panes(1,2); sh.autofilter(0,0,len(df),len(df.columns)-1)
            fmt=w.book.add_format({"bold":True,"bg_color":"#17365D","font_color":"#FFFFFF","text_wrap":True,"valign":"vcenter"})
            sh.set_row(0,35)
            for i,col in enumerate(df.columns):
                sh.write(0,i,col,fmt)
                width=42 if col in ("repository","value","notes","source","commit") else 25 if col in ("name","team_2026","metric") else min(24,max(12,len(col)+2))
                sh.set_column(i,i,width)
    # Static data only, safe for Node runtime; missing forecasts remain null.
    payload=c[["player_id","name","overall_rank","overall_rating","career_rank","career_rating","forecast_rating","matches","last_year","role_2026"]].copy()
    payload.to_json(out/"player_ratings.json",orient="records",indent=2)
    print(json.dumps({"quality":counts,"evaluation":report,"top10":c[["name","overall_rank","overall_rating","career_rank","career_rating","matches"]].head(10).to_dict("records")},indent=2),flush=True)

def main():
    p=argparse.ArgumentParser(); p.add_argument("--sources",type=Path,default=Path("ipl-sources")); p.add_argument("--out",type=Path,default=Path("ipl-output")); p.add_argument("--no-download",action="store_true"); a=p.parse_args()
    if not a.no_download: download(a.sources)
    a.out.mkdir(parents=True,exist_ok=True)
    s,c,q=read_data(a.sources)
    c,r=train(s,c,a.out)
    export(s,c,q,r,a.out)
if __name__=="__main__": main()

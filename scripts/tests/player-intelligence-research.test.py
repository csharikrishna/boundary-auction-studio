"""Offline research regression checks. Run with the pinned research requirements."""
import importlib.util
from pathlib import Path
import unittest

def module(name,file):
    s=importlib.util.spec_from_file_location(name,Path(__file__).resolve().parents[1]/file)
    m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m

chase=module("chase","monotone-chase-impact.py")
career=module("career","contextual-career-research.py")

class ResearchTests(unittest.TestCase):
    def test_credited_wicket_and_ambiguous_events(self):
        reg={"A":"a","B":"b","C":"c","F":"f"}
        d={"batter":"A","bowler":"B","extras":{}}
        self.assertEqual(chase.classify(d,reg),("a","b"))
        self.assertEqual(chase.classify({**d,"wickets":[{"player_out":"A","kind":"caught","fielders":[{"name":"F"}]}]},reg),("a","b"))
        self.assertEqual(chase.classify({**d,"extras":{"wides":1}},reg),(None,"b"))
        self.assertEqual(chase.classify({**d,"extras":{"byes":1}},reg),(None,None))
        self.assertEqual(chase.classify({**d,"wickets":[{"player_out":"C","kind":"run out"}]},reg),(None,None))

    def test_training_partition_and_match_balance(self):
        rows=[(1,"2023-01-01","IPL",1,0,[(120,120,10),(120,120,10),(119,119,10)]),
              (2,"2023-01-02","IPL",0,0,[(120,140,10)]),
              (3,"2025-01-01","IPL",1,2,[(120,180,10)])]
        x,y,w=chase.matrix(rows,0,{"IPL":0})
        self.assertEqual(len(x),3)
        self.assertEqual(list(y),[1,1,0])
        self.assertEqual(list(w),[.5,.5,1.])

    def test_context_reference_cutoff(self):
        rows=[(1,"2023-01-01",2023,"IPL","p",0,0,0,300,300.,600.),
              (2,"2025-01-01",2025,"IPL","q",0,0,0,300,900.,3000.)]
        ref=career.reference(rows,"2023-12-31")
        self.assertAlmostEqual(ref[("IPL",0,0,0)][0],1.0)
        self.assertNotIn(("IPL",0,0,0,2025//3),ref)

    def test_ratings_ignore_catalogue_and_shrink_once(self):
        scale={0:(0.,1.,100)}
        params={0:{"prior_matches":20,"half_life_days":730}}
        g=[("2025-01-01",10,2.)]
        q=career.rating(g,0,scale,params,"2026-12-11","career")
        self.assertAlmostEqual(q["confidence"],1/21)
        self.assertAlmostEqual(q["adjusted_score"],50+q["confidence"]*(q["raw_score"]-50))
        self.assertIsNone(career.rating(g,0,scale,params,"2026-12-11","prime"))
        self.assertIsNone(career.rating([],0,scale,params,"2026-12-11","career"))

if __name__=="__main__":
    unittest.main()

import csv,json,tempfile,unittest,importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location('selector',Path(__file__).with_name('select-causal-windows.py'))
selector=importlib.util.module_from_spec(spec);spec.loader.exec_module(selector)
class TestCausalSelection(unittest.TestCase):
 def test_fold_b_never_changes_train_selection(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=Path(tmp);(p/'preset.json').write_text('{}')
   fields='stage tpStep long short last pause next fold post gain loss'.split()
   def write(flip):
    with open(p/'scores.csv','w') as f:
     w=csv.writer(f);w.writerow(fields)
     for n,g in [(1,200),(2,150)]:
      w.writerow(['base',1,10,4,n,0,0,0,100,g,100])
      w.writerow(['base',1,10,4,n,0,0,1,100,100 if n==flip else 1000,100])
   for flip,output in [(1,'a.json'),(2,'b.json')]:
    write(flip);selector.select(p/'scores.csv',p/'preset.json',p/output)
   a=json.loads((p/'a.json').read_text());b=json.loads((p/'b.json').read_text())
   self.assertEqual(a,b);self.assertEqual(a['strategyExecWindows']['base']['selected'][1]['last'],1)
   self.assertEqual(a['strategyExecWindows']['main']['selected'],[{'long':0,'short':0,'last':0}])

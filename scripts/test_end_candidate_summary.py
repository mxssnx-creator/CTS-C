import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('summary',Path(__file__).with_name('end-candidate-summary.py'))
summary=importlib.util.module_from_spec(spec)
spec.loader.exec_module(summary)

class EndSummary(unittest.TestCase):
    def test_retains_zero_training_and_empty_pairs(self):
        with tempfile.TemporaryDirectory() as root:
            data=dict(symbol='BTC-USDT',end=100,split=50,minimum=12,profile='x',
                      rows={'1|1|5|0|5|1':[2,3,1,2,3,1,3,1]})
            Path(root,'BTC.json').write_text(json.dumps(data))
            rows=list(summary.summarize(root,{1,2}))
            self.assertEqual(len(rows),3240)
            a=next(row for row in rows if row[:5]==[1,1,5,0,5])
            self.assertEqual(a[6:13],[0,0,None,0,0,0,None])
            self.assertEqual(a[13:],[2,2,3,1,3,1,3,2,3,2])
            self.assertEqual(next(row for row in rows if row[:5]==[2,1,5,0,5])[-3:],[0,None,0])
            self.assertEqual(next(row for row in rows if row[:5]==[0,1,5,0,5])[-3:],[2,3,2])
            Path(root,'ETH.json').write_text(json.dumps(dict(data,symbol='ETH-USDT',profile='y')))
            with self.assertRaisesRegex(ValueError,'Incompatible'):
                list(summary.summarize(root,{1,2}))

if __name__=='__main__':unittest.main()

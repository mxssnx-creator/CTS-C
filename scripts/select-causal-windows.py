"""Rank stage/TP window candidates using fold A only. Fold B is diagnostic.
The tapes freeze fills and parent entries; always confirm the result in engine.
"""
import argparse,csv,json,math,collections
from pathlib import Path
def select(path,preset,output,wide=False):
 rows=collections.defaultdict(dict)
 for r in csv.DictReader(open(path)):
  key=(r['stage'],int(r['tpStep']),*(int(r[k]) for k in ('long','short','last','pause','next')))
  rows[key][int(r['fold'])]=r
 min_n={'base':40,'main':20,'real':10,'exec':5}
 def score(r):
  n=int(r['post']);g,l=float(r['gain']),float(r['loss'])
  if n<min_n[r['stage']] or l<=0 or g<=l:return -1
  return math.log(g/l)*n/(n+min_n[r['stage']])
 winners={}
 for k,v in rows.items():
  if 0 not in v:continue
  if not any(k[2:]):continue
  q=score(v[0])
  if q<0:continue
  if k[:2] not in winners or q>winners[k[:2]][0]:winners[k[:2]]=(q,k,v)
 x=json.load(open(preset))
 direct={'long':0,'short':0,'last':0}
 x['strategyExecWindows']={s:{'selected':[direct.copy()]} for s in min_n}
 if not wide:x['strategyExecWindows']['base']['preferTpWindows']=True
 review=[]
 for (s,tp),(_,k,v) in sorted(winners.items()):
  l,sh,la,p,n=k[2:]
  cfg={'tpStep':tp,'long':l,'short':abs(sh),'last':abs(la),'shortPolarity':'negative' if sh<0 else 'positive','minimalPolarity':'negative' if la<0 else 'positive',**({'pause':p} if p else {}),**({'next':n} if n else {})}
  x['strategyExecWindows'][s]['selected'].append(cfg)
  review.append({'stage':s,'tp':tp,'window':[l,sh,la,p,n],'train':v[0],'heldout':v.get(1)})
 Path(output).write_text(json.dumps(x,indent=2))
 Path(str(output)+'.review.json').write_text(json.dumps(review,indent=2))
 print('Selected by stage',dict(collections.Counter(s for s,_ in winners)))
if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('scores');p.add_argument('preset');p.add_argument('output');p.add_argument('--wide',action='store_true');a=p.parse_args();select(a.scores,a.preset,a.output,a.wide)

// Projection only. Confirm shortlisted paths with verify-window-book.mjs for
// exact engine fills, eligible sibling entries, End and Live funding.
// Fixed exits and same-coordination parent/child lanes. Input from window-inputs.mjs.
// Build with g++ -O3 -std=c++17 scripts/window-screen.cpp -o screen
#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <sstream>
#include <vector>
#include <string>
using namespace std;
struct W {int l,s,m,p,nextCount=0; int width()const{return l+abs(s)+abs(m);}};
struct T {int start,end,next;double ret,amount;};
using Tape=vector<T>;
struct Stats {
 long long n=0,passed=0,paused=0,eligible=0,valid=0,lanes=0;
 double cashGp=0,cashGl=0,gp=0,gl=0,gateGp=0,gateGl=0;
 void add(double v){n++;gp+=max(0.,v);gl+=max(0.,-v);}
};
struct Pair {Stats fold[2];};
int minimumSamples=1;
struct Prefix {
 static constexpr int retained=256;
 double up[retained+1]={},down[retained+1]={};
 int n=0,run=0;
 void push(double v){
  int i=n%retained;n++;
  up[i+1]=up[i]+max(v,0.);down[i+1]=down[i]+max(-v,0.);
  if(i==retained-1){up[0]=up[retained];down[0]=down[retained];}
  run=v>0?max(0,run)+1:v<0?min(0,run)-1:0;
 }
 bool pass(W w,double floor,double &g,double &b,bool running=false,bool *signal=nullptr)const{
  if(!w.width()){if(!n)return false;w.l=min(n,20);}
  // A range of length 0 is left out. A pattern of losing closes alone takes its PF from the closes before it as well.
  const bool pullbackOnly=!w.l&&w.s<=0&&w.m<=0;
  const int need=pullbackOnly&&w.width()>=minimumSamples?w.width()+minimumSamples:max(minimumSamples,w.width());
  if(n<need||need>retained)return false;
  int i=n%retained;
  auto block=[&](int size){
   if(!size)return true;
   int j=(i+retained-abs(size))%retained;
   double gain=up[i]-up[j],loss=down[i]-down[j];i=j;
   return size<0?gain<loss:gain>loss&&gain>=floor*loss;
  };
  bool match=block(w.m);
  if(signal)*signal=match;
  if((!match&&!running)||!block(w.s)||!block(w.l))return false;
  g=up[n%retained]-up[i];b=down[n%retained]-down[i];
  if(!pullbackOnly && !(g>0&&g>=b*floor))return false;
  if(w.width()<need){
   i=(n%retained+retained-need)%retained;
   g=up[n%retained]-up[i];b=down[n%retained]-down[i];
  }
  return g>0&&g>=b*floor;
 }
};
int warm=7200,cut=28800,finish=43200;
void run(const Tape &in,W w,double floor,Pair &total,Tape *out,bool base){
 Prefix book;
 int left=0;bool armed=false;
 if(out)out->clear();
 bool seen[2]={},admitted=!base||!w.width();
 for(int k=0;k<(int)in.size();){
  const auto&t=in[k];
  double g=0,b=0;
  bool signal=false;
  bool pass=book.pass(w,floor,g,b,w.nextCount&&left>0,&signal);
  if(w.nextCount){
   if(!signal && !left)armed=false;
   if(armed&&!left)pass=false;
   if(pass){
    if(!armed){left=w.nextCount;armed=true;}
    --left;
    if(!left&&!signal)armed=false;
   }
  }
  int f=t.start>=cut;auto&r=total.fold[f];
  if(pass)admitted=true;
  if(pass&&w.p&&w.m){
   if(!armed&&(w.m>0?book.run>=w.m:book.run<=w.m)){armed=true;left=w.p;}
   if(left){left--;if(t.start>=warm)r.paused++;k++;continue;}
  }
  if(t.end>=finish)break;
  if(admitted&&t.start>=warm&&t.end<(f?finish:cut)){
   if(!seen[f]){seen[f]=true;r.lanes++;}
   r.eligible++;
   if(pass){r.passed++;r.gateGp+=g;r.gateGl+=b;r.add(t.ret);r.cashGp+=max(0.,t.ret*t.amount);r.cashGl+=max(0.,-t.ret*t.amount);}
  }
  if(pass&&out)out->push_back(t);
  book.push(t.ret);
  if(w.p&&((w.m>0&&t.ret<=0)||(w.m<0&&t.ret>=0)))armed=false;
  k=base?t.next:k+1;
 }
 double g,b;if(admitted&&book.pass(w,floor,g,b))total.fold[1].valid++;
}
vector<W> grid(bool base,bool extended=false){
 vector<W> a{{0,0,0,0}};
 for(int l=base?10:0;l<=(base?(extended?60:50):(extended?40:20));l+=10)for(int s:{0,4,8,12,-4,-8,-12})
 for(int m:{0,1,2,3,4,5,-1,-2,-3,-4,-5})for(int p=0;p<=(m?5:0);p++){
  if(!extended&&(s==-12||m< -3))continue;
  if(!l&&!s&&!m)continue;
  a.push_back({l,s,m,p});
 }
 return a;
}
int main(int argc,char**argv){
 ios::sync_with_stdio(false);cin.tie(nullptr);
 // --tapes projects alternative gates on independent, already settled lane
 // histories. Fills and sizing are frozen. Confirm changes with a fresh engine.
 if(argc>=2&&string(argv[1])=="--tapes"){
  if(argc>2) minimumSamples=stoi(argv[2]);
  if(minimumSamples<1||minimumSamples>250)return 2;
  if(!(cin>>warm>>cut>>finish)||warm<0||cut<=warm||finish<=cut)return 2;
  const bool base=argc>3&&string(argv[3])=="base";
  const bool all=argc>4&&string(argv[4])=="--all";
  const bool withNext=all||(argc>4&&string(argv[4])=="--next");
  vector<W> choices;
  if(all){
   choices.push_back({0,0,0,0});
   for(int l=base?10:0;l<=(base?50:20);l+=10)for(int s:{0,4,8,12,-4,-8})
    for(int m=-5;m<=5;++m){
     if(!l&&!s&&!m)continue;
     for(int p=0;p<=(m?5:0);++p)choices.push_back({l,s,m,p});
    }
  }
  if(withNext){
   for(int l=base?10:0;l<=(base?50:20);l+=10)for(int s:{0,4,8,12,-4,-8})
    for(int m:{1,2,3,4,5,-1,-2,-3,-4,-5})for(int count=1;count<=5;++count)
     choices.push_back({l,s,m,0,count});
  }else choices=grid(base,argc>4&&string(argv[4])=="--extended");
  vector<Pair> rows(choices.size());
  int count;double floor;
  while(cin>>count){
   if(count<1||!(cin>>floor)||!isfinite(floor)||floor<1)return 2;
   Tape lane;
   for(int i=0;i<count;i++){
    T t{};
    if(!(cin>>t.start>>t.end>>t.ret>>t.amount)||t.start<0||t.end<t.start||
       t.end>=finish||!isfinite(t.ret)||!isfinite(t.amount)||t.amount<=0||
       (i&&lane.back().end>=t.start))return 2;
    // Tape returns are percentages. The other input format already uses
    // fractional returns. Normalize cash weights only for this format.
    t.amount/=100.;
    lane.push_back(t);
   }
   for(size_t j=0;j<choices.size();j++)run(lane,choices[j],floor,rows[j],nullptr,false);
  }
  if(!cin.eof())return 2;
  cout.precision(15);
  for(size_t j=0;j<choices.size();j++)for(int f:{0,1}){
   auto w=choices[j];auto r=rows[j].fold[f];
   cout<<w.l<<','<<w.s<<','<<w.m<<','<<w.p<<',';
   if(withNext)cout<<w.nextCount<<',';
   cout<<f<<','<<r.lanes<<','<<r.eligible<<','<<r.paused<<','<<r.n<<','<<r.gp<<','<<r.gl<<','<<r.cashGp<<','<<r.cashGl<<'\n';
  }
  return 0;
 }
 // Each argument is one parent path, with four signed integers per stage.
 vector<vector<W>> paths;
 // --steps uses 0.1% increments plus one cost allowance on each distance.
 const bool steps=argc>1&&string(argv[1])=="--steps";
 const double excess=steps?.020:.022;
 for(int i=steps?2:1;i<argc;i++){
  string x=argv[i];replace(x.begin(),x.end(),',',' ');istringstream ss(x);
  vector<W> path;W w;
  while(ss>>ws&&!ss.eof()){
   if(!(ss>>w.l>>w.s>>w.m>>w.p)||w.l<0||w.l>50||w.s < -8||w.s>12||
      w.m < -3||w.m>5||w.p<0||w.p>5||(!w.m&&w.p))return 2;
   path.push_back(w);
  }
  if(path.empty()||path.size()>3||(!paths.empty()&&path.size()!=paths.front().size()))return 2;
  paths.push_back(path);
 }
 if(paths.empty())paths.push_back({});
 int stage=paths[0].size();
 const auto windows=grid(!stage);
 vector<vector<Pair>> rows(2,vector<Pair>(windows.size()));
 string sym;int count;
 while(cin>>sym>>count){
  if(count!=43200)return 1;
  vector<double> c(count);vector<array<int,6>> sig(count);
  for(int i=0;i<count;i++){if(!(cin>>c[i])||!(c[i]>0))return 1;for(int&v:sig[i])if(!(cin>>v)||v < -1||v>1)return 1;}
  for(int src:{0,1,2,3,4,5})for(int side:{-1,1})for(int step:{7,12})for(double ratio:{.6,1.4})for(int dca:{0,1}){
   const double tp=steps?step*.1+.11:step*.11;
   const double sl=steps?step*.1*ratio+.11:tp*ratio;
   Tape tape;
   for(int i=0;i<count;i++)if(sig[i][src]==side){
    double entry=c[i],last=entry,notional=1,qty=1/entry,ret=0;
    int adds=0,j=i+1;
    for(;j<count;j++){
     double price=c[j],move=side*(price-entry)/entry*100;
     if(side*(price-entry*(1-side*sl/100))<=0||move>=tp||j-i>=(step==7?90:180)){
      ret=move-.11;break;
     }
     if(dca&&adds<2&&-side*(price-last)/last*100>=.25){
      adds++;qty+=.5/price;notional+=.5;entry=notional/qty;last=price;
     }
    }
    tape.push_back({i,j,0,ret,notional});
   }
   for(int i=0,k=0;i<(int)tape.size();i++){
    k=max(i+1,k);
    while(k<(int)tape.size()&&tape[k].start<=tape[i].end)k++;
    tape[i].next=k;
   }
   for(const auto&path:paths){
    Tape work[2];const Tape* input=&tape;int depth=0;
    for(auto w:path){
     Pair dummy;
     run(*input,w,1+step*excess*pow(1.1,depth),dummy,&work[depth%2],depth==0);
     input=&work[depth%2];depth++;
    }
    if(input->empty())continue;
    double floor=1+step*excess*pow(1.1,depth);
    for(size_t j=0;j<windows.size();j++)run(*input,windows[j],floor,rows[dca][j],nullptr,depth==0);
   }
  }
  cerr<<sym<<' '<<stage<<'\n';
 }
 cout<<"stage,coord,long,short,last,pause,fold,lanes,own,skips,post,gain,loss,gateGain,gateLoss,validEnd,cashGain,cashLoss\n";
 cout.precision(15);
 for(int d:{0,1})for(size_t j=0;j<windows.size();j++)for(int f:{0,1}){
  auto w=windows[j];auto r=rows[d][j].fold[f];
  cout<<stage<<','<<(d?"dca":"normal")<<','<<w.l<<','<<w.s<<','<<w.m<<','<<w.p<<','<<f<<','<<r.lanes<<','<<r.eligible<<','<<r.paused<<','<<r.n<<','<<r.gp<<','<<r.gl<<','<<r.gateGp<<','<<r.gateGl<<','<<r.valid<<','<<r.cashGp<<','<<r.cashGl<<'\n';
 }
}

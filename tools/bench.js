const sim = require('../sim');
function run(n, lvl) {
  const g = new sim.Game(Array.from({length:n},(_,i)=>({id:'b'+i,bot:true})), lvl);
  let t=0;
  while (g.phase!=='over' && t<180) { g.tick(sim.SIM_DT); t+=sim.SIM_DT; }
  return t;
}
for (const lvl of sim.LEVELS.map(l=>l.id)) {
  for (const n of [2,3,4]) {
    const ts = Array.from({length:30},()=>run(n,lvl));
    ts.sort((a,b)=>a-b);
    console.log(lvl, n+'p', 'avg', (ts.reduce((a,b)=>a+b)/ts.length).toFixed(1), 'med', ts[15].toFixed(1), 'max', ts[29].toFixed(1), 'stuck', ts.filter(x=>x>=180).length);
  }
}

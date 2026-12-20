import assert from 'node:assert/strict';
import { eligibleLegs, choosePair, describePair, policy } from './express-picks.js';
import { parseNews, checkMatch, reviewPairs } from './express-context.js';
import { demoFeed } from './demo.js';

const now = Date.now();
const g = { id:1, status:2, date:new Date(now+3600000).toISOString(),
  homeTeam:{ id:101,name:'Castellón' }, awayTeam:{ id:102,name:'Granada CF' },
  season:{ league:{ id:3, name:'Liga' } } };
const data = { gamesCount:10, avgScore:1.6, avgConceded:1.1 };
const stats = { home:data, away:data };
const cal = { hasStats:true, divergence:.1, market:{ p1:.6, px:.2, p2:.2 },
  form:{p1:.58,px:.20,p2:.22,totals:{2.5:.80}},
  marketTotals:new Map([[2.5,.8],[2,.8]]) };
const pick = { name:'Двойной шанс 1X', market:'1x', p:.81, odds:1.25 };
const eligible = (game=g, form=stats, model=cal, variants=[pick]) =>
  eligibleLegs(game,form,model,{},variants,'18:00',now);
const [a] = eligible();
assert.equal(a.marketP,.8);
assert.equal(eligible(g,stats,cal,[{p:.46,odds:2.38,market:'1'},{p:.49,odds:2.11,market:'tm25'}]).length,0);
assert.deepEqual(eligible(g,stats,cal,['tb25','tb2','tm25','btts_yes'].map(market=>({...pick,market}))).map(l=>l.key),['tb25']);
assert.equal(eligible({...g,status:3}).length,0);
assert.equal(eligible({...g,date:new Date(now+policy.bufferMs).toISOString()}).length,0);
assert.equal(eligible(g,{...stats,away:{...data,gamesCount:5}}).length,0);
assert.equal(eligible(g,stats,{...cal,divergence:.4}).length,0);
assert.equal(eligible(g,stats,{...cal,market:{p1:.5,px:.22,p2:.28}}).length,0);

assert.equal(eligible(g,stats,{...cal,form:{p1:.4,px:.15,p2:.45}}).length,0);
const b = { ...a, gameId:2, competition:'B', teamIds:['3','4'] };
const c = { ...b, gameId:3, competition:'C', teamIds:['5','6'], p:.78, marketP:.78, odds:1.2 };
for (const other of [a,{...b,competition:a.competition},{...b,teamIds:['101','4']},{...b,kickoff:now}])
  assert.equal(choosePair([a,other]),null);
assert.equal(choosePair([a,{...b,marketP:.74,p:.75}]),null);
const ex = describePair(choosePair([a,b,c]));
assert.equal(ex.probability,66);
assert.equal(ex.watchOnly,false);
assert.equal(ex.ev,2.5);
assert.equal(ex.legs.length,2);
assert.equal(describePair(choosePair([b,c])).watchOnly,true);
assert.equal(demoFeed('2026-12-20').express,null);

const item = (title, time=now-10000, url='https://news.google.com/rss/articles/'+encodeURIComponent(title.split(' ')[0])) =>
  '<item><title>'+title+' - News</title><link>'+url+'</link><pubDate>'+new Date(time).toUTCString()+'</pubDate><source url="https://example.org">News</source></item>';
const rss = item('Preview Castellon vs Granada') + item('Preview Castellon vs Granada') +
  item('Injuries Castellón &amp; Granada') + item('Watch Castellon vs Granada') +
  item('Old Castellon vs Granada',now-4*86400000) + item('Wrong Castellon vs Chelsea') +
  item('Future Castellon vs Granada',now+86400000) + item('Bad Castellon vs Granada',now,'javascript:void(0)') +
  item('Youth Castellon U19 vs Granada U19');
assert.deepEqual(parseNews(rss,a,now).map(r=>r.title),['Injuries Castellón & Granada','Preview Castellon vs Granada']);

const injuries = [1,2,2,3,4].map(id=>({player:{id,name:'Player'+id},teamId:101}));
const sstats = (game, lineupPlayers=[]) => async path => path.endsWith('injuries')
  ? { data:injuries } : { data:{ game, lineupPlayers } };
const noNews = async () => [];
assert.equal((await checkMatch(a,sstats(g),noNews)).veto,'absences');
const starters = [101,102].flatMap(teamId => Array.from({length:11},(_,i)=>({teamId,playerName:'Name'+i,startXI:true})));
const ok = await checkMatch(a,sstats(g,starters),noNews);
assert.equal(ok.ready,true);
assert.equal(ok.teams[0].missing.length,4);
assert.equal((await checkMatch(a,sstats({...g,status:3}),noNews)).veto,'schedule');
assert.equal((await checkMatch(a,sstats(g,starters),async()=>[{title:'Castellon vs Granada postponed'}])).veto,'schedule');
const retry = await reviewPairs([a,b,c], async l => l.gameId===1 ? {veto:'absences'} : ok);
assert.equal(retry.expressReview.excluded,1);
assert.deepEqual(retry.express.legs.map(l=>l.gameId),[2,3]);
const fail = async () => { throw Error('offline'); };
const offline = await reviewPairs([{...a,gameId:11},b], l => checkMatch(l,fail,fail));
assert.equal(offline.express.watchOnly,true);
assert.equal(offline.express.legs[0].context.articles,null);
assert.equal((await reviewPairs([a,b],async()=>({veto:'schedule'}))).express,null);
console.log('Express selection, contextual checks and news tests passed');

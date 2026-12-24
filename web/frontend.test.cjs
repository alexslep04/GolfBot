const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function harness({debug=false}={}) {
  const nodes = new Map(), listeners = {}, requests = [];
  function element() {
    const children = new Map();
    return {innerHTML:'', textContent:'', dataset:{}, hidden:true, open:false, attributes:{},
      classList:{add(){},remove(){},toggle(){}}, style:{setProperty(){}}, addEventListener(){},
      setAttribute(k,v){this.attributes[k]=v;},
      querySelector(key){if(!children.has(key)) children.set(key,element());return children.get(key);}, querySelectorAll:()=>[],
      showModal(){this.open=true;},close(){this.open=false;},
      append(node){nodes.set(node.id,node);}, get firstElementChild(){return this.querySelector('first');}};
  }
  for(const id of ['app','sheet','toast','social-dialog','queue-banner']) nodes.set(id,element());
  const context = vm.createContext({console,URL,URLSearchParams,Intl,Date,JSON,Math,Set,Map,
    // browser pieces the redesigned UI touches while loading
    performance,queueMicrotask,requestAnimationFrame:()=>1,cancelAnimationFrame(){},navigator:{},
    matchMedia:()=>({matches:false,addEventListener(){}}),getComputedStyle:()=>({}),
    CSS:{supports:()=>false},Image:class{set src(value){}},
    document:{baseURI:'https://example.test/golf/',body:element(),documentElement:element(),
      getElementById:id=>nodes.get(id)||null,querySelector:()=>null,querySelectorAll:()=>[],createElement:element,
      addEventListener:(type,cb)=>(listeners[type] ||= []).push(cb)},
    window:{addEventListener(){},scrollTo(){},scrollY:0},
    location:{pathname:'/golf/',search:'',origin:'https://example.test'},
    history:{replaceState(){},pushState(){}},localStorage:{getItem(){return null;},setItem(){}},
    setTimeout(){return 1;},clearTimeout(){},setInterval(){},clearInterval(){},confirm:()=>true,
    fetch:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>({pvp:[{label:'Alice <admin>',mmr:1210,provisional:true,wins:3,draws:1,losses:2,win_rate:.5,games:{wins:11,draws:2,losses:9}},{id:'account:2',label:'Bob',mmr:990,provisional:false,wins:1,draws:0,losses:3,win_rate:.25,games:{wins:5,draws:0,losses:9}}],solo:[],patch:'1.2.0',split:{number:1,starts_at:null,ends_at:Date.now()/1000+9.5*86400}})};}
  });
  for(const file of ['icons.js','ui.js','board.js','gamepad.js','tournament.js','tabs.js','offline.js','app.js']) {
    // debug: a debug server's page, as far as ui.js's theme list goes (app.js's
    // debug tools need more of a browser than this harness has)
    if(debug && file==='ui.js') context.document.documentElement.dataset.debug='';
    else delete context.document.documentElement.dataset.debug;
    let source=fs.readFileSync(path.join(__dirname,file),'utf8');
    if(file==='app.js') source=source.slice(0,source.lastIndexOf('\n(async () => {'));
    vm.runInContext(source,context,{filename:file});
  }
  const run=source=>vm.runInContext(source,context);
  run('session={username:"Alice",avatar:"a",account:{id:"42"}}; matchOptions={patch:"1.2.0",house_rules:{}};');
  return {run,context,nodes,requests,listeners};
}

// Aces: the leaderboards and records, a view at a time, under the tab's big title.
test('Aces PvP ranks by MMR, escapes names, formats fractional win rate; it loads the leaderboards',async()=>{
  const h=harness();
  await h.run('loadTab("aces")');
  assert.equal(h.requests[0].url,'/golf/api/leaderboards');
  h.run('acesView="pvp"');
  const html=h.run('acesPaneHtml()');
  assert.match(html,/PvP Rankings/);
  // the split under way and how long it has left, under the title
  assert.match(html,/Split 1 · ends in 10 days/);
  // the leader's row is a row like the rest (a guest's opens nothing), but for their MMR, which is big,
  // in sticker numerals; then a row for everyone from #2, with MMR (no "?" for one still settling) and the series
  // W–L–D (no win rate)
  assert.match(html,/<div class="list leader-list"><div class="list-item board-row c-p3 leader-row" style="--i:0" aria-label="1\. Alice &lt;admin&gt;, /);
  assert.doesNotMatch(html,/leader-hero|stat-hero|stat-tiles|is on top/);
  // (yellow, with a trophy where the rest, which are green, have their place: no "1")
  assert.equal(html.match(/board-row c-p3/g).length,1);assert.doesNotMatch(html,/leader-trophy|<span class="rank"><span class="stk[^"]*" data-t="1"/);
  assert.match(html,/<span class="rank"><span class="stk[^"]*" data-t="2"[^>]*>2<\/span><\/span>/);
  assert.match(html,/leader-row"[^>]*>\s*<span class="rank"><span class="tilt"[^>]*><svg[\s\S]*?<\/svg><\/span><\/span>\s*<div class="grow"><strong class="lb-name">[\s\S]*?Alice &lt;admin&gt;<\/span><\/strong><small>Series 3W–2L–1D<\/small><small>Games 11W–9L–2D<\/small><\/div>\s*<b class="rate lead-rate c-p3">/);
  assert.equal((html.match(/board-row/g)||[]).length,2);
  assert.match(html,/<button type="button" data-stats-player="account:2" class="list-item board-row c-fw" style="--i:1" aria-label="2\. Bob, 990 MMR, series 1–3–0, games 5–9–0"/);
  // (every row's MMR is in the same big sticker numerals, MMR under it: green in the rows under the leader's)
  assert.match(html,/<b class="rate lead-rate c-fw"><span class="lead-stack under"><span class="lead-num"><span class="stk[^"]*" data-t="9"[^>]*>9<\/span><span class="stk[^"]*" data-t="9"[^>]*>9<\/span><span class="stk[^"]*" data-t="0"[^>]*>0<\/span><\/span><span class="stk[^"]*pts[^"]*" data-t="MMR"[^>]*>MMR<\/span><\/span><\/b>/);assert.match(html,/Series 1W–3L–0D/);assert.match(html,/Games 5W–9L–0D/);
  // (the series record on one line, the games record under it)
  assert.match(html,/<small>Series 1W–3L–0D<\/small><small>Games 5W–9L–0D<\/small>/);
  assert.doesNotMatch(html,/still settling|leader-foot/);assert.doesNotMatch(html,/Elo/);
  assert.doesNotMatch(html,/50%|25%|win rate/);
  h.run('acesView="solo"');assert.match(h.run('acesPaneHtml()'),/No solo streaks yet/);
  // the views sit above the tab bar, the one showing marked
  assert.match(h.run('acesTabsHtml()'),/data-aces-view="solo" aria-pressed="true"/);
});

test('Play solo starts a House rules game straight away, with no lobby, without abandoning a saved game',async()=>{
  const h=harness();h.run('enterRoom = next => { globalThis.entered = next; }; session.room_id="saved"; saveAvatar("frog")');
  await h.run('navigate("solo")');
  assert.deepEqual(h.requests.map(r=>r.url),['/golf/api/solo']);
  const body=JSON.parse(h.requests[0].options.body);
  assert.equal(body.practice,true);assert.equal(body.house_rules,true);assert.equal(body.best_of,null);assert.equal(body.avatar,'frog');
  assert.equal('rules' in body,false);
  assert.doesNotMatch(h.nodes.get('app').innerHTML,/data-rules-picker|continues with the rules/);
});

test('Your stats (once Advanced stats) are yours against everyone, over every game',async()=>{
  const h=harness();await h.run('loadMyStats()');
  const query=new URL(h.requests[0].url,'https://example.test').searchParams;
  assert.equal(query.get('player'),'account:42');assert.equal(query.get('opponent'),'');
  assert.equal(query.get('house_rules'),'false');assert.equal(query.get('patch'),null); // every patch counts
});

test('PVP ranks by MMR from series, with games counted apart; Solo is all time',()=>{
  const h=harness();
  const pvp=h.run('leaderboardBody("pvp",{patch:"1.4.0",pvp:[{id:"account:1",label:"Ann",mmr:1040,provisional:false,wins:7,draws:1,losses:4,win_rate:.58,game_rating:1090,games:{wins:30,draws:2,losses:21}},{id:"account:2",label:"Bob",mmr:1012,provisional:true,wins:2,draws:0,losses:5,games:{wins:8,draws:1,losses:19}}]})');
  // (the leader's row is a button to their profile, as any signed-in player's is: their MMR big, in sticker numerals)
  assert.match(pvp,/<button type="button" data-stats-player="account:1" class="list-item board-row c-p3 leader-row" style="--i:0" aria-label="1\. Ann, 1040 MMR, series 7–4–1, games 30–21–2">/);
  assert.match(pvp,/<small>Series 7W–4L–1D<\/small><small>Games 30W–21L–2D<\/small><\/div>\s*<b class="rate lead-rate c-p3"><span class="lead-stack under"><span class="lead-num"><span class="stk[^"]*" data-t="1"[^>]*>1<\/span><span class="stk[^"]*" data-t="0"[^>]*>0<\/span><span class="stk[^"]*" data-t="4"[^>]*>4<\/span><span class="stk[^"]*" data-t="0"[^>]*>0<\/span><\/span><span class="stk[^"]*pts[^"]*" data-t="MMR"[^>]*>MMR<\/span><\/span><\/b><svg/); // (MMR under it)
  assert.match(pvp,/Series 2W–5L–0D/);assert.match(pvp,/Games 8W–19L–1D/);assert.match(pvp,/<b class="rate lead-rate c-fw"><span class="lead-stack under"><span class="lead-num"><span class="stk[^"]*" data-t="1"[^>]*>1<\/span><span class="stk[^"]*" data-t="0"[^>]*>0<\/span><span class="stk[^"]*" data-t="1"[^>]*>1<\/span><span class="stk[^"]*" data-t="2"[^>]*>2<\/span><\/span><span class="stk[^"]*pts[^"]*" data-t="MMR"[^>]*>MMR<\/span><\/span><\/b>/);
  // (a rating still settling has no "?" on this board, the leader's or a row's)
  assert.doesNotMatch(pvp,/data-t="\?"|\?<\/span>/);assert.doesNotMatch(h.run('leaderboardBody("pvp",{pvp:[{id:"account:9",label:"Zed",mmr:1500,provisional:true,wins:1,draws:0,losses:0}]})'),/data-t="\?"/);
  // the game rating is not on the board (it is in Advanced stats), and MMR is not tied to a patch
  assert.doesNotMatch(pvp,/1,090/);assert.doesNotMatch(pvp,/Patch 1\.4\.0/);assert.doesNotMatch(pvp,/still settling/);
  assert.match(h.run('leaderboardBody("pvp",{pvp:[]})'),/Finish a Ranked series to get on the board/);
  const solo=h.run('leaderboardBody("solo",{patch:"1.3.0",solo:[{id:"account:1",label:"Ann",best_streak:9,current_streak:2,wins:20,draws:1,losses:5,win_rate:.77}]})');
  assert.doesNotMatch(solo,/Ranked by best solo streak/);assert.doesNotMatch(solo,/Patch 1\.3\.0/);assert.doesNotMatch(solo,/Series/);assert.doesNotMatch(solo,/MMR/);
  // your own row is blue (and what it leads with), below the top; at the top it is the leader's yellow
  h.run('session={...(globalThis.session||{}),player_id:"account:2"}');
  const rows={pvp:[{id:"account:1",label:"Ann",mmr:1040,wins:1,draws:0,losses:0},{id:"account:2",label:"Bob",mmr:1012,wins:1,draws:0,losses:0},{id:"account:3",label:"Cy",mmr:1000,wins:1,draws:0,losses:0}],
    solo:[{id:"account:1",label:"Ann",best_streak:9,wins:1,draws:0,losses:0},{id:"account:2",label:"Bob",best_streak:5,wins:1,draws:0,losses:0}],
    puzzles:[{id:"account:1",label:"Ann",level:9,puzzles:4},{id:"account:2",label:"Bob",level:3,puzzles:2}]};
  for(const tab of ["pvp","solo","puzzles"]){
    const html=h.run(`leaderboardBody(${JSON.stringify(tab)},${JSON.stringify(rows)})`);
    assert.match(html,/class="list-item board-row c-p1 mine"/,tab);assert.match(html,/class="rate lead-rate c-p1/,tab);
    assert.doesNotMatch(html,/data-stats-player="account:3" class="list-item board-row c-p1/,tab);
  }
  h.run('session.player_id="account:1"');
  const top=h.run(`leaderboardBody("pvp",${JSON.stringify(rows)})`);
  assert.match(top,/class="list-item board-row c-p3 leader-row mine"/);assert.doesNotMatch(top,/board-row c-p1/);
});

test('records show the biggest yapper, the longest 1v1 game, the bogey monster and the party',()=>{
  const h=harness();
  const html=h.run('recordsBody({yapper:{id:"account:1",label:"Ann",emotes:1234},longest_pvp:{turns:41,players:["Ann","Bob"],scores:[12,9],label:"Bob"},bogey:{id:"account:2",label:"Bob <b>",points:57,scores:[57,3]},party:{count:3,players:["Ann","Bob","Cy"],seats:4}})');
  assert.match(html,/Biggest yapper/);assert.match(html,/has sent the most emotes/);
  assert.match(html,/Longest 1v1 game/);assert.match(html,/It&#39;s a party|It's a party/);assert.match(html,/Ann, Bob, Cy<\/strong> all played in one game of 4/);assert.match(html,/Ann vs Bob/);assert.match(html,/after 41 turns/);
  assert.match(html,/Bogey monster/);assert.match(html,/Bob &lt;b&gt;/);assert.match(html,/57 pts, the most ever/);
  assert.match(h.run('recordsBody({})'),/No emotes counted yet/);
});

test('settings follow a signed-in account, except this device\'s own',async()=>{
  const h=harness();
  // the account already has settings: this device takes them, but keeps its own turn alerts
  h.run('prefs.turnAlerts=true;session.account={id:1,unique_name:"me"};session.preferences={theme:"night",haptics:false,turnAlerts:false,unknown:1};syncPrefs()');
  assert.equal(h.run('prefs.theme'),'night');assert.equal(h.run('prefs.haptics'),false);
  assert.equal(h.run('prefs.turnAlerts'),true);assert.equal(h.run('"unknown" in prefs'),false);
  assert.equal(h.requests.length,0);
  // a change is sent to the account, without the device-only setting
  h.context.setTimeout=(run)=>{run();return 1;}; // the harness has no timers: save at once
  h.run('setPref("hideTips",true)');
  await new Promise((done)=>setImmediate(done));
  const sent=h.requests.at(-1);
  assert.equal(sent.url,'/golf/api/account/preferences');
  const body=JSON.parse(sent.options.body).preferences;
  assert.equal(body.hideTips,true);assert.equal(body.theme,'night');assert.equal('turnAlerts' in body,false);
  // a guest's settings stay on the device
  const g=harness();g.context.setTimeout=(run)=>{run();return 1;};g.run('session.account=null;setPref("hideTips",true)');
  await new Promise((done)=>setImmediate(done));
  assert.equal(g.requests.length,0);
});

test('void offer blocks actions and shows timed reply UI',async()=>{
  const h=harness();h.run('state={id:"room",viewer:1,names:["Alice","Bob"],void_offer:{by:0,expires_at:Date.now()/1000+30},game:{legal:{draw:true}},status:"playing"};renderVoidOffer();');
  assert.equal(h.nodes.get('void-dialog').open,true);
  assert.match(h.nodes.get('void-dialog').innerHTML,/data-void-reply="accept"/);
  assert.match(h.nodes.get('void-dialog').innerHTML,/Completed rounds are preserved/);
  assert.match(h.nodes.get('void-dialog').innerHTML,/NO RATING CHANGE/);
  assert.equal(h.run('actionAllowed("draw")'),false);assert.equal(await h.run('move("draw")'),false);
  assert.equal(h.requests.length,0);
  h.run('state.void_offer=null;renderVoidOffer()');assert.equal(h.nodes.get('void-dialog').open,false);
});

test('rated exit uses an in-game dialog with the MMR the server says it costs',async()=>{
  const h=harness();h.context.confirm=()=>{throw Error('Native popup used');};
  h.run('session.room_id="room";state={id:"room",rated:true,status:"playing",forfeit_mmr_loss:37}');
  const leaving=h.run('abandonExisting()');
  assert.equal(h.nodes.get('leave-dialog').open,true);
  assert.match(h.nodes.get('leave-dialog').innerHTML,/Leaving loses this game and the series, and costs you 37 MMR/);
  assert.equal(h.requests.length,0);
  h.run('resolveLeavePrompt("stay")');
  assert.equal(await leaving,false);
  assert.equal(h.requests.length,0);
});

test('between ranked games everyone is told that leaving loses the series, and what it costs',async()=>{
  for (const account of ['{id:1,unique_name:"me"}','null']) {
    const h=harness();h.context.confirm=()=>{throw Error('Native popup used');};
    h.run(`session.account=${account};session.room_id="room";state={id:"room",rated:true,status:"round_over",forfeit_mmr_loss:8,game:{phase:"over"}}`);
    const leaving=h.run('abandonExisting()');
    assert.match(h.nodes.get('leave-dialog').innerHTML,/Leaving loses the series and costs you 8 MMR\. Completed games are kept/);
    assert.equal(h.requests.length,0);
    h.run('resolveLeavePrompt("stay")');assert.equal(await leaving,false);
  }
});

test('leaving a tournament match warns that the opponent gets it',async()=>{
  const h=harness();
  h.run('session.room_id="room";state={id:"room",rated:false,tournament:{id:"t",match:"m"},status:"playing",game:{phase:"choose"}}');
  const leaving=h.run('abandonExisting()');
  assert.match(h.nodes.get('leave-dialog').innerHTML,/Leaving gives this tournament match to your opponent/);
  h.run('resolveLeavePrompt("stay")');assert.equal(await leaving,false);
});

test('guest exit offers sign-in, and No leaves through the API',async()=>{
  const h=harness();h.context.confirm=()=>{throw Error('Native popup used');};
  h.run('session.account=null;session.room_id="room";state={id:"room",practice:true,game:{phase:"choose"}}');
  const leaving=h.run('abandonExisting()');
  assert.match(h.nodes.get('leave-dialog').innerHTML,/Sign in to keep your streak/);
  assert.match(h.nodes.get('leave-dialog').innerHTML,/Save your streak by signing in, otherwise it will be lost\./);
  assert.match(h.nodes.get('leave-dialog').innerHTML,/data-leave-choice="leave">[^]*Leave<\/span>[^]*data-leave-choice="signin"/);
  assert.equal(h.requests.length,0);
  h.run('resolveLeavePrompt("leave")');
  assert.equal(await leaving,true);
  assert.equal(h.requests[0].url,'/golf/api/lobbies/room/leave');
});

test('Sign in goes straight to Google where it can, and says why where it cannot; there is no account page',async()=>{
  const h=harness();let said='';h.run('session.account=null');h.context.toastSaid=t=>{said=t;};h.run('toast=t=>toastSaid(t)');
  // ours to look at, with a place for Google's own button over it
  const button=h.run('signInButton("small c-p1","Sign in")');
  assert.match(button,/<span class="signin-wrap small c-p1"><button type="button" class="btn small c-p1" data-signin>Sign in<\/button><span class="google-cover" data-google-cover/);
  assert.match(h.run('youPaneHtml()'),/data-signin>.*Sign in<span class="sub">Keep your stats and add friends/);
  // no Google sign-in on this server: it says so
  await h.run('signIn()');assert.match(said,/not available on this server/);
  // at a table that is not a solo game of theirs: leave it first
  h.run('session.google_client_id="id";session.room_id="room";state=null');said='';
  await h.run('signIn()');assert.match(said,/Leave your current table/);assert.equal(h.run('canSignIn()'),false);
  h.run('session.room_id=null');assert.equal(h.run('canSignIn()'),true);
  // signed in: the button is the account's (its sheet has Sign out); a new account picks its unique name
  h.run('session.account={id:"1",unique_name:"ann"}');
  assert.match(h.run('youPaneHtml()'),/data-account-sheet>.*@ann<span class="sub">Your account/);assert.doesNotMatch(h.run('youPaneHtml()'),/data-signin/);
  h.run('accountSheet()');assert.match(h.nodes.get('sheet').innerHTML,/data-signout/);
  h.run('session.account={id:"1",unique_name:null}');assert.match(h.run('youPaneHtml()'),/data-unique-name>/);
  h.run('uniqueNameSheet()');assert.match(h.nodes.get('sheet').innerHTML,/id="account-name-form"/);
  assert.equal(h.run('typeof accountPage'),'undefined');
});

test('guest sign-in choice retains the table while starting sign-in',async()=>{
  const h=harness();h.run('session.account=null;session.room_id="room";state={id:"room",practice:true,game:{phase:"choose"}};signIn=()=>{globalThis.signinOpened=true;}');
  const leaving=h.run('abandonExisting()');
  h.run('resolveLeavePrompt("signin")');
  assert.equal(await leaving,false);
  assert.equal(h.context.signinOpened,true);
  assert.equal(h.run('session.room_id'),'room');
  assert.equal(h.requests.length,0);
});

test('every selectable rule has examples, hidden by default, with only necessary cards',()=>{
  const h=harness();const examples=h.run('RULE_EXAMPLES');assert.equal(Object.keys(examples).length,22);
  assert.equal(examples.v3[0][1].filter(Boolean).length,3);assert.equal(examples.colorblind[0][1].filter(Boolean).length,6);
  assert.equal(examples.royal_pairs[0][1].filter(Boolean).length,2);
  assert.equal(examples.roman_fives[0][1].filter(Boolean).length,3);
  assert.equal(examples.all_in_color[0][1].filter(Boolean).length,6);
  assert.equal(examples.angel_numbers[2][1].filter(Boolean).length,3);
  for(const key of Object.keys(examples)) {
    const html=h.run(`ruleHelpCard({key:${JSON.stringify(key)},name:"Rule",description:"Description"})`);
    assert.match(html,/aria-expanded="false"/);assert.match(html,/class="rule-example"[^>]* hidden/);
  }
});


test('rated labels show MMR, modifier totals come from each player, Practice alone shows flame',()=>{
  const h=harness();h.run(`board.el=document.createElement("div");board.view={opp:1};state={viewer:0,names:["Alice","Bot"],rated:true,ratings:[1234,1100],practice:false,connected:[true,true],rules:{},game:{phase:"turn",effect_totals:[8,10],scores:[8,10],effects:[[],[]],players:[[],[]],turn_order:[0,1],modifier_counts:[2,4],draw_count:20}};renderTags();`);
  assert.match(h.run(`board.el.querySelector("[data-score-for='me']").firstElementChild.innerHTML`),/Alice \(1234\)/);
  assert.match(h.run(`board.el.querySelector("[data-rules-for='opp']").querySelector(".txt").innerHTML`),/4 Rules/);
  assert.equal(h.run('board.el.querySelector("[data-practice-streak]").hidden'),true);
  h.run('state.rated=false;state.practice=true;state.streak={current:7,best:9,draws:1};renderTags()');
  assert.doesNotMatch(h.run(`board.el.querySelector("[data-score-for='me']").firstElementChild.innerHTML`),/1234/);
  assert.equal(h.run('board.el.querySelector("[data-practice-streak]").hidden'),false);
  assert.match(h.run('board.el.querySelector("[data-practice-streak]").innerHTML'),/class="digits streak-count" data-count="7"/);
});

test('tables of three mark who is up next on their score tag: yours, or that of the opponent showing',()=>{
  const h=harness();
  const game=(current,next)=>`{phase:"choose",current:${current},decision_player:${current},next_up:${next},legal:{flip:[]},effect_totals:[8,10,3],scores:[8,10,3],effects:[[],[],[]],players:[[],[],[]],turn_order:[0,1,2],modifier_counts:[0,0,0],draw_count:20}`;
  const label=`board.el.querySelector("[data-score-for='me']").querySelector("[data-turn-label]").textContent`;
  const aria=key=>h.run(`board.el.querySelector("${key}").attributes["aria-label"]`);
  h.run(`board.el=document.createElement("div");board.view={opp:1};state={viewer:0,status:"playing",names:["Alice","Bob","Cy"],connected:[true,true,true],rules:{},game:${game(2,0)}};renderTags();`);
  assert.equal(h.run(label),"Up next");assert.match(aria("[data-score-for='me']"),/Alice: 8 points, up next/);
  assert.doesNotMatch(aria("[data-score-for='opp']"),/up next/);assert.equal(aria('[data-cycle-next]'),"Show Cy's cards. Swipe to browse opponents.");
  // the button that turns to the next opponent carries no name of its own
  assert.doesNotMatch(h.run(`board.el.querySelector("[data-cycle-next]").querySelector(".cycle-ico").innerHTML`),/Cy/);
  h.run(`state.game=${game(0,1)};renderTags();`);
  assert.equal(h.run(label),"Your turn");assert.match(aria("[data-score-for='opp']"),/Bob: 10 points, up next/);
  h.run(`state.game=${game(1,2)};renderTags();`);
  // the opponent showing is the one playing: their tag says so, not "up next"
  assert.match(aria("[data-score-for='opp']"),/Bob: 10 points, their turn\./);
  assert.equal(h.run(`board.el.querySelector("[data-score-for='opp']").querySelector("[data-turn-label]").textContent`),"Their turn");
  // the next player is off screen until the table is turned to them
  h.run(`board.view={opp:2};renderTags();`);assert.match(aria("[data-score-for='opp']"),/Cy: 3 points, up next/);h.run(`board.view={opp:1};`);
  // a server that does not report who is next: the next seat in turn order, until someone goes out
  h.run(`state.game=${game(2,0)};delete state.game.next_up;renderTags();`);
  assert.equal(h.run(label),"Up next");assert.match(aria("[data-score-for='me']"),/up next/);
  h.run(`state.game.ending=true;renderTags();`);assert.doesNotMatch(aria("[data-score-for='me']"),/up next/);
  // the round ends with this turn, or it is a two-player table: nobody is next
  h.run(`state.game=${game(1,null)};board.view={opp:2};renderTags();`);assert.doesNotMatch(aria("[data-score-for='opp']"),/up next/);h.run(`board.view={opp:1};`);
  h.run(`state.names=["Alice","Bob"];state.game=${game(1,0)};state.game.turn_order=[0,1];renderTags();`);
  assert.doesNotMatch(aria("[data-score-for='me']"),/up next/);
});

test('the turn tooltip points up at the opponent on show when the turn is theirs, and down at the cycle button when it is not',()=>{
  const h=harness();
  h.run(`board.el=document.createElement("div");board.view={opp:1};prefs.hideTips=false;presenceState.queue=null;
    state={viewer:0,status:"playing",names:["Alice","Bob","Cy"],game:{phase:"choose",current:1,decision_player:1,final_turn:false,turn_order:[0,1,2],legal:{flip:[],guess:false,arrange:[]}}};
    board.el.querySelector("[data-actionbar]").querySelectorAll=()=>[];
    renderSummary=()=>{};renderModal=()=>{};renderEmotes=()=>{};placeCallout=()=>{};renderChrome();`);
  const callout=()=>h.run(`JSON.stringify([board.el.querySelector(".callout").textContent,board.el.querySelector(".callout").className,board.el.querySelector(".callout").dataset.anchor])`);
  assert.equal(callout(),JSON.stringify(["Bob's turn","callout c-s1 up","turn"]));
  const goto=()=>h.run('board.el.querySelector(".callout").dataset.goto ?? null');
  // pointing up at Bob, who is showing, there is nowhere to go
  h.run('board.el.isConnected=true;renderChrome()');assert.equal(goto(),null);
  h.run('board.view={opp:2};renderChrome()');assert.equal(callout(),JSON.stringify(["Bob's turn","callout c-s1 down","turn"]));
  // pointing down at the cycle button, a tap turns the table to Bob
  assert.equal(goto(),"1");
  assert.equal(h.run(`globalThis.went=[];cycleOpponent=(d)=>went.push(d);board.viewedOpponent=2;board.viewedTurn=state.id+":"+state.round+":"+state.game.turns+":"+state.game.current;goToOpponent(1);JSON.stringify(went)`),JSON.stringify([1]));
  h.run('state.game.final_turn=true;renderChrome()');assert.match(callout(),/Final turn · Bob's turn/);
  // your own turn is still announced beside your hand
  h.run('state.game.final_turn=false;state.game.current=state.game.decision_player=0;renderChrome()');assert.equal(callout(),JSON.stringify(["Your turn","callout c-p1 down",""]));
  assert.equal(goto(),null);
  // at a rule puzzle's table your prompt has a hint under it, the one rule in play, on a line of
  // its own in a light tint of the tooltip's color; PuzzleBot's turn has none, nor has any other table
  // (this harness keeps no children: what the tooltip is given after its words is noted here)
  h.run('board.el.querySelector(".callout").append=function(node){this.line=node;}');
  const hint=(set='')=>h.run(`(()=>{const tip=board.el.querySelector(".callout");tip.line=null;board.signatures.callout=null;${set};renderChrome();return JSON.stringify([tip.textContent,tip.className,tip.line?tip.line.className:null,tip.line?tip.line.textContent:null]);})()`);
  assert.equal(hint(),JSON.stringify(["Your turn","callout c-p1 down",null,null]));
  const told=["callout c-p1 down hinted","callout-hint",'Hint: only "Hold \'em" is in play'];
  assert.equal(hint(`catalog=[{key:"holdem",name:"Hold 'em"}];state.puzzle={kind:"move",rule:"holdem",count:1}`),JSON.stringify(["Your turn",...told]));
  assert.equal(hint('state.game.phase="drawn"'),JSON.stringify(["Place your card or discard it",...told]));
  assert.equal(hint('state.game.phase="choose";state.game.current=state.game.decision_player=1'),JSON.stringify(["Bob's turn","callout c-s1 down",null,null]));
  assert.equal(hint('state.game.current=state.game.decision_player=0;state.puzzle={kind:"daily"}'),JSON.stringify(["Your turn","callout c-p1 down",null,null]));
  // a puzzle dealt for your level has its difficulty in a pill beside your prompt (one with none, a
  // Puzzle Rush's, has none); the pill is in every difficulty's own class
  // (in the difficulty's own color, ringed in white, its name before the prompt)
  assert.equal(hint('state.game.phase="choose";state.puzzle={kind:"move",rule:"holdem",count:1,difficulty:"impossible"}'),
    JSON.stringify(["Impossible • Your turn","callout c-p1 down hinted graded impossible","callout-hint",'Hint: only "Hold \'em" is in play']));
  assert.equal(hint('state.puzzle={kind:"move",rule:"holdem",count:1,difficulty:"easy"}'),
    JSON.stringify(["Easy • Your turn","callout c-p1 down hinted graded easy","callout-hint",'Hint: only "Hold \'em" is in play']));
  assert.equal(hint('state.puzzle={kind:"move",rule:"holdem",count:1}'),JSON.stringify(["Your turn",...told]));
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(css,/\.callout\.graded \{\s*--c: var\(--d\);[^}]*border: var\(--ring\) solid #fff;/);assert.match(css,/\.callout\.graded::after \{[^}]*border-bottom-right-radius: var\(--ring\);/);
  for(const [name,color] of [["easy","p1"],["medium","p8"],["hard","p3"],["expert","p5"],["impossible","p4"]]) assert.match(css,new RegExp(`\\.callout\\.graded\\.${name} \\{\\s*--d: var\\(--${color}\\);`));
  assert.equal(h.run('["easy","medium","hard","expert","impossible","nope",undefined].map((name)=>difficultyPill(name)).join("|")'),
    '<span class="pz-diff easy">Easy</span>|<span class="pz-diff medium">Medium</span>|<span class="pz-diff hard">Hard</span>|<span class="pz-diff expert">Expert</span>|<span class="pz-diff impossible">Impossible</span>||');
  // (tips hidden: a rule puzzle's prompt still shows when it is dealt, for five seconds; then it goes,
  // as any prompt of yours does, until the next puzzle is dealt)
  const hidden=()=>h.run('board.signatures.callout=null;renderChrome();board.el.querySelector(".callout").hidden');
  h.run('state.puzzle={kind:"move",rule:"holdem",count:1};prefs.hideTips=true;board.puzzleTip=null');assert.equal(hidden(),false);
  const fading=()=>h.run('board.el.querySelector(".callout").className.includes("tip-out")');
  h.run('board.puzzleTip.at-=4900');assert.equal(hidden(),false);assert.equal(fading(),false);
  // (then it fades away, shrinking toward its foot, and is gone)
  h.run('board.puzzleTip.at-=200');assert.equal(hidden(),false);assert.equal(fading(),true);
  h.run('board.puzzleTip.at-=400');assert.equal(hidden(),true);
  h.run('state.puzzle={kind:"move",rule:"holdem",count:2}');assert.equal(hidden(),false);
  h.run('board.puzzleTip.at-=6000');assert.equal(hidden(),true);
  // (nor on any other table)
  h.run('state.puzzle=null');assert.equal(hidden(),true);
  h.run('prefs.hideTips=false;state.puzzle={kind:"move",rule:"holdem",count:2}');assert.equal(hidden(),false);assert.equal(fading(),false);
  assert.match(fs.readFileSync(path.join(__dirname,'style.css'),'utf8'),/\.callout\.tip-out \{\s*transform-origin: 50% 100%;\s*animation: tip-out/);
  const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(sheet,/\.callout\.hinted \{\s*flex-direction: column;/);assert.match(sheet,/\.callout-hint \{[^}]*color: color-mix\(in srgb, var\(--c\) 30%, #fff\);/);
});

test('a challenge tells the challenger whether their friend was sent a notification, as the friend\'s settings have it',async()=>{
  const h=harness();
  h.run('globalThis.said=[];toast=(text)=>said.push(text);closeSheet=()=>{};renderSocial=()=>{};session.avatar="dog"');
  for(const [result,words] of [
    [{online:true,notified:false},'Challenge sent to Bo.'],
    [{online:false,notified:true},"Bo isn't on Golf right now: they've been sent a notification."],
    // (no device of theirs has notifications, or challenge notifications, on)
    [{online:false,notified:false},"Bo has challenge notifications off, so they'll only see your challenge the next time they open Golf."],
  ]){
    h.run(`api=async()=>(${JSON.stringify({...result,name:'Bo',challenges:{incoming:[],outgoing:null}})})`);
    await h.run('sendChallenge("bobo","quick")');
    assert.equal(h.run('said.at(-1)'),words);
  }
});

test('a table\'s menu has its actions, How to play and the preferences, and none of the other pages',()=>{
  const h=harness();
  const menu=(table)=>{h.run(`state=${JSON.stringify({id:'t1',name:'Solo table',names:['Me','Golfbot'],viewer:0,status:'playing',round:181,best_of:null,solo:true,game:{phase:'choose'},...table})};page="room";gameMenuSheet()`);return h.nodes.get('sheet').innerHTML;};
  const buttons=(html)=>[...html.matchAll(/<(?:button|a)[^>]*class="btn (c-\w+)"[^>]*>(?:<svg[^]*?<\/svg>|<span[^]*?<\/span>)*\s*([^<]*)</g)].map((m)=>[m[1],m[2].trim()]);
  const solo=menu({});
  assert.match(solo,/Solo table<small class="sheet-sub">Game 181 · Play until you leave<\/small>/);
  // Rules & scores, How to play (a color of its own) and Leave table; then the preferences
  assert.deepEqual(buttons(solo.slice(0,solo.indexOf('<h3>Preferences</h3>'))),[['c-p1','Rules &amp; scores'],['c-p4','How to play'],['c-p2','Leave table']]);
  assert.match(solo,/<\/div>\s*<h3>Preferences<\/h3><div class="menu-list" data-prefs>/);
  for(const gone of [/Match history/,/data-nav="notifications"/,/Patch notes/,/href="privacy"/,/debug-label">Settings/]) assert.doesNotMatch(solo,gone);
  // a table of people has its invite link too, between them
  const friends=menu({solo:false,best_of:3,wins:[0,0],target:2});
  assert.deepEqual(buttons(friends.slice(0,friends.indexOf('<h3>Preferences</h3>'))).map((b)=>b[1]),['Rules &amp; scores','How to play','Copy invite link','Leave table']);
  // a puzzle's table: how that kind of puzzle works, in How to play's place
  const puzzle=menu({puzzle:{kind:'move',rule:'holdem',count:2}});
  assert.deepEqual(buttons(puzzle.slice(0,puzzle.indexOf('<h3>Preferences</h3>'))),[['c-p1','Rules &amp; scores'],['c-p4','How puzzles work'],['c-p1','Skip to another puzzle'],['c-p2','Leave table']]);
  // watching a table: the same, with Stop watching
  const watching=menu({spectator:true});
  assert.deepEqual(buttons(watching.slice(0,watching.indexOf('<h3>Preferences</h3>'))),[['c-p1','Rules &amp; scores'],['c-p4','How to play'],['c-p2','Stop watching']]);
  // (Settings on the home screen keeps every page)
  const home=h.run('page="home";settingsBodyHtml()');
  for(const kept of [/data-nav="rules"[^>]*>[^]*?How to play/,/Match history/,/data-nav="notifications"/,/Patch notes/,/href="privacy"/]) assert.match(home,kept);
  // ...but not the Tutorial: that is on How to Play, under what the cards are worth, to play (again)
  assert.doesNotMatch(home,/data-tutorial-start/);
  h.run('rulesPage()');
  const howTo=h.run('document.title');assert.equal(howTo,'How to Play · Golf');
  assert.match(h.run('tutorialAgainButton()'),/data-tutorial-start>[^]*?Play tutorial<\/button>/);
  h.run('prefs.tutorial=100');
  assert.match(h.run('tutorialAgainButton()'),/data-tutorial-start>[^]*?Replay tutorial<\/button>/);
  h.run('prefs.tutorial=0');
});

test('people playing each other see the move clock: the last 15 seconds on the tag, and always on the wide action bar',()=>{
  const h=harness();
  // (this harness's elements keep no classes: what each is given is noted on it)
  h.run(`board.el=document.createElement("div");board.view={opp:1};
    for(const key of ["[data-score-for='me']","[data-score-for='opp']","[data-clock]"]){const el=board.el.querySelector(key);el.cls={};el.classList={add(){},remove(){},toggle(name,on){el.cls[name]=!!on;}};}
    state={id:"t",round:1,version:9,viewer:0,status:"playing",move_seconds:90,names:["Alice","Bob"],game:{phase:"choose"},clock:null};`);
  const tag=(side)=>h.run(`(()=>{const tag=board.el.querySelector("[data-score-for='${side}']");return JSON.stringify([!!tag.cls["clock-low"],tag.querySelector("[data-turn-label]").innerHTML]);})()`);
  const bar=()=>h.run(`(()=>{const el=board.el.querySelector("[data-clock]");return JSON.stringify([el.querySelector("[data-clock-num]").innerHTML.replace(/<[^>]*>/g,""),!!el.cls.resting,el.attributes["aria-label"]]);})()`);
  const tick=(clock,ago=0)=>h.run(`state.clock=${JSON.stringify(clock)};if(state.clock)clockSeen.set(state.clock,performance.now()-${ago});renderClock()`);
  const left=(n)=>`<span class="clock-left">${n}<span class="lc">s</span> left!</span>`;
  // your move, with time in hand: the band says whose turn it is as ever; the bar counts down
  tick({seats:[0],left:62.4,paused:false});
  assert.equal(tag('me'),JSON.stringify([false,'']));assert.equal(bar(),JSON.stringify(['63',false,'63 seconds left for your move']));
  // (counted from when the state arrived)
  tick({seats:[0],left:62.4,paused:false},20000);assert.equal(JSON.parse(bar())[0],'43');
  // the last 15 seconds: the band counts them down, flashing
  tick({seats:[0],left:14.2,paused:false});
  assert.equal(tag('me'),JSON.stringify([true,left(15)]));assert.equal(JSON.parse(tag('opp'))[0],false);assert.equal(JSON.parse(bar())[0],'15');
  tick({seats:[0],left:14.2,paused:false},11000);assert.equal(tag('me'),JSON.stringify([true,left(4)]));
  tick({seats:[0],left:14.2,paused:false},60000);assert.equal(tag('me'),JSON.stringify([true,left(0)]));
  // the other player's move: their band at the end of it; your clock stands full, and faint
  tick({seats:[1],left:9.01,paused:false});
  assert.equal(JSON.parse(tag('me'))[0],false);assert.equal(tag('opp'),JSON.stringify([true,left(10)]));
  assert.equal(bar(),JSON.stringify(['90',true,'90 seconds for each move']));
  // (opening flips: everyone with cards to turn up)
  tick({seats:[0,1],left:5,paused:false});assert.deepEqual([JSON.parse(tag('me'))[0],JSON.parse(tag('opp'))[0]],[true,true]);
  // a void offer waiting: the clock stands still
  tick({seats:[0],left:30,paused:true},25000);assert.equal(JSON.parse(bar())[0],'30');
  // nobody waiting on anyone, or the game over: no clock
  tick(null);assert.deepEqual([JSON.parse(tag('me'))[0],JSON.parse(tag('opp'))[0],JSON.parse(bar())[0]],[false,false,'90']);
  h.run('state.status="round_over"');tick({seats:[0],left:5,paused:false});assert.equal(JSON.parse(tag('me'))[0],false);h.run('state.status="playing"');
  // a spectator's bottom seat is someone else's: its band counts down, the bar's clock is nobody's
  h.run('state.spectator=true');tick({seats:[0],left:5,paused:false});assert.equal(JSON.parse(tag('me'))[0],true);assert.equal(JSON.parse(bar())[1],true);h.run('state.spectator=false');
  // a move made for you is said once, as it lands (not to the other player, nor on a later state)
  h.run('globalThis.said=[];toast=(text)=>said.push(text)');
  const told=(set)=>h.run(`${set};tellForced();JSON.stringify(said)`);
  assert.equal(told('state.forced=null'),'[]');
  assert.equal(told('state.forced={seats:[1],version:9}'),'[]');
  assert.equal(told('state.forced={seats:[0],version:8}'),'[]');
  assert.equal(told('state.version=10;state.forced={seats:[0],version:10}'),JSON.stringify(['Out of time: your move was made for you']));
  assert.equal(told('1'),JSON.stringify(['Out of time: your move was made for you']));
  assert.equal(JSON.parse(told('state.version=12;state.forced={seats:[0],version:12}')).length,2);
  // the action bar is headed by the clock, a line under it, only where moves are timed
  h.run(`prefs.hideTips=false;presenceState.queue=null;state.game={phase:"choose",current:0,decision_player:0,final_turn:false,turn_order:[0,1],legal:{flip:[],guess:false,arrange:[]}};
    board.el.querySelector("[data-actionbar]").querySelectorAll=()=>[];renderSummary=()=>{};renderModal=()=>{};renderEmotes=()=>{};placeCallout=()=>{};renderChrome();`);
  const drawn=()=>h.run('board.el.querySelector("[data-actionbar]").innerHTML');
  assert.match(drawn(),/^<div class="act-clock" data-clock role="timer"><span class="clock-num" data-clock-num><\/span><span class="clock-unit">left<\/span><\/div><hr class="act-rule"><button type="button" class="act" data-action="flip"/);
  h.run('state.move_seconds=null;renderChrome()');assert.match(drawn(),/^<button type="button" class="act" data-action="flip"/);
  h.run('state.move_seconds=90;state.spectator=true;renderChrome()');assert.doesNotMatch(drawn(),/data-clock/);
  const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(sheet,/\.clock-low > \.turn-label \{[^}]*color: #fff;[^}]*animation: clock-flash 1s steps\(1, end\) infinite;/);
  assert.match(sheet,/\.turn-label \.lc \{\s*text-transform: none;/);
  assert.match(sheet,/\.act-clock\.resting \{\s*opacity: 0\.35;/);assert.match(sheet,/\.act-rule \{[^}]*border-top: 0\.3rem solid/);
  assert.match(sheet,/prefers-reduced-motion: reduce\) \{[^@]*\.clock-low > \.turn-label \{\s*animation: none;/);
});

test('a reaction from a player who is off screen is a tooltip by the cycle button with their avatar and name in their color',()=>{
  const h=harness();
  h.run(`board.el=document.createElement("div");board.view={opp:1};state={viewer:0,status:"playing",names:["Alice","Bob","Cy <b>"],avatars:["dog","dog","dog"],game:{}};
    opponentEmotesMuted=false;activeEmotes={1:{id:"shocked",sequence:1,ends:Date.now()+4000},2:{id:"laughing",sequence:1,ends:Date.now()+4000}};renderEmotes();`);
  const others=h.run(`board.el.querySelector("[data-emote-others]").innerHTML`),beside=h.run(`board.el.querySelector("[data-emote-layer]").innerHTML`);
  assert.match(others,/class="player-emote other c-s2" data-emote-player="2"/);
  assert.match(others,/class="emote-who"><svg[^>]*class="ico"[\s\S]*<b>Cy &lt;b&gt;<\/b>/);assert.match(others,/emotes\/laughing\.png/);assert.doesNotMatch(others,/shocked/);
  // the opponent showing still reacts beside their own cards, with no label
  assert.match(beside,/class="player-emote them" data-emote-player="1"/);assert.doesNotMatch(beside,/emote-who|laughing/);
  h.run('opponentEmotesMuted=true;board.signatures={};renderEmotes();');
  assert.equal(h.run(`board.el.querySelector("[data-emote-others]").innerHTML`),'');
  // on the results, everyone's reaction sits above their own tile and nowhere else
  h.run(`opponentEmotesMuted=false;activeEmotes[0]={id:"nervous",sequence:1,ends:Date.now()+4000};
    globalThis.tiles=[0,1,2].map(p=>({dataset:{tileEmote:String(p)},innerHTML:""}));board.el.querySelectorAll=()=>tiles;renderEmotes();`);
  assert.match(h.run('tiles[0].innerHTML'),/class="player-emote tile" data-emote-player="0".*nervous\.png/);
  assert.match(h.run('tiles[1].innerHTML'),/shocked\.png/);assert.match(h.run('tiles[2].innerHTML'),/laughing\.png/);assert.doesNotMatch(h.run('tiles[2].innerHTML'),/emote-who/);
  assert.equal(h.run(`board.el.querySelector("[data-emote-others]").innerHTML`),'');assert.equal(h.run(`board.el.querySelector("[data-emote-layer]").innerHTML`),'');
});

test('controller bumpers take the cursor along with the avatar they choose when it rests on the wheel',()=>{
  const h=harness();
  h.run(`const item=(id,checked)=>({tagName:"BUTTON",id:"",dataset:{avatar:id},isConnected:true,attrs:{"aria-checked":String(checked)},
      matches:s=>s===".avatar",closest:()=>null,getAttribute(k){return this.attrs[k]??null;},setAttribute(k,v){this.attrs[k]=v;}});
    globalThis.wheelItems=[item("dog",true),item("frog",false),item("cat",false)];
    wheelItems.forEach((el,i)=>{el.previousElementSibling=wheelItems[i-1]||null;el.nextElementSibling=wheelItems[i+1]||null;});
    root.querySelector=sel=>sel.includes("aria-checked")?wheelItems.find(el=>el.attrs["aria-checked"]==="true"):null;
    root.querySelectorAll=()=>wheelItems;saveAvatar=()=>{};centerAvatar=()=>{};
    page="solo";PAD.scope={querySelectorAll:()=>[]};PAD.focus=wheelItems[0];padPress("rb");`);
  assert.equal(h.run('PAD.focus.dataset.avatar'),'frog');assert.equal(h.run('wheelItems[1].attrs["aria-checked"]'),'true');
  h.run('padPress("lb")');assert.equal(h.run('PAD.focus.dataset.avatar'),'dog');
  // at the end of the wheel nothing moves
  h.run('padPress("lb")');assert.equal(h.run('PAD.focus.dataset.avatar'),'dog');
  // from anywhere else the choice changes and the cursor stays where it is
  h.run(`globalThis.elsewhere={tagName:"BUTTON",dataset:{},matches:()=>false,closest:()=>null,getAttribute:()=>null};PAD.focus=elsewhere;padPress("rb");`);
  assert.equal(h.run('wheelItems[1].attrs["aria-checked"]'),'true');assert.equal(h.run('PAD.focus===elsewhere'),true);
});

test('Settings ends with the credit note and a link to the Figma designs',()=>{
  const h=harness();h.run('settingsSheet()');
  const html=h.nodes.get('sheet').innerHTML;
  assert.match(html,/This website has been programmed by Claude Fable 5\.2\. Front-end design was handmade in <a href="https:\/\/www\.figma\.com\/design\/OtrBljPuG5YggsJYThYGpq\/Golf\?node-id=114-91&amp;t=EDkY7LXjEWflPbP6-0" target="_blank" rel="noopener">Figma<svg[^>]*>.*?<\/svg><\/a> by Spencer\.<\/p>\s*<\/section>$/s);
});

test('an open rules sheet is redrawn in place by a table update, not closed or slid in again',()=>{
  const h=harness();matchRulesFixture(h);
  // each redraw makes a new panel, as the browser does
  h.run(`globalThis.panels=[];sheetRoot.querySelector=()=>{const made={scrollTop:0,added:[],classList:{add(name){made.added.push(name);}}};panels.push(made);return made;};
    Object.defineProperty(sheetRoot,"innerHTML",{set(html){this.html=html;const made={scrollTop:0,added:[],classList:{add(name){made.added.push(name);}}};panels.push(made);sheetRoot.querySelector=()=>made;},get(){return this.html;}});
    openRulesSheet(0);panels.at(-1).scrollTop=140;state.game.effect_totals=[7,3];closeSheetIfStale();`);
  assert.equal(h.run('sheetRoot.hidden'),false);assert.match(h.run('sheetRoot.innerHTML'),/7 pts/);
  assert.equal(h.run('panels.length'),2);assert.equal(h.run('panels.at(-1).scrollTop'),140);assert.deepEqual([...h.run('panels.at(-1).added')],['settled']);
  // other sheets (stats, menus) are left alone
  h.run('openSheet("<section class=\\"sheet\\">menu</section>");closeSheetIfStale();');
  assert.equal(h.run('sheetRoot.innerHTML'),'<section class="sheet">menu</section>');
});

test('a rules sheet is drawn again in place once it has risen, so nothing the rise left unpainted stays unseen',()=>{
  const h=harness();matchRulesFixture(h);
  const waiting=[];h.context.setTimeout=(run,ms)=>{waiting.push([run,ms]);return waiting.length;};
  h.run(`globalThis.panels=[];const panel=()=>{const made={scrollTop:0,isConnected:true,added:[],removed:[],classList:{add(name){made.added.push(name);},remove(name){made.removed.push(name);}}};panels.push(made);return made;};
    sheetRoot.querySelector=()=>null;sheetRoot.querySelectorAll=()=>[];
    Object.defineProperty(sheetRoot,"innerHTML",{set(html){this.html=html;if(panels.length) panels.at(-1).isConnected=false;const made=panel();sheetRoot.querySelector=()=>made;},get(){return this.html;}});
    openRulesSheet(0);panels.at(-1).scrollTop=90;`);
  // (the sheet opens as ever: sliding in, its stickers held still)
  assert.equal(h.run('panels.length'),1);assert.deepEqual([...h.run('panels[0].added')],['entering']);
  const risen=waiting.filter(([,ms])=>ms===h.run('SHEET_RISE_MS')+60);assert.equal(risen.length,1);
  // once it has risen: a new panel, where the old one was scrolled to, and no second slide-in
  risen[0][0]();
  assert.equal(h.run('panels.length'),2);assert.equal(h.run('panels[1].scrollTop'),90);assert.deepEqual([...h.run('panels[1].added')],['settled']);
  // (not again after that; and not when it was closed, or another sheet opened, before it had risen)
  assert.equal(waiting.filter(([,ms])=>ms===h.run('SHEET_RISE_MS')+60).length,1);
  h.run('openRulesSheet(0);closeSheet()');const closed=h.run('panels.length');
  waiting.filter(([,ms])=>ms===h.run('SHEET_RISE_MS')+60).at(-1)[0]();assert.equal(h.run('panels.length'),closed);
  h.run('openRulesSheet(0);openSheet("<section class=\\"sheet\\">menu</section>")');const before=h.run('panels.length');
  waiting.filter(([,ms])=>ms===h.run('SHEET_RISE_MS')+60).at(-1)[0]();assert.equal(h.run('panels.length'),before);assert.equal(h.run('sheetRoot.innerHTML'),'<section class="sheet">menu</section>');
  // the lobby's rules sheet does the same, keeping its place and the examples open
  h.run('closeSheet();chipMatch={name:"Friday Golf",rules:{royal_pairs:true},house_rules:false};openLobbyRules();panels.at(-1).scrollTop=40');
  const lobby=h.run('panels.length');waiting.filter(([,ms])=>ms===h.run('SHEET_RISE_MS')+60).at(-1)[0]();
  assert.equal(h.run('panels.length'),lobby+1);assert.equal(h.run('panels.at(-1).scrollTop'),40);assert.ok([...h.run('panels.at(-1).added')].includes('settled'));
  assert.equal(h.run('"lobbyRules" in sheetRoot.dataset'),true);
  // (redrawn, it does not ask to be redrawn again)
  assert.equal(waiting.filter(([,ms])=>ms===h.run('SHEET_RISE_MS')+60).length,4);
  assert.equal(h.run('panels.at(-1).added.filter((name)=>name==="settled").length'),1);assert.ok([...h.run('panels.at(-1).removed')].includes('entering'));
});

test('the player popup lists that player\'s points for each finished game of a series and their sum',()=>{
  const h=harness();
  h.run('state={best_of:5,names:["Alice","Bob"],history:[{round:1,scores:[4,12],winner:0},{round:2,scores:[9,-3],winner:1}]}');
  const bob=h.run('seriesTally(1)');
  assert.match(bob,/Game 1<\/span><b>12 pts/);assert.match(bob,/Game 2<\/span><b>-3 pts/);
  // a best-of series counts wins; only a total-points series adds the points up
  assert.match(bob,/Wins<\/span><b>1 win</);assert.doesNotMatch(bob,/Total/);
  h.run('state.series_mode="points"');
  assert.match(h.run('seriesTally(1)'),/Total<\/span><b>9 pts/);
  assert.match(h.run('seriesTally(0)'),/Wins<\/span><b>1 win</);assert.match(h.run('seriesTally(0)'),/Total<\/span><b>13 pts/);
  // whose sheet has the whole table's games, every player side by side: your own; and, watching, anyone's
  h.run('state.viewer=0;state.id="t1";state.avatars=["fork","cat"]');
  assert.deepEqual([h.run('wholeTable(0)'),h.run('wholeTable(1)')],[true,false]);
  h.run('state.spectator=true');
  assert.deepEqual([h.run('wholeTable(0)'),h.run('wholeTable(1)')],[true,true]);
  const watched=h.run('seriesTally(1,wholeTable(1))');
  assert.doesNotMatch(watched,/data-series-tally/);
  for(const name of ['Alice','Bob']) assert.match(watched,new RegExp(name));
  assert.equal(watched.replace(/ style="[^"]*"/g,''),h.run('seriesTally(0,true)').replace(/ style="[^"]*"/g,'').replace('data-rules-player="0"','data-rules-player="1"'));
  h.run('state.spectator=false');
  h.run('state.history=[]');
  assert.match(h.run('seriesTally(1)'),/No games finished yet/);assert.match(h.run('seriesTally(1)'),/Wins<\/span><b>0 wins/);assert.match(h.run('seriesTally(1)'),/Total<\/span><b>0 pts/);
  // a single game has no tally, only what is being played
  h.run('state.best_of=1');assert.match(h.run('seriesTally(1)'),/Game 1 of 1<\/h3><div class="meta"><span class="pill">Single game<\/span>/);assert.doesNotMatch(h.run('seriesTally(1)'),/data-series-tally/);
  // a series says how it is decided, how long it runs, which game this is and its rules
  h.run('state.best_of=5;state.series_mode="wins";state.house_rules=true;state.status="playing";state.history=[]');
  assert.doesNotMatch(h.run('seriesTally(1)'),/class="pill">Game \d/);
  for(const text of ['<h3>Game 1 of 5</h3>','Best of','5 games · first to 3','House rules']) assert.match(h.run('seriesTally(1)'),new RegExp(text));
  h.run('state.best_of=null;state.house_rules=false;state.rules={v2:true,poison:true,king_queen:false}');
  for(const text of ['<h3>Game 1</h3>','Play until you leave','No set length','2 rules in play']) assert.match(h.run('seriesTally(1)'),new RegExp(text));
});

test('rows on the board open that player (the combined Guest row opens nothing), and times read as seconds',()=>{
  const h=harness();
  const html=h.run(`leaderboardBody("pvp",${JSON.stringify({pvp:[{id:'account:1',label:'@alice',mmr:1100,wins:1,draws:0,losses:0,win_rate:1},{id:'guests',label:'Guest',mmr:1000,wins:0,draws:0,losses:1,win_rate:0}]})})`);
  assert.match(html,/<button type="button" data-stats-player="account:1"/);assert.doesNotMatch(html,/data-stats-player="guests"/);
  assert.equal(h.run('statSeconds(8.42)'),'8.4 s');assert.equal(h.run('statSeconds(72)'),'1 min 12 s');assert.equal(h.run('statSeconds(null)'),'—');
  // a guest's own page is the browser's profile the server names, not their display name
  h.run('session={username:"Sam",player_id:"browser:abc"}');assert.equal(h.run('myPlayerId()'),'browser:abc');
  assert.equal(h.run('emoteNames.ofc'),'Ofc!');assert.ok(h.run('TEXT_EMOTES.includes("ofc")'));
});

test('a name tag at the table opens that player\'s profile in a sheet of their color, loading their profile and how they compare',()=>{
  const h=harness();const before=h.requests.length;
  h.run('state={id:"t",viewer:0,best_of:5,names:["Alice","Bob"],player_ids:["account:42","browser:abc"],seats:[1,2],history:[]};playerStatsSheet(1)');
  const html=h.nodes.get('sheet').innerHTML;
  assert.match(html,/class="sheet c-s1 profile-sheet"|class="sheet c-p2 profile-sheet"|class="sheet [a-z0-9-]+ profile-sheet"/);assert.match(html,/data-profile-sheet="browser:abc"/);
  assert.doesNotMatch(html,/Leaderboard|Advanced stats|Full stats|View stats/);
  const urls=h.requests.slice(before).map(r=>r.url);
  // (and the all-time records, the first time, to mark the ones they hold)
  assert.equal(urls.filter((url)=>!url.endsWith('/api/leaderboards')).length,2);assert.ok(urls.includes('/golf/api/profile?player=browser%3Aabc'));assert.ok(urls.some((url)=>url.startsWith('/golf/api/stats?player=browser%3Aabc')));
  // (a seat with no player id has only the table's own tally)
  const count=h.requests.length;h.run('state.player_ids=[null,null];playerStatsSheet(1)');
  assert.equal(h.requests.length,count);assert.match(h.nodes.get('sheet').innerHTML,/class="sheet [a-z0-9-]+ profile-sheet"/);
});
test('a profile shows who the player is, their numbers, how they compare with you, their bests with yours under them, and their flags',()=>{
  const h=harness();
  h.run('session.account={id:"me",unique_name:"spence"};session.avatar="dog"');
  const profile={id:'account:42',label:'Nathan',unique_name:'nathan',avatar:'dog',status:'offline',last_seen:Date.now()/1000-180,friend:'none',self:false,mmr:1320,provisional:false,pvp_streak:5,solo_streak:8,seconds_played:187200,
    last_split:{number:1,mmr:1240,rank:2,provisional:false},personal:{highest_mmr:{mmr:1320,at:1},pvp_streak:{streak:5,at:2}},mine:{highest_mmr:{mmr:1210,at:3}}};
  const side=(label,unique,rounds)=>({profile:{id:label,label,unique_name:unique},overall:{rounds,round_win_rate:0.563,average_turns:11.3},ratings:{series:{rating:1146,rd:132,provisional:true}}});
  const html=h.run(`profileHtml(${JSON.stringify(profile)},${JSON.stringify({player:side('Nathan','nathan',668),comparison:side('You','spence',398)})})`);
  assert.match(html,/class="profile-name">Nathan<small>1,?320<\/small>/);assert.match(html,/@nathan · active 3m ago/);
  assert.match(html,/data-profile-friend="nathan"[^]*?Add friend/);
  for(const text of ['Current MMR','Last Split','Solo Streak','PvP Streak','Puzzle Level','Time Played','Compare Players','Other Player','@nathan','@spence','Games played','Avg turns per game']) assert.match(html,new RegExp(text));
  // (how they finished the last Ranked split; a profile without one has no such row)
  assert.match(html,/Last Split<\/strong><\/div><b class="rate">1,240<small>MMR<\/small>/);
  assert.doesNotMatch(h.run('profileNumbersHtml({mmr:1000})'),/Last Split/);
  // a streak is on one line: its best beside a flame, then the run on now (its flame out at none)
  const numbers=h.run('profileNumbersHtml({mmr:1000,solo_streak:8,current_solo_streak:3,pvp_streak:5,current_pvp_streak:0,flags:["a","b"]})');
  assert.match(numbers,/<strong>Solo Streak<\/strong><\/div><b class="rate streak-flames" role="img" aria-label="Best 8, now 3"><svg[^]*?<span class="streak-num">8<\/span><span class="streak-now hot">now <svg/);
  assert.match(numbers,/aria-label="Best 5, now 0">[^]*?<span class="streak-now">now /);
  // (and how many flags they have completed, of all there are)
  assert.match(numbers,new RegExp(`<strong>Flags</strong></div><b class="rate">2<small>/ ${h.run('FLAGS.length')}</small>`));
  assert.doesNotMatch(h.run('profileNumbersHtml({mmr:1000})'),/<strong>Flags/);
  // a friend can be challenged from their page (between Friends and their numbers); nobody else, and not over a table
  const friendly=h.run(`profileHtml(${JSON.stringify({...profile,friend:'friend'})},null)`);
  assert.match(friendly,/<span>Friends<\/span>[^]*?<\/button><button type="button" class="btn small c-p4 profile-friend profile-challenge" data-challenge="nathan" data-challenge-name="Nathan">[^]*?<span>Challenge<\/span>[^]*?<\/button><div class="list leader-list profile-rows">/);
  assert.doesNotMatch(html,/data-challenge=/);
  assert.doesNotMatch(h.run(`profileHtml(${JSON.stringify({...profile,friend:'friend'})},null,{sheet:true})`),/data-challenge=/);
  // what to play is picked next: Puzzle Rush only while it is out
  h.run('raceWin={open:false};challengeSheet("nathan","Nathan")');
  assert.match(h.nodes.get('sheet').innerHTML,/Challenge Nathan[^]*data-challenge-send="quick" data-challenge-to="nathan"[^]*data-challenge-send="ranked"/);
  assert.doesNotMatch(h.nodes.get('sheet').innerHTML,/data-challenge-send="race"/);
  h.run('raceWin={open:true};challengeSheet("nathan","Nathan")');
  assert.match(h.nodes.get('sheet').innerHTML,/data-challenge-send="race"/);
  // a challenge to answer, and one of your own waiting on a friend
  assert.match(h.run('challengePillHtml({id:"c1",mode:"ranked",from:"Nathan",challenge:true})'),/Challenge![^]*Nathan · Ranked[^]*data-challenge-reply="decline" data-challenge-id="c1"[^]*data-challenge-reply="accept" data-challenge-id="c1"/);
  assert.match(h.run('challengePillHtml({id:"sent:c1",mode:"quick",to:"Nathan",sent:true})'),/Challenge sent[^]*Waiting for Nathan[^]*data-challenge-cancel/);
  assert.match(html,/aria-label="Their Records"/);assert.match(html,/Your best/);
  assert.match(html,/aria-label="Their Flags"/);
  // only the flags they have completed are shown, in their own color (none yet: a line says so)
  assert.doesNotMatch(html,/Adult swim/);assert.match(html,/hasn(&#39;|')t completed any flags yet/);
  const done=h.run(`profileHtml(${JSON.stringify({...profile,flags:["Let's go gambling!"]})},null,{accent:'c-s3'})`);
  assert.match(done,/class="panel c-s3 earned record-card flag-card"[^]*?Let(&#39;|')s go gambling!/);assert.doesNotMatch(done,/Adult swim|hourglass|flag-art/);
  // your own (over the table, from your name tag): also every flag you have still to complete, each with how
  // far along you are, nearest first, down to the ones not started; nobody else's
  h.run(`myFlags.progress={"Black out!":80,"Here we go...":60,"Adult swim":0,"Let's go gambling!":100};myFlags.share={"Black out!":3}`);
  const mine=h.run(`profileHtml(${JSON.stringify({...profile,self:true,flags:["Let's go gambling!"]})},null,{accent:'c-s3',sheet:true})`);
  assert.match(mine,/aria-label="Your Flags"[^]*?class="panel c-s3 earned record-card flag-card"[^]*?gambling![^]*?aria-label="Flags In Progress"/);
  // (in the order they are read: across the two columns, by each card's place)
  const underway=[...mine.slice(mine.indexOf('aria-label="Flags In Progress"')).matchAll(/data-at="(\d+)" class="record-slot[^>]*>[^]*?<h3>([^<]+)<\/h3>/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(card=>card[2]);
  assert.ok(underway.indexOf('Black out!')>=0&&underway.indexOf('Black out!')<underway.indexOf('Here we go...'));
  assert.equal((mine.match(/class="panel c-fw record-card flag-card"/g)||[]).length,h.run('FLAGS.length')-1);assert.doesNotMatch(mine,/flag-art|flag-kind/);
  assert.ok(underway.indexOf('Here we go...')<underway.indexOf('Adult swim'));assert.equal((mine.match(/gambling!/g)||[]).length,1);
  assert.match(mine,/<span class="flag-pct">[^]*?<\/span><\/span><h3>Black out!<\/h3>[^]*?>3% of players</);
  assert.doesNotMatch(h.run(`profileHtml(${JSON.stringify({...profile,flags:["Let's go gambling!"]})},null,{sheet:true})`),/Flags In Progress|Black out!/);
  // (with none completed yet, yours says so and still lists them; with every one completed, no heading)
  assert.match(h.run(`profileHtml(${JSON.stringify({...profile,self:true,flags:[]})},null,{sheet:true})`),/You haven(&#39;|')t completed any flags yet\.[^]*?Flags In Progress[^]*?Black out!/);
  h.run('myFlags.progress={};myFlags.share={}');
  const fresh=h.run(`profileHtml(${JSON.stringify({...profile,self:true,flags:[]})},null,{sheet:true})`);
  assert.equal((fresh.match(/class="panel c-fw record-card flag-card"/g)||[]).length,h.run('FLAGS.length'));assert.equal((fresh.match(/<span class="flag-pct">/g)||[]).length,h.run('FLAGS.length'));
  assert.doesNotMatch(h.run(`profileHtml({...${JSON.stringify({...profile,self:true})},flags:FLAGS.map((flag)=>flag.name)},null,{sheet:true})`),/Flags In Progress/);
  // over the table: only the all-time records they hold (none: no section), and their full stats on request
  const sheet=(extra,opts)=>h.run(`profileHtml(${JSON.stringify({...profile,...extra})},${JSON.stringify({player:side('Nathan','nathan',668)})},${JSON.stringify({sheet:true,...opts})})`);
  const none=sheet({records:{}},{});
  assert.doesNotMatch(none,/Their Records|Their All Time Records/);assert.match(none,/data-profile-stats>[^]*?Show stats/);assert.doesNotMatch(none,/Hide stats|Every game Nathan has played/);
  // (every best of their own is under the stats button, there without opening anything, with yours under them)
  assert.match(none,/data-profile-stats>[^]*?Show stats<\/button><\/div>[^]*?aria-label="Their Personal Records"[^]*?Highest MMR[^]*?Your best/);
  // the two players to compare are always there to pick; the table of their numbers opens on request
  assert.match(none,/aria-label="Compare Players"[^]*?<div class="profile-versus">[^]*?data-profile-opponent[^]*?<\/div><button type="button" class="btn small c-p1" data-profile-compare aria-expanded="false">[^]*?Show comparison<\/button>/);
  assert.doesNotMatch(none,/class="panel c-fw profile-compare"|Hide comparison/);
  const compared=sheet({records:{}},{compareOpen:true});
  assert.match(compared,/<div class="profile-versus">[^]*?<section class="panel c-fw profile-compare">[^]*?Avg points per game[^]*?<\/section><button type="button" class="btn small c-p1" data-profile-compare aria-expanded="true">[^]*?Hide comparison<\/button>/);
  assert.doesNotMatch(compared,/Show comparison/);
  const holds=sheet({records:{lowest:{id:'account:42',label:'Nathan',points:-12,at:5}}},{statsOpen:true});
  assert.match(holds,/aria-label="Their All Time Records"/);assert.match(holds,/Lowest score/);assert.doesNotMatch(holds,/data-stats-player/);
  // (opened: the table, then every best of their own, with yours under them as on their page)
  assert.match(holds,/Every game Nathan has played[^]*?data-profile-stats>[^]*?Hide stats<\/button><\/div>[^]*?aria-label="Their Personal Records"[^]*?Highest MMR[^]*?Your best/);
  // every record on the Records tab has a best of one's own
  const all=h.run(`personalRecordsHtml(${JSON.stringify({id:'account:42',least_modifier:{name:'Hold \'em',rate:0.25,active:5,games:20},comeback_modifier:{name:'Suited rows',wins:3},vs_cpu:{player_points:90,bot_points:120,games:12},luck:{first:13,games:20,rate:0.65},gospel:{count:2},spectacle:{count:4,at:5},upset:{gap:140,opponent:'Bo',ratings:[1100,1240],at:6},recruit:{at:Date.now()/1000-3*86400}})})`);
  for(const text of ['Rarest rule','in play in 5 of 20 games it was on','Comeback rule','Suited rows','Vs. the CPU','Ahead of Golfbot: 90 pts to its 120 over 12 solo games','Went first','13 of 20 games','Players invited','Biggest crowd','Biggest upset','Beat Bo, 1,?100 to 1,?240 on rating','Joined','days ago']) assert.match(all,new RegExp(text),text);
  // (their page keeps every best of theirs, and has no such button)
  assert.doesNotMatch(html,/data-profile-stats|All Time Records|data-profile-compare/);
  // (and its comparison is all there, with no button to open it)
  assert.match(html,/<div class="profile-versus">[^]*?<section class="panel c-fw profile-compare">/);
  // friends already: no button to press
  assert.match(h.run(`profileHtml(${JSON.stringify({...profile,friend:'friend'})},null)`),/disabled>[^]*?Friends/);
});
test('void action posts corrected lobby endpoint and reply payload',async()=>{
  const h=harness();h.run('state={id:"room"};session.room_id="room";accept=next=>{};');
  const click=h.listeners.click.at(-1);
  function event(dataset) { const button={disabled:false,dataset,matches:()=>false,classList:{contains:()=>false}};return {target:{closest:()=>button}}; }
  await click(event({voidOffer:''}));assert.equal(h.requests[0].url,'/golf/api/lobbies/room/void-offer');
  await click(event({voidReply:'accept'}));assert.equal(h.requests[1].url,'/golf/api/lobbies/room/void-reply');assert.deepEqual(JSON.parse(h.requests[1].options.body),{accept:true});
});

test('a signed-in player leaves an unfinished Practice game without a popup',async()=>{
  const h=harness();h.context.confirm=()=>{throw Error('Native popup used');};
  h.run('session.account={id:1,unique_name:"me"};session.room_id="room";state={id:"room",practice:true,game:{phase:"choose"}}');
  assert.equal(await h.run('abandonExisting()'),true);
  assert.equal(h.nodes.get('leave-dialog')?.open,undefined);
  assert.equal(h.requests[0].url,'/golf/api/lobbies/room/leave');
});

test('a rule\'s explanation is one short paragraph; its sub rules are told by their stickers, and a hover has both',()=>{
  const h=harness();
  const card=h.run('ruleHelpCard({key:"angel_numbers",name:"Angel numbers",description:"Earns its number. Kept if the row breaks."})');
  assert.match(card,/<\/strong><p>Earns its number\. Kept if the row breaks\.<\/p>/);assert.doesNotMatch(card,/<ul|<li/);
  // (what each number does is on its sticker, not in the paragraph)
  assert.match(card,/666: opponents ×6/);assert.match(card,/999: your score ÷9/);
  assert.equal(h.run('ruleHoverText({key:"king_queen",description:"A King and a Queen in one column."})'),'A King and a Queen in one column. Same color: 5 pts. Different colors: 15 pts.');
  assert.equal(h.run('ruleHoverText({key:"v10",description:"Final score ÷5."})'),'Final score ÷5.');
});

test('rule eyes sit on the right of the card, outside description copy',()=>{
  const h=harness();const html=h.run('ruleHelpCard({key:"king_queen",name:"K-Q",description:"Description"})');
  const copy=html.indexOf('class="rule-help-copy"'),eye=html.indexOf('class="rule-eye"');
  assert.ok(copy>=0&&eye>copy);
  // the eye follows the copy's closing tag, so it is not inside the description
  assert.ok(html.slice(copy,eye).includes('class="rule-example"'));
  // it says what it does under it, and pulses a little until it is opened
  assert.match(html,/<button type="button" class="rule-eye" data-rule-example="king_queen" aria-expanded="false" aria-controls="example-king_queen" aria-label="Show examples for K-Q"><svg[^]*?<\/svg><span class="rule-eye-label" aria-hidden="true">View<\/span><\/button>/);
  const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(sheet,/\.rule-eye:not\(\.c-p3\) > \.ico \{ animation: eye-pulse 1\.2s ease-in-out infinite alternate; \}/);
  assert.match(sheet,/prefers-reduced-motion: reduce\) \{ \.rule-eye > \.ico \{ animation: none !important; \} \}/);
});

test('examples reuse game card markup and front/back flip structure',()=>{
  const h=harness();const html=h.run('exampleHand(["QH",null,"KS",null,null,null])');
  assert.match(html,/example-card is-face/);
  assert.match(html,/class="card-flip"/);
  assert.match(html,/face front red/);
  assert.match(html,/face back/);
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.doesNotMatch(css,/example-card[^}]*background-image:\s*none/);
  assert.doesNotMatch(css,/example-card[^}]*repeating-linear-gradient/);
});

test('streak count is an explicit badge beside flame, including zero',()=>{
  const h=harness();h.run('board.el=document.createElement("div");board.view={opp:1};state={viewer:0,names:["Alice","Bot"],practice:true,streak:{current:0,best:0,draws:0},connected:[true,true],rules:{},game:{phase:"turn",effect_totals:[0,0],scores:[0,0],effects:[[],[]],players:[[],[]],turn_order:[0,1],modifier_counts:[0,0],draw_count:20}};renderTags()');
  assert.match(h.run('board.el.querySelector("[data-practice-streak]").innerHTML'),/class="digits streak-count" data-count="0"/);
});

test('successful sign-in saves and leaves without asking a second time',async()=>{
  const h=harness();h.run('session.room_id="room";state={id:"room",practice:true,game:{phase:"choose"}};leaveAfterSignIn="room";session.account={id:"42",unique_name:"alice"};home=()=>{};toast=()=>{};');
  assert.equal(await h.run('finishPracticeSignIn()'),true);
  assert.equal(h.requests[0].url,'/golf/api/lobbies/room/leave');
  assert.equal(h.run('session.room_id'),null);
  assert.equal(h.run('leaveAfterSignIn'),null);
});

test('returning to play cancels the sign-in exit detour',async()=>{
  const h=harness();h.run('session.room_id="room";leaveAfterSignIn="room";resume=()=>{};');
  await h.run('navigate("resume")');
  assert.equal(h.run('leaveAfterSignIn'),null);
});

test('stale sign-in finish cannot clear a replacement table',async()=>{
  const h=harness();h.run('session.account={id:"42",unique_name:"alice"};leaveAfterSignIn="old";session.room_id="new";state={id:"new"};home=()=>{globalThis.wentHome=true;};');
  assert.equal(await h.run('finishPracticeSignIn()'),true);
  assert.equal(h.context.wentHome,undefined);
  assert.equal(h.run('session.room_id'),'new');
  assert.equal(h.requests.length,0);
});

test('table replacement during saved-practice exit keeps the new table',async()=>{
  const h=harness();h.run('session.account={id:"42",unique_name:"alice"};leaveAfterSignIn="old";session.room_id="old";state={id:"old",practice:true};home=()=>{globalThis.wentHome=true;};');
  h.context.fetch=async()=>{h.run('tableEpoch++;session.room_id="new";state={id:"new"};');return {ok:true,json:async()=>({left:true})};};
  assert.equal(await h.run('finishPracticeSignIn()'),true);
  assert.equal(h.context.wentHome,undefined);
  assert.equal(h.run('state.id'),'new');
  assert.equal(h.run('session.room_id'),'new');
});


function matchRulesFixture(h) {
  h.run(`catalog=[{key:"holdem",name:"Hold em",description:"Poker"},{key:"king_queen",name:"K-Q",description:"Column"},{key:"tricky_straights",name:"Straights",description:"Row"}];
    state={id:"match",viewer:0,names:["Alice","Bob"],rules:{holdem:true,king_queen:true,tricky_straights:true},house_rules:true,round:1,best_of:5,series_mode:"points",points:[0,0],wins:[0,0],history:[],
      game:{phase:"choose",current:0,deck_count:1,turn_order:[0,1],last_move:"",effects:[[],["Incoming straight row 1: +3"]],scores:[10,3],effect_totals:[5,3],modifier_counts:[1,0],legal:{set_rules:false},
        players:[[{visible:true,card:{rank:13,label:"K",suit:"H"}},{visible:true,card:{rank:8,label:"8",suit:"S"}},{visible:false,card:null},{visible:true,card:{rank:12,label:"Q",suit:"D"}},{visible:false,card:null},{visible:true,card:{rank:4,label:"4",suit:"C"}}],Array.from({length:6},()=>({visible:false,card:null}))],rule_previews:[{king_queen:{indices:[0,3]}},{}]}};`);
}

test('match rules reuse eye controls and place source-active rules first',()=>{
  const h=harness();matchRulesFixture(h);
  const html=h.run('rulesSheet(0)');
  assert.match(html,/data-rule-example="match-0-king_queen"/);
  assert.ok(html.indexOf('Show examples for K-Q')<html.indexOf('Show examples for Hold em'));
  assert.match(html,/K-Q <span class="pill rule-state active">active/);
  assert.equal(h.run('activeRules(1).length'),0);
  // a rule one swap away shows its chip on your own sheet, after the active ones
  h.run('state.game.near_rules=["holdem"]');
  const near=h.run('rulesSheet(0)');
  assert.match(near,/Hold em <span class="pill rule-state near">one move away/);
  assert.ok(near.indexOf('Show examples for K-Q')<near.indexOf('Show examples for Hold em'));
  assert.doesNotMatch(h.run('rulesSheet(1)'),/one move away/);
  // one move away sorts above every other rule (House or not), just below the active ones
  h.run('state.game.near_rules=["tricky_straights"];matchOptions.house_rules={holdem:true,king_queen:true}');
  const order=h.run('rulesSheet(0)');
  const at=(name)=>order.indexOf('Show examples for '+name);
  assert.ok(at('K-Q')<at('Straights')&&at('Straights')<at('Hold em'),'active, then one move away, then the rest');
});

test('active match example uses actual contributing cards with every other slot hidden',()=>{
  const h=harness();matchRulesFixture(h);
  const html=h.run('ruleHelpCard(catalog[1],{player:0,on:true})');
  assert.match(html,/Your current cards/);
  assert.match(html,/aria-label="KH, face down, face down, QD, face down, face down"/);
  assert.doesNotMatch(html,/Same-color King-Queen column/);
  assert.equal((html.match(/example-card is-face/g)||[]).length,2);
  const inactive=h.run('ruleHelpCard(catalog[0],{player:0,on:true})');
  assert.match(inactive,/Five-card flush/);
});

test('match preview never reveals a hidden card even if a stale mask includes it',()=>{
  const h=harness();matchRulesFixture(h);
  h.run('state.game.rule_previews[0].king_queen.indices=[0,2,3];state.game.players[0][2]={visible:false,card:{rank:1,label:"A",suit:"S"}};');
  const html=h.run('ruleHelpCard(catalog[1],{player:0,on:true})');
  assert.doesNotMatch(html,/AS/);
  assert.match(html,/KH, face down, face down, QD/);
});

test('earned modifier with no remaining contributing cards stays active without invented cards',()=>{
  const h=harness();matchRulesFixture(h);
  h.run('state.game.rule_previews[0]={angel_numbers:{indices:[],note:"Earned earlier; the row no longer needs to remain."}};');
  const html=h.run('ruleHelpCard({key:"angel_numbers",name:"Angel numbers",description:"Earned"},{player:0,on:true})');
  assert.match(html,/Earned earlier/);
  assert.equal((html.match(/example-card is-face/g)||[]).length,0);
  assert.match(html,/pill rule-state active">active/);
});

test('match eye toggles remain open across live updates and are isolated by player',async()=>{
  const h=harness();matchRulesFixture(h);
  h.nodes.set('example-match-0-king_queen',{hidden:true});
  const click=h.listeners.click.at(-1);
  const button={disabled:false,dataset:{ruleExample:'match-0-king_queen',rulePlayer:'0',ruleKey:'king_queen'},matches:()=>false,classList:{contains:()=>false,toggle(){}},setAttribute(){}};
  await click({target:{closest:()=>button}});
  assert.match(h.run('rulesSheet(0)'),/data-rule-example="match-0-king_queen"[^>]*aria-expanded="true"/);
  assert.match(h.run('ruleHelpCard(catalog[1],{player:1,on:true})'),/aria-expanded="false"/);
  h.run('state.game.rule_previews[0]={};');
  assert.match(h.run('rulesSheet(0)'),/Five-card flush/);
  assert.match(h.run('ruleHelpCard(catalog[1],{player:0,on:true})'),/aria-expanded="true"/);
  h.run('state.id="another-match";');
  assert.match(h.run('ruleHelpCard(catalog[1],{player:0,on:true})'),/aria-expanded="false"/);
});

test('Solo shows best streak with W-L-D (no win rate), and the current streak under it',()=>{
  const h=harness();
  h.run(`homeData.boards=${JSON.stringify({patch:'1.2.0',solo:[{label:'Alice',best_streak:8,current_streak:3,draws_in_row:0,wins:6,draws:2,losses:2,win_rate:.6},{id:'account:2',label:'Bob',best_streak:5,current_streak:2,draws_in_row:0,wins:4,draws:0,losses:3,win_rate:.57},{id:'account:3',label:'Dee',best_streak:4,current_streak:4,draws_in_row:1,wins:5,draws:1,losses:1,win_rate:.71},{id:'account:4',label:'Cy',best_streak:2,current_streak:0,draws_in_row:0,wins:2,draws:0,losses:4,win_rate:.33}]})};acesView="solo"`);
  const html=h.run('acesPaneHtml()');
  assert.match(html,/Solo Streaks/);
  assert.match(html,/aria-label="1\. Alice, best streak 8, currently 3, 6–2–2"/);assert.match(html,/aria-label="2\. Bob, best streak 5, currently 2, 4–3–0"/);
  assert.doesNotMatch(html,/win rate|60%|57%/);
  assert.match(html,/<small>6W–2L–2D<\/small>/);
  assert.doesNotMatch(html,/Current streak|Best reached|best streak<\/p>/);
  // each row's record streak, by its flame, in sticker numerals (their rough edge and all), the
  // flame's orange; and under it, small, the run they are on now by a flame of its own: "now: 🔥 2"
  assert.match(html,/<b class="rate lead-rate c-fw streak-rate"><span class="streak-stack"><span class="streak-best"><svg[\s\S]*?<\/svg><span class="lead-num"><span class="stk[^"]*" data-t="5"[^>]*>5<\/span><\/span><\/span><small class="streak-current" aria-hidden="true">now: <svg[\s\S]*?<\/svg><span>2<\/span><\/small><\/span><\/b>/);
  assert.equal(html.match(/<b class="rate lead-rate c-(?:fw|p3) streak-rate">/g).length,4);assert.doesNotMatch(html,/streak-num/);
  // (its flame lit while the run is alive: out at zero, and for Dee, on notice after a draw)
  assert.deepEqual([...html.matchAll(/<small class="streak-current( out)?" aria-hidden="true">now: <svg[\s\S]*?<\/svg><span>(\d+)<\/span><\/small>/g)].map((m)=>[m[2],m[1]?'out':'lit']),[['3','lit'],['2','lit'],['4','out'],['0','out']]);
  assert.match(html,/All time best win streaks against GolfBot/);
  // (nothing in parentheses after a record, as there once was)
  assert.doesNotMatch(html,/streak-now|hero-now|\(<svg/);
  // (the leader's is big, the flame's orange like the rest)
  assert.match(html,/<b class="rate lead-rate c-p3 streak-rate"><span class="streak-stack"><span class="streak-best"><svg[\s\S]*?<\/svg><span class="lead-num"><span class="stk[^"]*" data-t="8"[^>]*>8<\/span><\/span><\/span><small class="streak-current" aria-hidden="true">now: <svg[\s\S]*?<\/svg><span>3<\/span><\/small><\/span><\/b>/);
  // (only Solo says it)
  h.run('acesView="pvp";homeData.boards={pvp:[{id:"account:1",label:"Ann",mmr:1040,wins:1,draws:0,losses:0}]}');assert.doesNotMatch(h.run('acesPaneHtml()'),/currently|streak-current/);
});

test('Aces has a Puzzles tab: everyone by Rule Puzzle level, with how many puzzles they have played and their best move score',()=>{
  const h=harness();
  // the strip has four views now, its arrow standing over a quarter of it
  assert.deepEqual([...h.run('ACES_VIEWS.map((view)=>view.key)')],['records','pvp','solo','puzzles']);
  h.run('acesView="puzzles"');
  assert.match(h.run('acesTabsHtml()'),/<nav class="aces-tabs top-tabs c-fw" aria-label="Aces" style="--at:3;--n:4">/);
  assert.match(h.run('acesTabsHtml()'),/class="aces-tab on c-p2" data-aces-view="puzzles" aria-pressed="true">[\s\S]*?<span>Puzzles<\/span><span class="badge c-p2" data-aces-new="puzzles"[^>]*hidden><\/span><\/button>/);
  assert.equal(h.run('tabPath("aces")'),'/aces/puzzles');
  assert.match(fs.readFileSync(path.join(__dirname,'app.js'),'utf8'),/\(records\|solo\|pvp\|puzzles\)/);
  assert.match(fs.readFileSync(path.join(__dirname,'style.css'),'utf8'),/\.aces-pointer \{[^}]*\/ var\(--n, 3\)\)/);
  // not loaded yet, then with nobody on it
  h.run('homeData.boards=null');assert.match(h.run('acesPaneHtml()'),/Loading…/);
  h.run('homeData.boards={puzzles:[]}');
  const empty=h.run('acesPaneHtml()');
  assert.match(empty,/data-aces="puzzles"/);assert.match(empty,/aria-label="Puzzle Levels"/);
  assert.match(empty,/No puzzle levels yet\.[\s\S]*Play Puzzles and find the best moves to level up and get on the board\./);
  assert.match(empty,/Ranked by Rule Puzzle level · All time<\/p>/); // (what the board is ranked by, under an empty one, as on Solo and PvP)
  // a row each: the level (the leader's big), and under the name the puzzles played and the best move score
  h.run(`homeData.boards=${JSON.stringify({puzzles:[{id:'account:1',label:'Ann <b>',level:24,points:235,puzzles:120,best_score:59.4,top3_score:90,avatar:'fork'},{id:'guests',label:'Guest',guests:3,level:3,points:21,puzzles:9,best_score:66.7,top3_score:100},{id:'account:2',label:'Bo',level:1,points:1,puzzles:1,best_score:0,top3_score:100}]})}`);
  const html=h.run('acesPaneHtml()');
  assert.match(html,/<button type="button" data-stats-player="account:1" class="list-item board-row c-p3 leader-row" style="--i:0" aria-label="1\. Ann &lt;b&gt;, puzzle level 24, 120 puzzles, best move 59%">/);
  assert.match(html,/<small>120 puzzles<\/small><small>Best move 59%<\/small><\/div>\s*<b class="rate lead-rate c-p3"><span class="pz-level-badge c-p3" role="img" aria-label="Level 24"><span class="pz-level-word"><span class="stk[^"]*" data-t="level"[^>]*>level<\/span><\/span><span class="pz-level-num"><span class="stk idle" data-t="2"[^>]*>2<\/span><span class="stk idle" data-t="4"[^>]*>4<\/span><\/span><\/span><\/b>/); // (each numeral a sticker of its own, drifting on its own)
  // (no puzzle piece by it; the rows under the leader's have the same, in their own green)
  assert.doesNotMatch(html.slice(html.indexOf('leader-list')),/puzzlepiece|leader-puzzle|level-rate/);assert.equal(html.match(/pz-level-badge c-fw/g).length,2);
  // (written exactly as on a puzzle's result: the same badge, from the same place)
  // (each sticker's drift is its own, so they are compared without it)
  const still=(text)=>text.replace(/ style="[^"]*"/g,'');
  assert.ok(still(html).includes(still(h.run('puzzleLevelBadgeHtml(24)'))));assert.ok(still(h.run('puzzleLevelHtml({total:235,earned:0,per_level:10},false)')).includes(still(h.run('puzzleLevelBadgeHtml(24,{live:true})'))));
  // (the guests' row opens nothing; a signed-in player's opens their profile)
  assert.match(html,/<div class="list-item board-row c-fw" style="--i:1" aria-label="2\. Guest, puzzle level 3, 9 puzzles, best move 67%">[\s\S]*?<small>9 puzzles<\/small><small>Best move 67%<\/small><\/div>\s*<b class="rate lead-rate c-fw"><span class="pz-level-badge c-fw" role="img" aria-label="Level 3"><span class="pz-level-word"><span class="stk[^"]*" data-t="level"[^>]*>level<\/span><\/span><span class="pz-level-num"><span class="stk[^"]*" data-t="3"[^>]*>3<\/span><\/span><\/span><\/b>/);
  assert.match(html,/<button type="button" data-stats-player="account:2" class="list-item board-row c-fw" style="--i:2" aria-label="3\. Bo, puzzle level 1, 1 puzzle, best move 0%">[\s\S]*?<small>1 puzzle<\/small><small>Best move 0%<\/small>/);
  assert.doesNotMatch(html,/MMR|streak|W–L–D/);
  // a profile says the level too, under the PvP streak and over the time played
  const rows=h.run('profileNumbersHtml({mmr:1000,pvp_streak:2,current_pvp_streak:1,puzzle_level:{level:24,points:235,per_level:10},seconds_played:7200})');
  assert.match(rows,/PvP Streak[\s\S]*?<div class="list-item board-row c-p1"><span class="rank">[\s\S]*?<\/span><div class="grow"><strong>Puzzle Level<\/strong><\/div><b class="rate">24<small>LVL<\/small><\/b><\/div><div class="list-item board-row c-p4">[\s\S]*?Time Played/);
  // (a profile from before levels were told: level 1, as with no points)
  assert.match(h.run('profileNumbersHtml({mmr:1000})'),/<strong>Puzzle Level<\/strong><\/div><b class="rate">1<small>LVL<\/small>/);
});

test('the modifiers bar counts points against the face value of the cards, and previews a staged move',()=>{
  const h=harness();
  const card=(points)=>`{visible:true,card:{points:${points}}}`;
  // a matched column of 8s and a 3: 19 on the cards, 3 on the score tag
  h.run(`board.el=document.createElement("div");board.view={opp:1};state={viewer:0,status:"playing",names:["Alice","Bot"],connected:[true,true],rules:{},game:{phase:"choose",current:0,decision_player:0,legal:{flip:[]},effect_totals:[3,12],scores:[3,12],effects:[["Column 1 pair: 0 (-16)"],[]],players:[[${card(8)},${card(3)},{visible:false,card:null},${card(8)}],[${card(10)},${card(2)}]],turn_order:[0,1],modifier_counts:[0,1],draw_count:20}};renderTags();`);
  const bar=side=>h.run(`board.el.querySelector("[data-rules-for='${side}']").querySelector(".txt").innerHTML`);
  assert.equal(bar('me'),'0 Rules in<br>play (-16pts)');assert.equal(bar('opp'),'1 Rule in<br>play (0pts)');
  assert.match(h.run(`board.el.querySelector("[data-rules-for='me']").attributes["aria-label"]`),/0 rules in play, -16 points against the cards' face value/);
  // a move waiting for Confirm: your bar reads as it would afterwards; theirs only if their score would change
  h.run(`board.staged={ready:true,movers:[],preview:{version:1,effect_totals:[9,12],modifier_counts:[2,1],face_values:[14,12],effects:[[],[]]}};renderTags();`);
  assert.equal(bar('me'),'<b class="new-score">New score: 9pts</b><br>2 Rules (-5pts)');assert.equal(bar('opp'),'1 Rule in<br>play (0pts)');
  h.run(`board.staged.preview.effect_totals=[9,15];board.staged.preview.face_values=[14,12];renderTags();`);
  assert.equal(bar('opp'),'<b class="new-score">New score: 15pts</b><br>1 Rule (+3pts)');
  // the score tags themselves already show the new scores
  const tag=side=>h.run(`board.el.querySelector("[data-score-for='${side}']").attributes["aria-label"]`);
  assert.match(tag('me'),/^Alice: 9 points once this move is confirmed/);assert.match(tag('opp'),/^Bot: 15 points once/);
  // going out on the staged move: the Poisoned Card it would bring leads the stickers
  h.run(`state.rules={poisoned_card:true};board.staged.preview.effects=[["Column 1 pair: 0 (-16)","Suited row 1: -3","Straight row 2: -4","Poisoned Card: +2"],[]];renderTags();`);
  assert.match(h.run(`board.signatures["rules-ico-me"]`),/^[^|]+\|flag\.pattern\.checkered:/);
  // called off: back to the table as it is
  h.run(`paintSelection=()=>{};cancelStaged();`);assert.match(tag('me'),/^Alice: 3 points,/);assert.equal(bar('me'),'0 Rules in<br>play (-16pts)');assert.equal(bar('opp'),'1 Rule in<br>play (0pts)');
});

test('a staged move can be confirmed at once, and asks the server what the score would be',async()=>{
  const h=harness();
  h.run(`paintSelection=()=>{};renderTags=()=>{globalThis.redrawn=true};prefs.confirm=true;state={id:"t1",version:7,status:"playing",viewer:0,game:{legal:{}}};playMove("swap",{index:2},{from:["discard",null],label:"swap"});`);
  assert.equal(h.run('board.staged.ready'),true);
  const sent=h.requests.at(-1);
  assert.equal(sent.url,'/golf/api/lobbies/t1/preview');assert.deepEqual(JSON.parse(sent.options.body),{action:'swap',version:7,index:2});
});

test('with a move staged, Enter confirms it even from a focused card, and Escape, Delete or Backspace undo it',()=>{
  const h=harness();
  h.run(`paintSelection=()=>{};renderTags=()=>{};prefs.confirm=true;state={id:"t1",version:7,status:"playing",viewer:0,game:{legal:{}}};playMove("swap",{index:2},{from:["discard",null],label:"swap"});
    page="room";globalThis.calls=[];confirmStaged=()=>calls.push("confirm");cancelStaged=()=>calls.push("undo");`);
  const keydown=h.listeners.keydown.at(-1);
  const press=(key,target={tagName:'BUTTON',closest:()=>null})=>{let prevented=false;keydown({key,target,repeat:false,preventDefault(){prevented=true;}});return prevented;};
  // focus is still on the card button that was just played
  assert.equal(press('Enter'),true);
  for(const key of ['Escape','Delete','Backspace']) assert.equal(press(key),true);
  assert.equal(h.run('JSON.stringify(calls)'),'["confirm","undo","undo","undo"]');
  // typing in a field keeps its own keys
  press('Backspace',{tagName:'INPUT',closest:()=>null});press('Enter',{tagName:'INPUT',closest:()=>null});
  assert.equal(h.run('JSON.stringify(calls)'),'["confirm","undo","undo","undo"]');
});

test('a double-tap flips whatever else has happened at the table, and waits its turn behind a move in flight',async()=>{
  const h=harness();
  h.run(`state={id:"t1",version:7,status:"playing",viewer:0,game:{phase:"setup",legal:{flip:[1,4],draw:false}}};board.lastTap={ref:[0,1],time:performance.now()};`);
  assert.equal(h.run('secondTap([0,1])'),true);assert.equal(h.run('secondTap([0,4])'),false);
  // someone else's flip arriving between the two taps changes the version, nothing more
  h.run('state.version=8;');assert.equal(h.run('secondTap([0,1])'),true);
  h.run('board.lastTap.time-=DOUBLE_TAP_MS+50;');assert.equal(h.run('secondTap([0,1])'),false);
  h.run('state.game.legal.flip=[4];board.lastTap={ref:[0,1],time:performance.now()};');assert.equal(h.run('secondTap([0,1])'),false);
  // asked for while another move is still out: kept, then sent once that one has landed
  const before=h.requests.length;
  h.run('busy=true;flipMove([0,4]);');
  assert.equal(h.requests.length,before);assert.deepEqual(h.run('JSON.stringify(board.queuedFlip)'),'[0,4]');
  h.run('busy=false;drainFlip();');
  assert.equal(h.run('board.queuedFlip'),null);
  const sent=h.requests.at(-1);
  assert.equal(sent.url,'/golf/api/lobbies/t1/action');assert.deepEqual(JSON.parse(sent.options.body),{action:'flip',version:8,index:4});
  // no longer legal by the time its turn comes: dropped, not sent
  const count=h.requests.length;h.run('busy=true;flipMove([0,4]);state.game.legal.flip=[];busy=false;drainFlip();');
  assert.equal(h.requests.length,count);assert.equal(h.run('board.queuedFlip'),null);
});

test('settings offer the Original, Poker, Night Golf, Pool and Focus themes on their own sheet, and the choice re-skins the page',()=>{
  // Focus is a flag's to unlock (Black out!): listed, locked, and a saved choice of it can't be picked
  const plain=harness();
  assert.doesNotMatch(plain.run('themeListHtml()'),/data-theme-pick="focus"/);
  assert.match(plain.run('themeListHtml()'),/Earn &quot;Black out!&quot;/);
  plain.run('pickTheme("focus")');assert.equal(plain.run('prefs.theme'),'golf');
  const h=harness();
  // Settings names the theme in use on a row that opens the themes' sheet (no longer a switch that cycles them)
  h.run('settingsSheet()');
  assert.match(h.nodes.get('sheet').innerHTML,/<button type="button" class="btn c-fw pref" data-theme-settings>[^]*?<span class="grow">Theme<\/span><b class="pref-value on">Original<\/b>/);
  assert.doesNotMatch(h.nodes.get('sheet').innerHTML,/data-pref="theme"/);
  assert.equal(h.run('document.documentElement.dataset.theme'),undefined);
  // the sheet lists each theme with a preview, the one in use checked
  // (Poker and Pool are a flag's to unlock: locked, they are listed but can't be picked)
  h.run('themeSheet()');
  let sheet=h.nodes.get('sheet').innerHTML;
  assert.match(sheet,/class="theme-choice locked"[^>]*aria-disabled="true"[^]*?<span class="grow"><small class="theme-flag">Earn &quot;Let(&#39;|')s go gambling!&quot;/);
  assert.doesNotMatch(sheet,/>Poker<|>Pool<|Poker,|Pool,/);
  assert.doesNotMatch(sheet,/data-theme-pick="poker"/);
  h.run('pickTheme("poker")');assert.equal(h.run('prefs.theme'),'golf');
  h.run('myFlags.themes=["poker","pool","focus","night"]');h.run('themeSheet()');sheet=h.nodes.get('sheet').innerHTML;
  assert.match(sheet,/aria-label="Theme"/);assert.equal(sheet.match(/class="theme-swatches"/g).length,5);assert.equal(sheet.match(/class="ts-(p1|p2|p3|p4|text|bg)"/g).length,30);
  for(const [key,name] of [['golf','Original'],['poker','Poker'],['night','Night Golf'],['focus','Focus']])
    assert.match(sheet,new RegExp(`role="radio" aria-checked="${key==='golf'}" data-theme-pick="${key}"[^]*?<span class="grow">${name}</span>`));
  for(const [key,name] of [['poker','Poker'],['night','Night Golf'],['focus','Focus'],['golf','Original']]){
    h.run(`pickTheme("${key}")`);
    assert.equal(h.run('prefs.theme'),key);assert.equal(h.run('document.documentElement.dataset.theme'),key==='golf'?undefined:key);
    assert.match(h.run('themeListHtml()'),new RegExp(`aria-checked="true" data-theme-pick="${key}"`));
    assert.equal(h.run('themeListHtml()').match(/aria-checked="true"/g).length,1);
    h.run('settingsSheet()');assert.match(h.nodes.get('sheet').innerHTML,new RegExp(`<b class="pref-value on">${name}</b>`));
  }
  // every theme the settings offer has its tokens in the stylesheet
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  for(const [key] of JSON.parse(h.run('JSON.stringify(THEMES)')).slice(1)) assert.match(css,new RegExp(`:root\\[data-theme="${key}"\\] \\{`));
});

/* ---------- patch 1.4.0 ---------- */
test('at a table of three or more, a tag counts down to its turn: Up in 3, Up in 2, Up next',()=>{
  const h=harness();
  const game=(current,next,waits)=>`{phase:"choose",current:${current},decision_player:${current},next_up:${next},up_in:${JSON.stringify(waits)},legal:{flip:[]},effect_totals:[8,10,3,4],scores:[8,10,3,4],effects:[[],[],[],[]],players:[[],[],[],[]],turn_order:[0,1,2,3],modifier_counts:[0,0,0,0],draw_count:20}`;
  const label=side=>h.run(`board.el.querySelector("[data-score-for='${side}']").querySelector("[data-turn-label]").textContent`);
  const aria=side=>h.run(`board.el.querySelector("[data-score-for='${side}']").attributes["aria-label"]`);
  h.run(`board.el=document.createElement("div");board.view={opp:2};state={viewer:0,status:"playing",names:["Alice","Bob","Cy","Di"],connected:[true,true,true,true],rules:{},game:${game(1,2,[3,null,1,2])}};renderTags();`);
  assert.equal(label('me'),'Up in 3');assert.match(aria('me'),/Alice: 8 points, up in 3 turns/);
  assert.equal(label('opp'),'Up next');
  h.run(`state.game=${game(2,3,[2,3,null,1])};renderTags();`);
  assert.equal(label('me'),'Up in 2');
  h.run(`state.game=${game(3,0,[1,2,3,null])};renderTags();`);
  assert.equal(label('me'),'Up next');
  // a two-player table never counts down
  h.run(`board.view={opp:1};state={viewer:0,status:"playing",names:["Alice","Bob"],connected:[true,true],rules:{},game:{phase:"choose",current:1,decision_player:1,up_in:[1,null],legal:{flip:[]},effect_totals:[8,10],scores:[8,10],effects:[[],[]],players:[[],[]],turn_order:[0,1],modifier_counts:[0,0],draw_count:20}};`);
  assert.equal(h.run('turnsUntil(0)'),null);
});

test('solo results have two graphs, a table between people keeps all three',()=>{
  const h=harness();
  h.run('state={solo:true,timeline:[{},{},{}],history:[{scores:[1,2]},{scores:[3,4]}]}');
  assert.deepEqual([...h.run('chartViews()')],['game','series']);
  h.run('state.solo=false');
  assert.deepEqual([...h.run('chartViews()')],['game','games','series']);
});
test('the results graph opens on what the table is at: the game, or in a series past its halfway, the total through the series',()=>{
  const h=harness();
  const at=(bestOf,played,more='')=>{h.run(`state={id:"t",solo:false,names:["Ann","Bo"],best_of:${bestOf},timeline:[{},{},{}],history:${JSON.stringify(Array.from({length:played},()=>({scores:[4,9]})))}${more}};board.chartView=undefined;board.chartFor=undefined`);return h.run('chartView()');};
  // one game, or a table played until someone leaves: the game just played, turn by turn (however many there have been)
  assert.equal(at(1,1),'game');assert.equal(at(null,1),'game');assert.equal(at(null,6),'game');
  // a series of five: the game for the first, then (two of five done: half, rounded down) the total through the series
  assert.deepEqual([1,2,3,4,5].map((played)=>at(5,played)),['game','series','series','series','series']);
  assert.deepEqual([1,2,3,4,5,6,7].map((played)=>at(7,played)),['game','game','series','series','series','series','series']);
  // a best of three is past its halfway after one: the total is there from the first game (a line from the start to it)
  assert.deepEqual([1,2,3].map((played)=>at(3,played)),['series','series','series']);
  assert.deepEqual([...h.run('chartViews()')],['game','games','series']);
  at(3,1);assert.deepEqual([...h.run('chartViews()')],['game','series']);
  assert.equal(h.run('chartPoints().points.length'),2);assert.deepEqual([...h.run('chartPoints().points[1].scores')],[4,9]);
  at(1,1);assert.deepEqual([...h.run('chartViews()')],['game']); // (a single game has no series to total)
  // (a game ended before anyone moved has no turns to plot: whatever there is)
  h.run('state={id:"t",best_of:5,timeline:[],history:[{scores:[1,2]}]}');assert.equal(h.run('chartView()'),'series');
  // a view picked by hand holds for the results on show, and the next game's open on what suits them again
  at(5,3);h.run('board.chartView="game";board.chartFor=chartKey()');assert.equal(h.run('chartView()'),'game');
  h.run('state.history.push({scores:[2,2]})');assert.equal(h.run('chartView()'),'series');
});

test('the records added in 1.4.0 each have a card',()=>{
  const h=harness();
  const html=h.run(`recordsBody({always_in_play:["Poisoned Card"],comeback_modifier:{name:"V2",wins:9},
    ai_vs_players:{id:"bot:golfbot",label:"Golfbot",bot_points:25673,player_points:24846,games:2173},
    luck:{id:"account:1",label:"Ann",first:14,games:21,rate:2/3},
    gospel:{id:"account:2",label:"bob",count:5},
    spectacle:{count:4,players:["Ann","Bob <b>"],scores:[14,6],label:"Bob"},
    recruit:{id:"account:3",label:"Lily",at:Date.now()/1000-3*86400},
    upset:{id:"account:2",label:"Bob",opponent:"Ann",gap:230,ratings:[950,1180],points:[14,6],winner:1}})`);
  assert.match(html,/CPU vs\. all players/);assert.match(html,/Golfbot<\/strong><\/p><p>is behind everyone put together: 25,673 pts to the players' 24,846 over 2,173 games/);
  assert.match(html,/Luck of the draw/);assert.doesNotMatch(html,/988|1012/);assert.match(html,/Ann<\/strong><\/p><p>gets to go first 66\.7% of the time \(14 of 21 games\)… because of course they do!/);
  assert.match(html,/Spreading the gospel/);assert.match(html,/through invite links/);
  assert.match(html,/Quite the spectacle/);assert.match(html,/Ann vs Bob &lt;b&gt;<\/strong> finished 14 to 6/);
  assert.match(html,/Newest recruit/);assert.match(html,/Lily<\/strong><\/p><p>is the newest Golf account/);assert.match(html,/days ago/);
  assert.match(html,/David vs\. Goliath/);assert.match(html,/Bob<\/strong><\/p><p>\(950\) won a series against Ann \(1,180\), 6 to 14/);
  // the comeback modifier says what it leaves out
  assert.match(html,/in the most comeback wins<\/p><p class="record-note">Leaves out Poisoned Card\./);
  assert.match(html,/Highest MMR/);assert.doesNotMatch(html,/Elo/);
  // Well connected: whoever has added the most friends, with your own count under it
  assert.match(html,/<h3>Well connected<\/h3><p class="hint dark">Nobody has added a friend yet\.<\/p>/);
  const friends=h.run(`recordsBody({connected:{id:"account:2",label:"Bob",count:12,at:5}},{id:"account:1",connected:{id:"account:1",label:"Ann",count:1,at:3}})`);
  assert.match(friends,/<h3>Well connected<\/h3><div class="record-value">[^]*?Bob<\/strong><\/p><p>has added the most friends<\/p>/);
  const slot=friends.slice(friends.indexOf('<h3>Well connected</h3>'));
  assert.equal(slot.match(/<div class="record-value">([^]*?)<\/div>/)[1].replace(/<[^>]*>/g,''),'12friends');
  assert.equal(slot.match(/<span class="record-pr-value">([^]*?)<\/span><span class="record-pr-text">/)[1].replace(/<[^>]*>/g,''),'1friend');
  assert.match(h.run(`recordsBody({connected:{id:"account:1",label:"Ann",count:1}},{id:"account:1",connected:{id:"account:1",count:1}})`),/Well connected[^]*?You hold this record/);
  assert.equal(h.run('RECORD_NEWS.connected[0]'),'Well connected');
  assert.equal(h.run(`recordCards({connected:{id:"account:2",label:"Bob",count:12}}).filter(({record})=>record&&record.id==="account:2").length`),1);
  // Golfbot's own card lists the record it holds
  assert.equal(h.run(`recordCards({ai_vs_players:{id:"bot:golfbot",label:"Golfbot",bot_points:1,player_points:2,games:1}}).filter(({record})=>record&&record.id==="bot:golfbot").length`),1);
});

test('advanced stats show both ratings and the first-turn rows',()=>{
  const h=harness();
  const stats='{rounds:10,round_wins:6,round_losses:3,round_draws:1,round_win_rate:.6,match_wins:1,match_losses:0,match_draws:0,match_win_rate:1,average_points:5,average_opponent_points:7,average_advantage:-2,total_points:50,best_round:-2,worst_round:20,known_turn_games:10,known_first_games:8,first_games:5,first_rate:.625,first_wins:4,first_win_rate:.8,later_games:3,later_wins:1,later_win_rate:1/3,rule_activations:[]}';
  const html=h.run(`statsTable([{profile:{label:"@ann"},ratings:{series:{rating:1162,rd:290,provisional:true,wins:1,draws:0,losses:0},game:{rating:1081,rd:240,provisional:true,wins:3,draws:0,losses:2}},overall:${stats}}],"overall","Overall","c-p3")`);
  assert.match(html,/MMR \(series rating\)<\/th>/);assert.match(html,/1,162\? <small>±290 · 1W-0L-0D<\/small>/);
  assert.match(html,/Game rating<\/th>/);assert.match(html,/1,081\? <small>±240 · 3W-2L-0D<\/small>/);
  // (every record is its wins, losses and draws, each with its letter: no "W–L–D" left in a heading to read it by)
  assert.match(html,/Game record<\/th><td>6W-3L-1D</);assert.match(html,/Series record · win rate<\/th><td>1W-0L-0D · 100%</);
  assert.doesNotMatch(html,/W–L–D|\d–\d/);
  assert.equal(h.run('recordText(1234,7,0)'),'1,234W-7L-0D');assert.equal(h.run('recordText(3,undefined,null)'),'3W-0L-0D');
  assert.match(html,/Went first<\/th><td>62\.5% <small>\(5 of 8\)<\/small>/);
  assert.match(html,/Win rate going first<\/th><td>80% <small>\(4 of 5\)/);
  assert.match(html,/Win rate not going first<\/th><td>33\.3% <small>\(1 of 3\)/);
  assert.doesNotMatch(html,/recorded since patch 1\.4\.0/);
  // (the rule activations are a card of their own, after the stats)
  assert.match(html,/<\/section><section class="panel [^"]*rule-activations stats-card"><h2>Rule Activations[^<]*<\/h2>/);assert.doesNotMatch(html,/View rule activation|no activation records|Indented rows/);
  // head to head has no ratings rows: they belong to the player, not the pairing
  assert.doesNotMatch(h.run(`statsTable([{profile:{label:"@ann"},ratings:{series:{rating:1,rd:1,wins:0,draws:0,losses:0},game:{rating:1,rd:1,wins:0,draws:0,losses:0}},head_to_head:${stats}}],"head_to_head","Head to head","c-p1")`),/MMR/);
});

test('Host a Table offers Solo, which starts a custom match against Golfbot',async()=>{
  const h=harness();h.run('enterRoom = next => { globalThis.entered = next; }; saveAvatar("frog"); startSetup("host")');
  assert.match(h.nodes.get('app').innerHTML,/<option value="solo"[^>]*>Solo<\/option>/);
  h.run('draft.gameType="solo";draft.style="points";draft.length=3;setupPage()');
  const page=h.nodes.get('app').innerHTML;
  assert.match(page,/Just you against Golfbot/);assert.doesNotMatch(page,/Spectator Odds/);
  await h.run('submitSetup()');
  const sent=h.requests.at(-1);
  assert.equal(sent.url,'/golf/api/solo');
  const body=JSON.parse(sent.options.body);
  assert.equal(body.practice,false);assert.equal(body.game_type,'1v1');assert.equal(body.best_of,3);assert.equal(body.series_mode,'points');
});

test('Watch shows tournaments being played as cards of their own, then Ranked PvP, Casual PvP and Solo games (a tournament\'s matches only in its card)',async()=>{
  const h=harness();
  h.context.fetch=async(url)=>({ok:true,json:async()=>url.includes('/api/tournaments')
    ?[{id:'t1',name:'Friday Cup',status:'live',format_name:'Single elimination',ranked:true,entrants:4,live:2,host:'Ann',champion:null,mine:false,started_at:Date.now()/1000-7200,active_at:Date.now()/1000-240},
      {id:'t2',name:'Open one',status:'open',format_name:'Round robin',ranked:false,entrants:1,live:0,host:'Bob',champion:null,mine:false}]
    :[{id:'g1',names:['Ann','Golfbot'],scores:[3,9],points:[20,30],wins:[2,1],avatars:[],solo:true,round:4,best_of:null,watchers:0,started_at:Date.now()/1000-600},
      {id:'g2',names:['Cy','Di'],scores:[1,2],points:[0,0],wins:[0,0],avatars:[],mmr:[1100,null],solo:false,round:1,best_of:5,series_mode:'points',watchers:3,rated:true,tournament:{id:'t1',name:'Friday Cup',label:'Semifinal'}},
      {id:'g3',names:['Eve <i>','Flo'],scores:[4,4],points:[0,0],wins:[1,0],avatars:[],solo:false,round:2,best_of:3,series_mode:'wins',watchers:1,started_at:Date.now()/1000-2*86400,active_at:Date.now()/1000-180},
      {id:'g4',names:['Me','Golfbot'],scores:[0,0],solo:true,round:1,best_of:null,mine:true},
      {id:'g5',names:['Gus','Hal'],scores:[2,2],points:[0,0],wins:[0,0],avatars:[],solo:false,rated:true,round:1,best_of:5,series_mode:'points',watchers:0,started_at:Date.now()/1000-3600,active_at:Date.now()/1000-80},
      {id:'g6',names:['Ian','Jo'],scores:[2,2],points:[0,0],wins:[0,0],avatars:[],solo:false,round:1,best_of:null,watchers:0,started_at:Date.now()/1000-3600,active_at:Date.now()/1000-100}]});
  await h.run('loadTab("watch")');
  const html=h.run('watchPaneHtml()');
  assert.match(html,/data-watch="g1"/);assert.doesNotMatch(html,/data-watch="g2"/);assert.match(html,/data-watch="g3"/);assert.doesNotMatch(html,/data-watch="g4"/);
  assert.match(html,/Eve &lt;i&gt;/);
  // games between people in two lists, Ranked ones first, then the casual ones (Quick Play among them); then Solo
  const at=(text)=>html.indexOf(text);
  for(const text of ['aria-label="Ranked PvP"','data-watch="g5"','aria-label="Casual PvP"','data-watch="g3"','data-watch="g6"','aria-label="Solo Games"','data-watch="g1"'])assert.ok(at(text)>0,text);
  assert.ok(at('aria-label="Ranked PvP"')<at('data-watch="g5"')&&at('data-watch="g5"')<at('aria-label="Casual PvP"')&&at('aria-label="Casual PvP"')<at('data-watch="g3"')&&at('data-watch="g6"')<at('aria-label="Solo Games"')&&at('aria-label="Solo Games"')<at('data-watch="g1"'));
  assert.doesNotMatch(html,/aria-label="PvP Games"/);
  // a list with nothing in it says so
  h.run('globalThis.all=homeData.games;homeData.games=all.filter((game)=>!game.rated)');
  assert.match(h.run('watchPaneHtml()'),/aria-label="Ranked PvP"[^]*?No Ranked games right now\.[^]*?aria-label="Casual PvP"/);
  h.run('homeData.games=all.filter((game)=>game.solo||game.rated);globalThis.onlyRanked=watchPaneHtml();homeData.games=all');
  assert.match(h.run('onlyRanked'),/aria-label="Casual PvP"[^]*?No casual games between players right now\./);
  // nobody playing anybody: one list for both, with one note
  h.run('homeData.games=homeData.games.filter((game)=>game.solo)');
  const none=h.run('watchPaneHtml()');
  assert.match(none,/aria-label="PvP Games"[^]*?Watch golfers battle it out live![^]*?No games between players right now\.[^]*?aria-label="Solo Games"/);
  assert.doesNotMatch(none,/Ranked PvP|Casual PvP|No Ranked games|No casual games/);
  // each card says which game of the series it is, how long ago anything last happened in it
  // (when it began, if that is all that is known), and who is watching
  assert.match(html,/Game 2 of 3 · Best of/);assert.match(html,/Game 4<\/span>/);
  assert.match(html,/10m ago/);assert.match(html,/3m ago/);assert.doesNotMatch(html,/2d ago/);
  assert.match(html,/4m ago/);assert.doesNotMatch(html,/2h ago/);
  // a move in the last 90 seconds: "Live" (a little longer ago, and it says how long)
  const corner=(id)=>html.slice(html.indexOf(`data-watch="${id}"`)).match(/box-label right">([^<]*)</)[1];
  assert.equal(corner('g5'),'Live');assert.equal(corner('g6'),'1m ago');assert.equal(corner('g3'),'3m ago');assert.match(html,/1 spectating now/);assert.match(html,/Tap to spectate!/);
  // scores too long to sit side by side (points in the thousands, or six digits between
  // a player's wins and points): a row for each player
  const players=(wins,points,more={})=>h.run(`watchCardHtml(${JSON.stringify({id:'w',names:['Ann','Golfbot'],scores:[0,0],points,wins,avatars:[],solo:true,round:9,best_of:null,watchers:0,...more})},0)`).match(/class="(wc-players[^"]*)"/)[1];
  assert.equal(players([111,108],[3731,3413]),'wc-players n2 tall');assert.equal(players([9,8],[3731,213]),'wc-players n2 tall');
  assert.equal(players([111,108],[999,98]),'wc-players n2 tall');assert.equal(players([99,98],[999,998]),'wc-players n2');
  assert.equal(players([2,1],[20,30]),'wc-players n2');assert.equal(players([0,0],[3731,3413],{best_of:5,series_mode:'points'}),'wc-players n2');
  // a tournament: its format and size, its matches in play
  assert.match(html,/Tournaments/);assert.match(html,/data-tournament-open="t1"/);assert.match(html,/4-players/);assert.match(html,/2 matches in play/);assert.doesNotMatch(html,/Open one/);
});

test('Match history has the same three lists, with finished tournaments under Tournaments',async()=>{
  const h=harness();
  const saved=(id,name,extra={})=>({id,lobby_name:name,names:['Ann','Bob'],solo:false,best_of:1,series_mode:'wins',status:'finished',winner:0,wins:[1,0],points:[3,9],
    rounds:[{round:1,scores:[3,9],winner:0,ended_at:1700000000}],viewer:null,patch:'1.4.0',...extra});
  h.context.fetch=async(url)=>{h.requests.push({url});return {ok:true,json:async()=>url.includes('/api/tournament-history')
    ?[{id:'t9',name:'Old Cup',status:'finished',format_name:'Round robin',ranked:false,entrants:3,live:0,host:'Ann',champion:'Bob <b>',finished_at:1700000000,mine:true}]
    :{matches:[saved('m1',url.includes('kind=tournament')?'Old Cup: Final':url.includes('kind=solo')?'Solo table':'Friendly Golf')],next_offset:null}};};
  h.run('page="home"');h.run('historyPage()');
  // (lazily: only the list showing is fetched on opening; the others when turned to)
  assert.deepEqual(h.requests.map(r=>r.url),['/golf/api/history?kind=pvp&limit=12&offset=0']);
  await h.run('Promise.all(LIST_TABS.map(item=>loadHistoryList(item.key)))');
  // (one page, laid out as the home screen is, with the home screen's bar at its foot)
  assert.match(h.nodes.get('app').innerHTML,/class="tab-btn c-p2 on" data-list-tab="pvp" aria-current="page"/);
  assert.ok(h.requests.some(r=>r.url.endsWith('/api/history?kind=pvp&limit=12&offset=0')));
  let html=h.run('historyPaneHtml("pvp")');
  assert.match(html,/Friendly Golf/);assert.match(html,/games between players/);
  assert.doesNotMatch(html,/data-tournament-open/);
  assert.match(h.run('historyPaneHtml("solo")'),/Solo table/);assert.ok(h.requests.some(r=>r.url.endsWith('/api/history?kind=solo&limit=12&offset=0')));
  html=h.run('historyPaneHtml("tournament")');
  assert.ok(h.requests.some(r=>r.url.endsWith('/api/tournament-history')));
  assert.match(html,/data-tournament-open="t9"/);assert.match(html,/Round robin · 3 players · [^<]* · Bob &lt;b&gt; won/);
  assert.match(html,/aria-label="Tournament Matches"/);assert.match(html,/Old Cup: Final/);
});

test('the notes of a new patch pop up once, with an x and Start golfing!',async()=>{
  const h=harness();
  const stored={'golf-played-patch':'1.3.0'};
  h.context.localStorage.getItem=key=>stored[key]??null;h.context.localStorage.setItem=(key,value)=>{stored[key]=value;};
  h.context.fetch=async()=>({ok:true,json:async()=>({current:'1.4.0',patches:[{version:'1.4.0',labels:{changes:"What's new"},rules:{revisions:[],additions:[]},changes:['Tournaments! <b>']},{version:'1.3.0',rules:{revisions:[],additions:[]},changes:['Old news']}]})});
  h.run('session.patch="1.4.0";session.account=null;page="home"');
  await h.run('patchPopup()');
  // (a sheet, like Settings)
  const sheet=()=>h.nodes.get('sheet');
  assert.equal(sheet().hidden,false);
  assert.match(sheet().innerHTML,/class="sheet c-fw patch-sheet"/);
  assert.match(sheet().innerHTML,/class="close-btn" data-patch-close/);
  assert.match(sheet().innerHTML,/Patch 1\.4\.0/);assert.match(sheet().innerHTML,/Tournaments! &lt;b&gt;/);assert.doesNotMatch(sheet().innerHTML,/Old news/);
  assert.match(sheet().innerHTML,/data-patch-close>[^]*Start golfing!/);
  h.run('closePatchPopup()');assert.equal(sheet().hidden,true);
  // seen on this patch (closing it says so): it does not come back
  assert.equal(stored['golf-played-patch'],'1.4.0');
  h.run('patchPopupDone=false');
  await h.run('patchPopup()');assert.equal(sheet().hidden,true);
  // and a first visit has nothing to catch up on
  const fresh=harness();fresh.run('session.patch="1.4.0";page="home"');await fresh.run('patchPopup()');
  assert.equal(fresh.nodes.get('sheet').hidden,true);
});

test('a patch can sort its notes under headings of its own',()=>{
  const h=harness();
  const html=h.run(`patchNotesHtml(${JSON.stringify({version:'1.4.0',rules:{revisions:[],additions:[]},changes:[],
    sections:[{title:'Tournaments',notes:['Host one <b>','Invite players']},{title:'Ranked & more',notes:['Glicko-2']},{title:'Empty',notes:[]}]})})`);
  assert.match(html,/<h3[^>]*>Tournaments<\/h3><p>• Host one &lt;b&gt;<\/p><p>• Invite players<\/p><h3[^>]*>Ranked &amp; more<\/h3><p>• Glicko-2<\/p>/);
  assert.doesNotMatch(html,/Empty|Play and interface/);
  // older patches, with one list, read as before
  assert.match(h.run(`patchNotesHtml({rules:{revisions:[],additions:[]},changes:['Old news']})`),/Play and interface<\/h3><p>• Old news/);
});

test('patch notes cards display each patch date in the top-right header',async()=>{
  const h=harness();
  h.context.fetch=async()=>({ok:true,json:async()=>({current:'1.7.0',patches:[
    {version:'1.7.0',date:'2026-12-15',rules:{revisions:[],additions:[]},changes:['New rules']},
    {version:'1.6.0',date:'2026-12-14',rules:{revisions:[],additions:[]},changes:['LTMs']},
    {version:'1.0.0',rules:{revisions:[],additions:[]},changes:['Undated']},
  ]})});
  await h.run('patchesPage()');
  const html=h.nodes.get('app').innerHTML;
  const expectedLatest=new Date(2026,11,15).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
  const expectedPrev=new Date(2026,11,14).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
  assert.match(html,new RegExp(`<div class="patch-head"><span class="pill">Latest update</span><time class="patch-date" datetime="2026-12-15">${expectedLatest.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}</time></div>`));
  assert.match(html,new RegExp(`<div class="patch-head"><span class="pill">Previous update</span><time class="patch-date" datetime="2026-12-14">${expectedPrev.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}</time></div>`));
  assert.match(html,/<div class="patch-head"><span class="pill">Previous update<\/span><\/div><h2[^>]*>Patch 1\.0\.0<\/h2>/);
});

test('Host a Tournament sends the format, seeding, fill and ranked choices with the match settings',async()=>{
  const h=harness();h.run('saveAvatar("frog");tournamentPage = id => { globalThis.opened = id; }; startSetup("tournament")');
  let page=h.nodes.get('app').innerHTML;
  assert.match(page,/Host a Tournament/);assert.match(page,/Lose once and you(&#39;|')re eliminated\./);
  assert.match(page,/Single elimination/);assert.match(page,/Double elimination/);assert.match(page,/Round robin/);
  assert.match(page,/Score Preview/);assert.match(page,/Spectator Odds/);
  assert.doesNotMatch(page,/Play until you leave/);  // every match-up needs an end
  // one game is a length, not a style; and Match Style sits right under Format
  assert.doesNotMatch(page,/Single game/);assert.match(page,/<option value="1" selected>1 game<\/option>/);
  assert.match(page,/Every match-up: one game\./);
  assert.ok(page.indexOf('Tournament format')<page.indexOf('Match style')&&page.indexOf('Match style')<page.indexOf('aria-label="Seeding"'));
  assert.equal(h.run('draft.style'),'wins');assert.equal(h.run('draft.length'),1);
  h.run('draft.format="round_robin";draft.fill="ai";draft.seeding="mmr";draft.ranked="on";draft.tournamentName="Friday Cup";draft.style="wins";draft.length=3;setupPage()');
  page=h.nodes.get('app').innerHTML;
  assert.match(page,/Everyone plays everyone once\./);assert.match(page,/a CPU opponent joins so nobody sits out/);
  assert.match(page,/count toward MMR, and are played on House rules/);
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>({id:'cup1',name:'Friday Cup'})};};
  await h.run('submitSetup()');
  const sent=h.requests.at(-1);
  assert.equal(sent.url,'/golf/api/tournaments');
  const body=JSON.parse(sent.options.body);
  assert.deepEqual([body.name,body.format,body.seeding,body.fill,body.ranked,body.best_of,body.series_mode,body.house_rules],['Friday Cup','round_robin','mmr','ai',true,3,'wins',true]);
  assert.equal(h.run('globalThis.opened'),'cup1');
});

test('the tournament page is a lobby before the start and a bracket with standings after',()=>{
  const h=harness();h.run('centerAvatar=()=>{}');  // the avatar wheel needs a real page to scroll
  const entrants=[{id:'e1',name:'Ann',avatar:'a',ai:false,seed:1,rating:1100,withdrawn:false,out:false},{id:'e2',name:'Bob <b>',avatar:'a',ai:false,seed:2,rating:1000,withdrawn:false,out:false},
    {id:'e3',name:'Golfbot',avatar:'a',ai:true,seed:3,rating:1000,withdrawn:false,out:true},{id:'e4',name:'Cy',avatar:'a',ai:false,seed:4,rating:900,withdrawn:false,out:false}];
  const base={id:'cup1',name:'Friday Cup',format:'single',format_name:'Single elimination',seeding:'mmr',fill:'ai',ranked:true,capacity:32,host:'e1',champion:null,
    settings:{best_of:1,series_mode:'wins',house_rules:true,rules:{}},sitting_out:{},standings:[]};
  h.run(`page="tournament";tournament=${JSON.stringify({...base,status:'open',can_start:true,entrants:entrants.slice(0,3),matches:[],you:{entrant:'e1',host:true,match:null,room_id:null}})};renderTournament()`);
  let html=h.nodes.get('app').innerHTML;
  assert.match(html,/Friday Cup/);assert.match(html,/Single elimination/);assert.match(html,/Seeded by MMR/);assert.match(html,/Ranked/);
  assert.match(html,/data-tournament-start/);assert.match(html,/data-tournament-remove="e3"/);
  // the host's buttons are a table host's: Invite a Player above Start, and Back closes the tournament
  assert.ok(html.indexOf('data-invite-open')>0&&html.indexOf('data-invite-open')<html.indexOf('data-tournament-start'));
  assert.match(html,/back-btn" data-tournament-leave/);assert.doesNotMatch(html,/data-tournament-ai|Add AI|Cancel/);
  assert.match(html,/Bob &lt;b&gt;/);assert.match(html,/CPU opponent/);assert.match(html,/tournament\/cup1/);
  // someone who has not joined sees Join, and no host controls
  h.run(`tournament.you={entrant:null,host:false,match:null,room_id:null};renderTournament()`);
  html=h.nodes.get('app').innerHTML;
  assert.match(html,/data-tournament-join/);assert.doesNotMatch(html,/data-tournament-start|data-tournament-remove|data-invite-open/);
  assert.match(html,/back-btn" data-nav="friends"/);
  const matches=[{id:'W1-1',bracket:'W',round:1,index:1,label:'Semifinal',players:['e1','e4'],status:'live',winner:null,score:null,note:null,room_id:'r1',live:{game:1,wins:[0,0],points:[0,0],scores:[3,7],watchers:2}},
    {id:'W1-2',bracket:'W',round:1,index:2,label:'Semifinal',players:['e2','e3'],status:'done',winner:0,score:[1,0],note:null,room_id:'r2'},
    {id:'W2-1',bracket:'W',round:2,index:1,label:'Final',players:[null,'e2'],status:'pending',winner:null,score:null,note:null,room_id:null}];
  const standings=[{id:'e2',wins:1,draws:0,losses:0,points:4},{id:'e1',wins:0,draws:0,losses:0,points:0},{id:'e4',wins:0,draws:0,losses:0,points:0},{id:'e3',wins:0,draws:0,losses:1,points:9}];
  h.run(`tournament=${JSON.stringify({...base,status:'live',can_start:false,entrants,matches,standings,you:{entrant:'e4',host:false,match:'W1-1',room_id:'r1'}})};renderTournament()`);
  html=h.nodes.get('app').innerHTML;
  assert.match(html,/Your match is on/);assert.match(html,/data-tournament-play="r1"/);
  // the matches in play are in the bracket (its live cards open them), with no list or title of their own
  assert.doesNotMatch(html,/<h[12][^>]*aria-label="Matches in Play"/);assert.doesNotMatch(html,/<h[12][^>]*aria-label="Bracket"/);
  // each player in the standings opens their profile
  assert.match(html,/<button type="button" data-stats-player="[^"]+" aria-label="[^"]+'s profile" class="st-player/);
  // the bracket: a column a round, each match a card in the colors of where it has got to
  assert.match(html,/class="bracket-round" aria-label="Semifinal"/);assert.match(html,/class="bracket-round" aria-label="Final"/);
  assert.match(html,/To be decided/);assert.match(html,/bk-player c-s\d won/);assert.match(html,/bk-trophy/);
  assert.match(html,/Match finished/);assert.match(html,/Still Seeding/);
  // standings: a card with each player's record and where they stand
  assert.match(html,/Standings/);assert.match(html,/standings-card/);assert.match(html,/>Out<\/span>/);
  assert.doesNotMatch(html,/Host tools/);  // only the host can award a match
  // a spectator of the same tournament can watch the live match
  h.run(`tournament.you={entrant:null,host:false,match:null,room_id:null};renderTournament()`);
  assert.match(h.nodes.get('app').innerHTML,/class="bk-match boxed c-s4 live" data-match="[^"]+" data-watch="r1"/);assert.match(h.nodes.get('app').innerHTML,/2 spectating now/);
  // finished: the champion is named
  h.run(`tournament.status="finished";tournament.champion="e2";tournament.matches.forEach(m=>{m.status="done";m.winner=m.winner??1;delete m.live;});renderTournament()`);
  assert.match(h.nodes.get('app').innerHTML,/cup-won[^>]*>.*Bob &lt;b&gt;<span class="sub">Wins the Tournament!<\/span>/);
});

test('a tournament host invites players as a table host does, and the invitation says what it is to',async()=>{
  const h=harness();
  h.run('page="tournament";tournament={id:"cup1",status:"open",you:{host:true}}');
  assert.equal(h.run('hostedLobby().id'),'cup1');
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>({sent:true,players:[],invitations:[],invited:[]})};};
  await h.listeners.click.at(-1)({target:{closest:()=>({dataset:{invitePlayer:'p7'},disabled:false,matches:()=>false,classList:{contains:()=>false}})},preventDefault(){}});
  assert.ok(h.requests.some(r=>r.url==='/golf/api/tournaments/cup1/invite'&&JSON.parse(r.options.body).player_id==='p7'));
  h.run('tournament.status="live"');assert.equal(h.run('hostedLobby()'),null);
  h.nodes.set('invite-banner',h.context.document.createElement());h.run('globalThis.reducedMotion={matches:true}');
  h.run('renderInvitePill({id:"i1",host:"Ann",tournament:{id:"cup1",name:"Friday Cup",format_name:"Double elimination",ranked:true,best_of:3,series_mode:"wins",house_rules:true}})');
  const pill=h.nodes.get('invite-banner').innerHTML;
  assert.match(pill,/Tournament invite!/);assert.match(pill,/Ann · Friday Cup/);assert.match(pill,/Double elimination · /);assert.match(pill,/Ranked/);
  // (and home no longer has a pill for the tournament you are in)
  assert.equal(h.run('typeof tournamentChip'),'undefined');
});

test('a player card shows every record they are part of; Golfbot\'s only its records',async()=>{
  const h=harness();
  const records={longest_pvp:{turns:41,players:['Ann','Bob'],ids:['account:7','account:8'],id:'account:8',label:'Bob',scores:[9,4],at:1700000000}};
  // the name-tag popup: Ann did not win the longest game, but she played it, so it is on her card
  const holder=Object.assign(h.context.document.createElement(),{dataset:{playerCard:'account:7'}});
  h.context.document.querySelectorAll=()=>[holder];
  h.context.fetch=async()=>({ok:true,json:async()=>({id:'account:7',mmr:null,pvp_streak:2,seconds_played:60,records})});
  await h.run('loadPlayerCard("account:7")');
  assert.match(holder.innerHTML,/Records held/);assert.match(holder.innerHTML,/Longest 1v1 game/);assert.match(holder.innerHTML,/Best PvP win streak/);
  // Golfbot's card has only its records
  const bot=Object.assign(h.context.document.createElement(),{dataset:{playerCard:'bot:golfbot'}});
  h.context.document.querySelectorAll=()=>[bot];
  h.context.fetch=async()=>({ok:true,json:async()=>({id:'bot:golfbot',mmr:null,pvp_streak:0,seconds_played:0,records:{ai_vs_players:{id:'bot:golfbot',label:'Golfbot',bot_points:10,player_points:20,games:3}}})});
  await h.run('loadPlayerCard("bot:golfbot")');
  assert.match(bot.innerHTML,/CPU vs\. all players/);assert.doesNotMatch(bot.innerHTML,/Best PvP win streak/);
});

test('the home screen has five tabs, Play in the middle; the one showing is lifted with arrows to its neighbors',()=>{
  const h=harness();
  const bar=h.run('tabBarHtml("play")');
  assert.deepEqual([...bar.matchAll(/data-home-tab="(\w+)"/g)].map(m=>m[1]),['flags','you','play','watch','aces']);
  assert.match(bar,/class="tab-btn c-p3 on" data-home-tab="play" aria-current="page"/);
  // the first tab has no way further left
  const first=h.run('tabBarHtml("flags")');
  assert.match(first,/class="tab-arrow prev c-p4 off" data-home-step="-1" aria-label="Previous tab" disabled>/);assert.match(first,/class="tab-arrow next c-p4" data-home-step="1" aria-label="Next tab">/);
  // one pair of arrows for the whole bar, in the colors of the tab showing
  assert.equal(bar.match(/class="tab-arrow /g).length,2);assert.match(bar,/class="tab-arrow prev c-p3" data-home-step="-1"/);
  assert.equal(h.run('tabPath("watch")'),'/watch');h.run('acesView="pvp"');assert.equal(h.run('tabPath("aces")'),'/aces/pvp');
  // Start a Game opens on the four ways to play
  h.run('startOpen=true');const start=h.run('startGameHtml()');
  for(const way of ['data-nav="friends"','data-queue-toggle','data-nav="solo"','data-rule-puzzles']) assert.ok(start.includes(way),way);
  assert.match(start,/aria-expanded="true"/);assert.match(start,/Close/);
  // (Pass & Play is reached through Play with Friends, whose button says so; it has none of its own here)
  assert.match(start,/data-nav="friends"[^>]*>[^]*?Play with Friends<span class="sub">or Pass &amp; Play<\/span>/);
  assert.ok(!start.includes('data-nav="passplay"'));
  const source=fs.readFileSync(path.join(__dirname,'app.js'),'utf8');
  assert.match(source,/Host a Tournament<\/span><\/button>\s*<button type="button" class="btn c-s7 c-passplay" data-nav="passplay">/);
  assert.match(source,/subHeader\("Pass & Play", typeof offlineNow === "function" && offlineNow\(\) \? "home" : "friends"\)/);
});

test('the Daily Puzzle shows its starting hand, every score fetched in a scrolling list, and your best',()=>{
  const h=harness();
  const card=(label,suit)=>({visible:true,card:{label,suit,rank:1,points:1}});const down={visible:false,card:null};
  h.run(`homeData.puzzle=${JSON.stringify({number:7,hand:[down,down,card('10','H'),down,card('6','C'),down],players:6,best:-3,rank:2,
    board:[{name:'Ann <b>',avatar:'dog',score:-9,mine:false},{name:'Me',avatar:'cat',score:-3,mine:true},{name:'C',score:1},{name:'D',score:2},{name:'E',score:3}]})}`);
  const html=h.run('puzzleHtml()');
  assert.match(html,/Daily Puzzle #7/);
  assert.equal(html.match(/example-card is-face/g).length,2);assert.equal(html.match(/class="pb-row/g).length,5);
  assert.match(html,/Ann &lt;b&gt;/);
  // your own row has the star before your name; nobody else's does
  assert.match(html,/<span class="pb-name"><svg class="[^"]*you-star[^"]*"[^]*?<\/svg>Me<\/span>/);assert.equal(html.match(/you-star/g).length,1);assert.match(html,/<div class="pb-scroll" data-pb-list><div class="pb-list">/);assert.doesNotMatch(html,/view more/);assert.match(html,/<p class="tab-sub">Your best: -3 · #2 · can you do better\?<\/p>/);assert.doesNotMatch(html,/Solve Daily<span class="sub"/);
  h.run('homeData.puzzle.best=null;homeData.puzzle.board=[];homeData.puzzle.players=0');
  const fresh=h.run('puzzleHtml()');assert.match(fresh,/<p class="tab-sub">In 5 moves, get the lowest margin vs PuzzleBot<\/p>/);assert.match(fresh,/<span>Solve Daily<span class="sub">No score yet!<\/span><\/span>/);assert.match(fresh,/<div class="pb-list empty"><p class="pb-empty">No scores yet/);
});

test('Friends: a guest is asked to sign in; friends show what they are up to, with a way to watch a game',()=>{
  const h=harness();
  h.run('homeData.friends={signed_in:false,friends:[],incoming:[],outgoing:[]}');
  assert.match(h.run('friendsHtml()'),/Sign in to add friends/);
  const now=Math.floor(Date.now()/1000);
  h.run(`homeData.friends=${JSON.stringify({signed_in:true,incoming:[{unique_name:'zed',display_name:'Zed'}],outgoing:[],friends:[
    {unique_name:'ann',display_name:'Ann',status:'in_game',room_id:'r1',mmr:1038},
    {unique_name:'bo',display_name:'Bo',status:'puzzle'},{unique_name:'cy',display_name:'Cy',status:'online'},
    {unique_name:'di',display_name:'Di',status:'offline',last_seen:now-7200},{unique_name:'ed',display_name:'Ed',status:'offline',last_seen:null}]})}`);
  const html=h.run('friendsHtml()');
  assert.match(html,/data-watch="r1" aria-label="Watch Ann"/);assert.match(html,/1,038/);
  for(const text of ['In-game','Solving the puzzle','Online','Active 2h ago','Offline','Friend requests \\(1\\)']) assert.match(html,new RegExp(text));
  // at each row's end, one mark: binoculars for a friend whose game can be watched; for one who is online a green dot,
  // a sticker too, in a place as wide as the binoculars' (so they stand in one line down the list); nothing for the rest
  const rows=html.split('<div class="friend-row ').slice(1);
  assert.match(rows[0],/^in_game"[^]*<button type="button" class="friend-watch" data-watch="r1"[^]*<\/button><\/div>$/);assert.doesNotMatch(rows[0],/friend-dot/);
  assert.match(rows[2],/^online"[^]*<span class="friend-status">Online<\/span><span class="friend-dot" aria-hidden="true"><svg[^]*<\/svg><\/span><\/div>$/);
  for(const row of [rows[1],rows[3],rows[4]]) assert.doesNotMatch(row,/friend-dot|friend-watch/);
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(css,/\n\.friend-watch,\n\.friend-dot \{\n  width: 4\.4rem;\n\}/);assert.match(css,/\n\.friend-dot \{\n  display: grid;\n  place-items: center;\n  margin-left: -1\.5rem;\n  --fill: var\(--fw\);\n  --stroke: var\(--paper\);\n\}/);
  assert.doesNotMatch(css,/\.friend-row\.online \.friend-status::before/); // (the plain dot that was before "Online")
  // (beside the table the two marks share a column as wide as the wider of them, each in its middle)
  assert.match(css,/grid-template-columns: 3\.2rem minmax\(0, 1fr\) 3\.6rem;/);
});

test('Flags: each flag is locked for now, with what it would unlock; You has the emote editor in one Emote Bar box',()=>{
  const h=harness();
  // (a day when no flag is new: see the test of the new ones below)
  const day=Date.parse('2027-02-01');h.context.Date=class extends Date{static now(){return day;}};
  const flags=h.run('flagsPaneHtml()');
  assert.equal(flags.match(/class="panel c-fw record-card flag-card"/g).length,h.run('FLAGS.length'));assert.equal(flags.match(/class="record-slot c-fw"/g).length,h.run('FLAGS.length'));assert.match(flags,/<h3>Wait for my cue\.\.\.<\/h3>/);assert.doesNotMatch(flags,/5, 6, 7/);assert.match(flags,/Adult swim/);assert.doesNotMatch(flags,/Rushing\.|Theme: Pool/);
  assert.equal(flags.match(/Not earned yet/g).length,h.run('FLAGS.length'));
  // the kind of thing each unlocks is right under the thing itself (locked or not), before how it is earned...
  assert.match(flags,/<span class="flag-art f-word">[^]*?<\/span><p class="record-note flag-kind">Text Emote<\/p><p>Win a PvP game/);
  assert.match(flags,/<span class="flag-art f-theme">[^]*?<\/span><p class="record-note flag-kind">Theme<\/p><p>Activate Angel Numbers/);
  assert.equal(flags.match(/class="record-note flag-kind"/g).length,h.run('FLAGS.filter(flag=>flag.reward).length'));
  assert.match(flags,/<h3>Tutorial complete<\/h3><p>Finish the Tutorial\.<\/p>/);
  assert.match(flags,/<h3>On the bracket<\/h3><p>Finish a game in a tournament\.<\/p>/);
  // ...and where it used to be, how many of the players have completed the flag (once that is known)
  assert.doesNotMatch(flags,/flag-share/);
  h.run('myFlags.share={"Wait for my cue...":0.4,"Let\'s go gambling!":12.5,"Adult swim":0,"Good Sport":100,"Take 5!":3};myFlags.earned=["Good Sport"];myFlags.emotes=["gg"]');
  const shared=h.run('flagsPaneHtml()');
  assert.match(shared,/<p>Win a PvP game where your only moves[^<]*<\/p><p class="record-note flag-share" aria-label="Completed by 0\.4% of players">0\.4% of players<\/p><\/section>/);
  assert.match(shared,/777s in a game\.<\/p><p class="record-note flag-share"[^>]*>13% of players<\/p>/);
  assert.match(shared,/>0% of players</);assert.match(shared,/>3% of players</);
  assert.match(shared,/class="flag-art f-word open">Good game!<\/span><p class="record-note flag-kind">Text Emote<\/p><p>Play 5 minutes of Golf\.<\/p><p class="record-note flag-share"[^>]*>100% of players<\/p>/);
  assert.equal(shared.match(/flag-share/g).length,5);
  assert.match(shared,/<h3>1, 2, 3 Fantastic 4s<\/h3>[^]*?<p>Finish 3 games with Fantastic 4 active in your final hand\.<\/p>/);assert.doesNotMatch(shared,/5 Fantastic 4s/);
  // in order: what is left to do first, the nearest to done at the top and down to the ones not
  // started, then the completed ones at the bottom (however far along they are said to be)
  h.run('myFlags.earned=["Good Sport","Take 5!"];myFlags.progress={"Black out!":80,"Here we go...":60,"Adult swim":5,"Good Sport":100,"Take 5!":100}');
  const order=[...h.run('flagsPaneHtml()').matchAll(/data-at="(\d+)"[^]*?<h3>([^<]*)<\/h3>/g)].sort((a,b)=>a[1]-b[1]).map((m)=>m[2]);
  assert.equal(order.length,h.run('FLAGS.length'));
  assert.deepEqual(order.slice(0,3),['Black out!','Here we go...','Adult swim']);
  assert.deepEqual(order.slice(-2).sort(),['Good Sport','Take 5!']);
  assert.deepEqual(order.slice(-2),[...h.run('FLAGS.map((flag)=>flag.name).filter((name)=>["Good Sport","Take 5!"].includes(name))')]);
  h.run('myFlags.earned=["Good Sport"];myFlags.progress={}');
  // the new flag, and the saying it unlocks
  assert.match(shared,/<h3>Give me a min<\/h3>[^]*?<p>Run out of time on a move against another player, or go 90 seconds without making a move against Golfbot\.<\/p>/);
  assert.equal(h.run('emoteNames.brb'),'Brb!');assert.ok(h.run('TEXT_EMOTES.includes("brb")'));
  // "Free MMR!" is a debug server's only: named, but not among the sayings here
  assert.equal(h.run('emoteNames.freemmr'),'Free MMR!');assert.ok(h.run('DEBUG_EMOTES.includes("freemmr")'));assert.equal(h.run('TEXT_EMOTES.includes("freemmr")||FACE_EMOTES.includes("freemmr")'),false);
  assert.equal(h.run('flagUnlocked("word","brb")'),false);h.run('myFlags.emotes=["brb"]');assert.equal(h.run('flagUnlocked("word","brb")'),true);
  h.run('myFlags={earned:[],emotes:[],themes:[],cards:[],progress:{},share:{}}');
  const edit=h.run('emoteEditHtml()');
  assert.match(edit,/class="emote-compact"/);assert.match(edit,/Emote Bar/);assert.match(edit,/Unequipped Emotes/);
  assert.match(edit,/class="emote-choices bar faces" data-kind="faces"/);assert.match(edit,/class="emote-choices bar words" data-kind="words"/);
  // (the faces a flag holds back wait, locked: every face there is to pick is on the bar)
  assert.doesNotMatch(edit,/Every emote is on your bar\./);assert.doesNotMatch(edit,/data-emote-pick="faces:(pogcat|crocscreech)"/);
  assert.equal(h.run('emoteEditHtml({})').match(/emote-locked/g).length,h.run('FLAG_LOCKED.word.length'));
  h.run('dropEmote("faces","nervous")');assert.match(h.run('emoteEditHtml()'),/class="emote-choices faces" data-kind="faces"[^>]*><span class="emote-none"><\/span><span class="emote-item" data-emote-item="faces:nervous"/);
});

test('dates within the last 24 hours read as how long ago',()=>{
  const h=harness();const now=Math.floor(Date.now()/1000);
  const label=ago=>h.run(`dateLabel(${now-ago})`);
  assert.equal(label(1),'1 second ago');assert.equal(label(45),'45 seconds ago');
  assert.equal(label(60),'1 min ago');assert.equal(label(59*60+59),'59 mins ago');
  assert.equal(label(3600),'1 hour ago');assert.equal(label(86400),'24 hours ago');
  assert.equal(label(86401+3600),new Date((now-86401-3600)*1000).toLocaleDateString());
});

test('the emote bar shows the emotes chosen in Settings > Emotes, in their order, with the sayings in two rows',()=>{
  const h=harness();const bar=kind=>h.run(`emoteBar("${kind}").join()`);
  // (What a save! is a secret flag's to unlock: off the bar until it is earned)
  assert.equal(bar('words'),'luck,thanks,oops,wow,ofc,tempo,wellplayed');assert.ok(h.run('!flagUnlocked("word","save") && !flagUnlocked("word","ranked")'));
  h.run('myFlags.emotes=["save","ranked"]');
  assert.equal(h.run('emoteNames.ranked'),'Join Ranked!');assert.ok(h.run('TEXT_EMOTES.includes("ranked")'));
  // every face there is to pick starts on the bar (the newer faces are hidden for now, and
  // Heart is the Cupid's porcelain throne flag's: held back until it is earned)
  assert.equal(h.run('FACE_EMOTES.join()'),'unamused,shocked,laughing,cackling,nervous,pogcat,giveheart,crocscreech,poop,doyouknow,goat,shouldveknown,study,popcorn,tv,crystalball,pencil');
  assert.ok(h.run('["shouldveknown","study"].every(id=>!flagUnlocked("word",id))'));
  assert.ok(h.run('!TEXT_EMOTES.includes("bracket")'));
  assert.equal(bar('faces'),'unamused,shocked,laughing,cackling,nervous');assert.ok(h.run('!flagUnlocked("word","giveheart")'));
  assert.doesNotMatch(h.run('emoteEditHtml()'),/data-emote-pick="faces:giveheart"/);assert.match(h.run('emoteEditHtml()'),/emote-locked[^]*?giveheart/);
  // (every one, that is, but those a flag holds back: Rushing. and Dragging. until earned)
  assert.equal(bar('words'),'luck,thanks,oops,wow,save,ofc,tempo,ranked,wellplayed');assert.ok(h.run('!flagUnlocked("word","rushing") && flagUnlocked("word","luck")'));
  h.run('state={status:"playing"}');
  let html=h.run('emoteButtons()');
  assert.equal(html.match(/data-emote="/g).length,14);
  // the sayings in two rows: the first half over the rest
  const rows=html=>[...html.matchAll(/<div class="emote-words-row">(.*?)<\/div>/g)].map(row=>[...row[1].matchAll(/data-emote="(\w+)"/g)].map(m=>m[1]).join());
  assert.deepEqual(rows(html),['luck,thanks,oops,wow,save','ofc,tempo,ranked,wellplayed']);
  assert.doesNotMatch(h.run('emoteEditHtml()'),/aria-label="Add /); // none left off
  // on the bar: a tap chooses (and shows the x that takes it off), a tap on another trades places
  h.run('pickEmote("words","ranked")');assert.equal(bar('words'),'luck,thanks,oops,wow,save,ofc,tempo,ranked,wellplayed');
  html=h.run('emoteEditHtml()');
  assert.match(html,/data-emote-pick="words:ranked" aria-pressed="true"/);assert.match(html,/data-emote-drop="words:ranked" aria-label="Take Join Ranked! off your bar"/);
  assert.equal(html.match(/data-emote-drop=/g).length,1);
  h.run('pickEmote("words","luck")');assert.equal(bar('words'),'ranked,thanks,oops,wow,save,ofc,tempo,luck,wellplayed');
  assert.doesNotMatch(h.run('emoteEditHtml()'),/data-emote-drop=|aria-pressed="true"/);
  // a second tap on the chosen one lets it go; one chosen of the other kind trades nothing
  h.run('pickEmote("faces","shocked");pickEmote("faces","shocked");pickEmote("faces","unamused");pickEmote("words","oops");pickEmote("words","wow")');
  assert.equal(bar('faces'),'unamused,shocked,laughing,cackling,nervous');assert.equal(bar('words'),'ranked,thanks,wow,oops,save,ofc,tempo,luck,wellplayed');
  // taken off, an emote leaves the bar (an odd number puts the extra saying in the top row); one left off joins the end with a tap
  h.run('dropEmote("faces","cackling");dropEmote("words","save");dropEmote("words","ofc");dropEmote("words","tempo");dropEmote("words","wellplayed")');
  assert.equal(bar('faces'),'unamused,shocked,laughing,nervous');assert.equal(bar('words'),'ranked,thanks,wow,oops,luck');
  html=h.run('emoteButtons()');assert.doesNotMatch(html,/cackling/);assert.deepEqual(rows(html),['ranked,thanks,wow','oops,luck']);
  assert.match(h.run('emoteEditHtml()'),/data-emote-pick="words:tempo"  aria-label="Add Not my tempo\. to your bar"/);
  h.run('pickEmote("words","tempo")');assert.equal(bar('words'),'ranked,thanks,wow,oops,luck,tempo');
  // one saying has one row; a kind can be emptied, and then has no row on the bar
  h.run('prefs.emoteWords="wow"');assert.deepEqual(rows(h.run('emoteButtons()')),['wow']);
  h.run('dropEmote("words","wow")');assert.equal(bar('words'),'');assert.equal(h.run('prefs.emoteWords'),'');
  html=h.run('emoteButtons()');assert.doesNotMatch(html,/emote-words/);assert.match(html,/data-emote-mute/);
  assert.doesNotMatch(h.run('emoteEditHtml()'),/data-emote-pick="words:[a-z]+" aria-pressed/); // none on it
  // the editor lives on the You tab alone: Settings has no way into it
  assert.doesNotMatch(h.run('prefsHtml()'),/emote/i);assert.match(h.run('youPaneHtml()'),/data-emote-edit/);
  // a saved bar with a name it doesn't know, or one twice, keeps the rest
  h.run('prefs.emoteWords="ranked,nope,ranked,luck"');assert.equal(bar('words'),'ranked,luck');
});

test('a flag is new for a week: still to do it heads the list, and it wears a NEW pill; completed ones are at the bottom',()=>{
  const h=harness();
  let day=Date.parse('2026-12-13T12:00:00Z');
  h.context.Date=class extends Date{static now(){return day;}};
  const names=()=>[...h.run('flagsPaneHtml()').matchAll(/data-at="(\d+)" class="record-slot[^>]*>[^]*?<h3>([^<]+)<\/h3>/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(card=>card[2]);
  const added=["I should&#39;ve known","Tutorial complete","Golfbot knows best","Study session","On the bracket","Silly Goose"];
  // the six added on the 11th and 12th of December are new on the 13th: first, the nearest to done leading
  // (the rest of them as they are listed), then every other flag by how far along it is
  h.run('myFlags.earned=[];myFlags.progress={"Silly Goose":40,"On the bracket":0,"Black out!":80,"Good Sport":10}');
  let order=names();
  assert.deepEqual(order.slice(0,6),["Silly Goose","I should&#39;ve known","Tutorial complete","Golfbot knows best","Study session","On the bracket"]);
  assert.deepEqual(order.slice(6,8),["Black out!","Good Sport"]);
  // each wears the pill, on its card before its name; no other flag does
  let pane=h.run('flagsPaneHtml()');
  assert.equal(pane.match(/<span class="flag-new c-s4">NEW<\/span>/g).length,6);
  for(const name of added) assert.match(pane,new RegExp(`<span class="flag-new c-s4">NEW</span><h3>${name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}</h3>`));
  assert.doesNotMatch(pane,/flag-new c-s4">NEW<\/span><h3>Black out!/);
  // a new one completed goes to the bottom with the other completed ones (still wearing its pill)
  h.run('myFlags.earned=["Silly Goose","Good Sport"]');
  order=names();
  assert.equal(order[0],"I should&#39;ve known");assert.deepEqual(order.slice(-2).sort(),["Good Sport","Silly Goose"]);
  assert.match(h.run('flagsPaneHtml()'),/earned record-card flag-card">[^]*?<span class="flag-new c-s4">NEW<\/span><h3>Silly Goose<\/h3>/);
  // (new for a week from the day it was added, to the hour: the 11th's are done with at the start of the 18th)
  assert.equal(h.run('flagIsNew({added:"2026-12-11"})'),true);assert.equal(h.run('flagIsNew({})'),false);
  day=Date.parse('2026-12-18T00:00:00Z');
  assert.equal(h.run('flagIsNew({added:"2026-12-11"})'),false);assert.equal(h.run('flagIsNew({added:"2026-12-12"})'),true);
  day=Date.parse('2026-12-10T00:00:00Z');assert.equal(h.run('flagIsNew({added:"2026-12-11"})'),false); // (not before its day)
  // once the week is over there is no pill, and the latest additions are listed last among those still to do
  day=Date.parse('2027-02-01');
  assert.doesNotMatch(h.run('flagsPaneHtml()'),/flag-new/);
  h.run('myFlags.earned=["Study session"];myFlags.progress={"Study session":100}');
  const html=h.run('flagsPaneHtml()');
  const cards=[...html.matchAll(/data-at="(\d+)" class="record-slot[^>]*>[^]*?<h3>([^<]+)<\/h3>/g)]
    .sort((a,b)=>Number(a[1])-Number(b[1]));
  assert.deepEqual(cards.slice(-15).map(card=>card[2]),["I should&#39;ve known","Tutorial complete","Golfbot knows best","On the bracket","Silly Goose","Front row seat","Binge watcher","Called it","Daily grind","Early bird","Masked Bandit","A buck or two","Ace of Clubs","Puzzle Master","Study session"]);
  // (with none of them earned, they close the list in their own order, whatever their progress)
  h.run('myFlags.earned=[];myFlags.progress={"Study session":90,"Good Sport":10}');
  const open=[...h.run('flagsPaneHtml()').matchAll(/data-at="(\d+)" class="record-slot[^>]*>[^]*?<h3>([^<]+)<\/h3>/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(card=>card[2]);
  assert.deepEqual(open.slice(-15),["I should&#39;ve known","Tutorial complete","Golfbot knows best","Study session","On the bracket","Silly Goose","Front row seat","Binge watcher","Called it","Daily grind","Early bird","Masked Bandit","A buck or two","Ace of Clubs","Puzzle Master"]);assert.equal(open[0],'Good Sport');
  // Silly Goose: its card, face down until it is earned, with what it unlocks named (four cards, not one)
  const goose=h.run('flagsPaneHtml()');
  assert.match(goose,/<h3>Silly Goose<\/h3><span class="flag-art f-card">[^]*?<\/span><p class="record-note flag-kind">4 Queen Card Skins<\/p><p>Finish 20 PvP games with a Queen in your final hand without activating Q-Q\.<\/p>/);
  assert.doesNotMatch(goose,/class="art goose"/);
  // (the geese are held back until then: not offered in Your Deck, not worn if chosen)
  h.run('deckChoices={"QH":"goose-qh"}');assert.equal(h.run('equippedSkin("QH")'),null);assert.equal(h.run('flagUnlocked("card","goose-qs")'),false);
  // earned: the Queen of hearts as a goose stands for the four, which are then yours to wear
  h.run('myFlags.earned=["Silly Goose"];myFlags.cards=["goose-qc","goose-qd","goose-qh","goose-qs"]');
  assert.match(h.run('flagsPaneHtml()'),/<h3>Silly Goose<\/h3><span class="flag-art f-card open">[^]*?class="face front red suit-H pictured"><span class="art goose"><\/span><span class="marks edge">/);
  assert.equal(h.run('equippedSkin("QH").id'),'goose-qh');
  for(const id of ['goose-qs','goose-qc','goose-qh','goose-qd']) assert.equal(h.run(`flagUnlocked("card","${id}")`),true);
  assert.deepEqual([...h.run('CARD_SKINS.filter((skin)=>skin.art).map((skin)=>skin.card+":"+skin.art)')],['QS:canada-goose','QC:canada-goose','QH:goose','QD:goose','JS:raccoon','JC:raccoon','JH:cinnamon-raccoon','JD:cinnamon-raccoon','KS:melanistic-buck','KC:melanistic-buck','KH:whitetail-buck','KD:whitetail-buck','AC:golf-club']);
  h.run('deckChoices={};myFlags.earned=[];myFlags.cards=[]');
  // Masked Bandit: the Jacks as raccoons, the same way (four cards, face down until it is earned; J-J alone counts)
  const bandit=h.run('flagsPaneHtml()');
  assert.match(bandit,/<h3>Masked Bandit<\/h3><span class="flag-art f-card">[^]*?<\/span><p class="record-note flag-kind">4 Jack Card Skins<\/p><p>Activate J-J 30 times in PvP games\.<\/p>/);
  assert.doesNotMatch(bandit,/class="art (cinnamon-)?raccoon"/);
  h.run('deckChoices={"JS":"raccoon-js","JH":"raccoon-jh"}');assert.equal(h.run('equippedSkin("JS")'),null);assert.equal(h.run('flagUnlocked("card","raccoon-jd")'),false);
  h.run('myFlags.earned=["Masked Bandit"];myFlags.cards=["raccoon-jc","raccoon-jd","raccoon-jh","raccoon-js"]');
  assert.match(h.run('flagsPaneHtml()'),/<h3>Masked Bandit<\/h3><span class="flag-art f-card open">[^]*?class="face front suit-S pictured"><span class="art raccoon"><\/span><span class="marks edge">/);
  assert.equal(h.run('equippedSkin("JS").id'),'raccoon-js');assert.equal(h.run('equippedSkin("JH").art'),'cinnamon-raccoon');
  for(const id of ['raccoon-js','raccoon-jc','raccoon-jh','raccoon-jd']) assert.equal(h.run(`flagUnlocked("card","${id}")`),true);
  { const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
    for(const art of ['raccoon','cinnamon-raccoon','melanistic-buck','whitetail-buck']){ assert.match(sheet,new RegExp(`\\.face > \\.art\\.${art} \\{\\n  background-image: url\\(assets/card-art-${art}\\.png\\);`)); assert.equal(fs.existsSync(path.join(__dirname,'assets',`card-art-${art}.png`)),true); } }
  h.run('deckChoices={};myFlags.earned=[];myFlags.cards=[]');
  // Your Deck: a design not yet unlocked waits in its suit's box face down, under a lock (never its picture)
  { const deck=h.run('deckHtml()');
    // (the Ace of Clubs too; and no puzzle card, which is shown only once the server has said which is yours)
    assert.equal((deck.match(/class="example-card deck-card deck-locked"/g)||[]).length,14);
    assert.match(deck,/aria-label="A locked King of spades: earn the A buck or two flag"><span class="card"><span class="card-flip"><span class="face front"><\/span><span class="face back"><\/span><\/span><\/span>[^]*?<span class="deck-name">Locked<\/span>/);
    assert.doesNotMatch(deck,/class="art (melanistic-buck|whitetail-buck|raccoon|cinnamon-raccoon|goose|canada-goose|golf-club)"/);
    h.run('myFlags.earned=["A buck or two"];myFlags.cards=["buck-kc","buck-kd","buck-kh","buck-ks"]');
    assert.equal((h.run('deckHtml()').match(/deck-locked"/g)||[]).length,10);
    h.run('myFlags.earned=[];myFlags.cards=[]'); }
  // the emote editor: each emote a flag still holds back waits in the Unequipped box, under a lock, and can't be picked
  { const edit=h.run('emoteEditHtml()');
    assert.match(edit,/<span class="emote-item emote-locked"><span class="emote-choice" role="img" aria-label="A locked face: earn the Washed\? flag"><img src="[^"]*poop[^"]*" alt="" draggable="false"><svg class="ico/);
    assert.match(edit,/<span class="emote-item emote-locked"><span class="emote-choice emote-word" role="img" aria-label="A locked saying: earn the Here we go\.\.\. flag"><svg class="ico/);
    assert.doesNotMatch(edit,/data-emote-pick="(faces|words):(poop|dragging)"/);
    h.run('myFlags.emotes=["poop"]');
    assert.match(h.run('emoteEditHtml()'),/data-emote-pick="faces:poop"/);
    assert.doesNotMatch(h.run('emoteEditHtml()'),/earn the Washed\? flag/);
    h.run('myFlags.emotes=[]'); }
  // A buck or two: the Kings as bucks, the same way
  assert.match(h.run('flagsPaneHtml()'),/<h3>A buck or two<\/h3><span class="flag-art f-card">[^]*?<\/span><p class="record-note flag-kind">4 King Card Skins<\/p><p>Stack a King and a 2 in the same column 30 times in PvP games\.<\/p>/);
  h.run('myFlags.earned=["A buck or two"];myFlags.cards=["buck-kc","buck-kd","buck-kh","buck-ks"]');
  assert.match(h.run('flagsPaneHtml()'),/<h3>A buck or two<\/h3><span class="flag-art f-card open">[^]*?class="face front suit-S pictured"><span class="art melanistic-buck"><\/span>/);
  for(const id of ['buck-ks','buck-kc','buck-kh','buck-kd']) assert.equal(h.run(`flagUnlocked("card","${id}")`),true);
  h.run('deckChoices={};myFlags.earned=[];myFlags.cards=[]');
  assert.match(html,/<p>Reach Level 10 in Rule Puzzles\.<\/p>/);
});

test('a lobby has the chat button in your own name card, its emotes float from it, and each emote shows beside its sender\'s name',()=>{
  const h=harness();
  const waiting={id:'t1',name:'Friday Golf',status:'waiting',game:null,game_type:'many',best_of:3,series_mode:'wins',first:'random',players:3,capacity:8,round:0,version:1,
    viewer:0,names:['Ann','Bob <b>','Cy'],avatars:['dog','dog','dog'],connected:[true,true,true],rules:{},emotes:[]};
  h.run(`opponentEmotesMuted=false;page="room";state=${JSON.stringify(waiting)};renderRoom()`);
  let html=h.nodes.get('app').innerHTML;
  // the table's chat button, in this player's own card only, with the menu shut; nobody has said anything yet
  assert.match(html,/<div class="list-item c-s0 lobby-me">/);assert.equal((html.match(/lobby-me/g)||[]).length,1);
  assert.match(html,/<button type="button" class="icon-btn lobby-emote-btn" data-lobby-emotes aria-expanded="false" aria-label="Quick emotes">/);
  assert.equal((html.match(/data-lobby-emotes/g)||[]).length,1);assert.ok(html.indexOf('data-lobby-emotes')<html.indexOf('Bob &lt;b&gt;'));
  assert.doesNotMatch(html,/emote-pop|data-emote=|lobby-say/);
  // pressed, the faces and sayings on this player's bar and the bell float from it (the table's own menu)
  h.run('lobbyEmotesOpen=true;redrawLobby()');html=h.nodes.get('app').innerHTML;
  assert.match(html,/aria-expanded="true" aria-label="Quick emotes">.*<\/button><div class="emote-pop lobby-pop" role="group" aria-label="Quick emotes">/);
  assert.match(html,/data-emote="unamused"/);assert.match(html,/data-emote="luck"/);assert.match(html,/data-emote-mute/);assert.doesNotMatch(html,/summary-emotes/);
  // (it stays open through a table update, and is shut again by the time a game is on)
  h.run(`accept(${JSON.stringify({...waiting,connected:[true,true,false]})})`);assert.match(h.nodes.get('app').innerHTML,/lobby-pop/);
  h.run('lobbyEmotesOpen=false;redrawLobby()');assert.doesNotMatch(h.nodes.get('app').innerHTML,/emote-pop/);
  // an update with Bob's emote: a bubble in his row, in his color, with a copy of his name holding its place
  h.run(`accept(${JSON.stringify({...waiting,emotes:[{id:'luck',player:1,sequence:1,remaining_ms:4000}]})})`);
  html=h.nodes.get('app').innerHTML;
  assert.match(html,/<span class="lobby-say" data-say="1:1" data-emote-player="1"><span class="lobby-say-gap" aria-hidden="true">Bob &lt;b&gt;<\/span><span class="spectator-emote from-left cup-emote c-s1" role="status" aria-label="Bob &lt;b&gt;: Good luck!" style="animation-delay:-\d+ms"/);
  assert.equal((html.match(/class="lobby-say"/g)||[]).length,1);
  // drawn again while it shows, the bubble keeps the timing it is running on (a later one would make it skip ahead)...
  h.run(`root.querySelectorAll=()=>[{dataset:{say:"1:1"},matches:()=>false,querySelector:()=>({getAttribute:()=>"animation-delay:-7ms"})}]`);
  h.run('renderRoom()');assert.match(h.nodes.get('app').innerHTML,/data-say="1:1".*aria-label="Bob &lt;b&gt;: Good luck!" style="animation-delay:-7ms"/);
  // ...and Bob's next emote is another bubble (named for its own sequence), starting from its beginning
  h.run(`accept(${JSON.stringify({...waiting,emotes:[{id:'wow',player:1,sequence:2,remaining_ms:4000}]})})`);
  assert.match(h.nodes.get('app').innerHTML,/data-say="1:2" data-emote-player="1">.*aria-label="Bob &lt;b&gt;: Wow!" style="animation-delay:-[0-9]ms"/);
  h.run('root.querySelectorAll=()=>[]');
  // (the page is patched in place, but never one emote's bubble into another's: the new one replaces it, and so comes in as new)
  const swapped=h.run(`(()=>{const made=(say)=>({nodeType:1,nodeName:"SPAN",dataset:{say},replaced:null,replaceWith(node){this.replaced=node;},isEqualNode:()=>true});
    const old=made("1:1"),next=made("1:2"),same=made("1:1"),again=made("1:1");morph(old,next);morph(same,again);return [old.replaced===next,same.replaced===null];})()`);
  assert.deepEqual([...swapped],[true,true]);
  // Bob leaves and Cy moves up to his seat: Cy's emote moves up with them, and Bob's is gone
  h.run(`accept(${JSON.stringify({...waiting,players:2,names:['Ann','Cy'],avatars:['dog','dog'],connected:[true,true],emotes:[{id:'laughing',player:1,sequence:3,remaining_ms:3000}]})})`);
  html=h.nodes.get('app').innerHTML;
  assert.match(html,/data-emote-player="1">.*aria-label="Cy: Laughing"/);assert.doesNotMatch(html,/: Good luck!"/);
  assert.equal(h.run('JSON.stringify(Object.keys(activeEmotes))'),'["1"]');
  // with the others muted, theirs do not show
  h.run(`opponentEmotesMuted=true;accept(${JSON.stringify({...waiting,emotes:[{id:'wow',player:2,sequence:4,remaining_ms:4000}]})})`);
  assert.doesNotMatch(h.nodes.get('app').innerHTML,/lobby-say/);
  h.run('opponentEmotesMuted=false;clearEmotes()');
  // a tournament's lobby: the button for those who have joined, and what each sends beside their name
  h.context.Date = class extends Date { static now() { return 100000; } };
  h.run('centerAvatar=()=>{}');
  const cup={id:'cup1',name:'Friday Cup',format:'single',format_name:'Single elimination',seeding:'mmr',fill:'ai',ranked:false,capacity:32,host:'e1',champion:null,status:'open',can_start:true,
    settings:{best_of:1,series_mode:'wins',house_rules:true,rules:{}},sitting_out:{},standings:[],matches:[],
    entrants:[{id:'e1',name:'Ann',avatar:'a',ai:false,seed:1,rating:1100},{id:'e2',name:'Bob',avatar:'a',ai:false,seed:2,rating:1000}],
    emotes:[{entrant:'e2',id:'thanks',sequence:5,age:0.5}],you:{entrant:'e1',host:true,match:null,room_id:null}};
  h.run(`page="tournament";tournament=${JSON.stringify(cup)};renderTournament()`);
  html=h.nodes.get('app').innerHTML;
  assert.match(html,/<div class="list-item c-s0 lobby-me">/);assert.equal((html.match(/data-lobby-emotes/g)||[]).length,1);
  assert.ok(html.indexOf('data-lobby-emotes')<html.indexOf('data-tournament-remove'));assert.doesNotMatch(html,/emote-pop|data-cup-emote/);
  h.run('lobbyEmotesOpen=true;redrawLobby()');html=h.nodes.get('app').innerHTML;
  assert.match(html,/<div class="emote-pop lobby-pop"/);assert.match(html,/data-cup-emote="luck"/);assert.doesNotMatch(html,/data-cup-emotes|data-emote-mute/);
  // (an emote the tournament's last answer brought, a moment old: shown from its start)
  assert.match(html,/<span class="lobby-say" data-say="e2:5"><span class="lobby-say-gap" aria-hidden="true">Bob<\/span><span class="spectator-emote from-left cup-emote c-s1" role="status" aria-label="Bob: Thanks!" style="animation-delay:-[0-9]ms"/);
  // it stays for its four seconds though the tournament stops listing it sooner; Bob's next one is another bubble
  h.run('tournament.emotes=[];renderTournament()');assert.match(h.nodes.get('app').innerHTML,/data-say="e2:5"/);
  h.run('tournament.emotes=[{entrant:"e2",id:"wow",sequence:6,age:0.2}];renderTournament()');
  html=h.nodes.get('app').innerHTML;assert.match(html,/data-say="e2:6">.*aria-label="Bob: Wow!"/);assert.doesNotMatch(html,/e2:5/);
  // (one already well under way when the page first sees it picks up part-way through)
  h.run('cupEmoteShown.clear();tournament.emotes=[{entrant:"e2",id:"oops",sequence:7,age:3}];renderTournament()');
  assert.match(h.nodes.get('app').innerHTML,/data-say="e2:7">.*aria-label="Bob: Oops!" style="animation-delay:-30\d\dms"/);
  // someone who has not joined has no button; and the menu goes with the lobby once the tournament starts
  h.run('tournament.you={entrant:null,host:false,match:null,room_id:null};renderTournament()');
  assert.doesNotMatch(h.nodes.get('app').innerHTML,/data-lobby-emotes|lobby-pop/);
  h.run('lobbyEmotesOpen=false');
});

test('at a finished tournament each emote has a holder of its own in the standings, and the one you send is up at once',()=>{
  const h=harness();
  h.context.Date = class extends Date { static now() { return 100000; } };
  const cup={id:'cup1',name:'Friday Cup',format:'single',format_name:'Single elimination',seeding:'mmr',fill:'byes',ranked:false,capacity:2,host:'e1',champion:'e1',status:'finished',can_start:false,
    settings:{best_of:1,series_mode:'wins',house_rules:true,rules:{}},sitting_out:{},matches:[],
    standings:[{id:'e1',wins:1,losses:0,draws:0,score:1,points:0},{id:'e2',wins:0,losses:1,draws:0,score:0,points:0}],
    entrants:[{id:'e1',name:'Ann',avatar:'a',ai:false,seed:1,rating:1100},{id:'e2',name:'Bob',avatar:'a',ai:false,seed:2,rating:1000}],
    emotes:[],you:{entrant:'e1',host:true,match:null,room_id:null}};
  // the standings: a holder beside each name (the emotes are put in them on their own: the page is not
  // drawn again for one), and the drawer of quick emotes under them
  const html=h.run(`standingsHtml(${JSON.stringify(cup)})`);
  assert.equal(html.match(/<span class="cup-say" data-cup-say="e[12]" data-seat="[^"]+"><\/span>/g).length,2);
  assert.match(html,/class="summary-emote-anchor cup-emote-anchor"[^]*data-cup-emotes/);assert.doesNotMatch(html,/class="spectator-emote/);
  // an emote the tournament lists: up from when it was first seen here
  h.run(`globalThis.cup=${JSON.stringify({...cup,emotes:[{entrant:'e2',id:'wow',sequence:4,age:0.3}]})}`);
  assert.equal(h.run('JSON.stringify(cupEmoteOf(cup,cup.entrants[1]))'),JSON.stringify({entrant:'e2',id:'wow',sequence:4,age:0,cup:'cup1',began:100000}));
  // the one this player sends is up before the tournament has answered (local)...
  h.run('cupEmoteShown.set("e1",{entrant:"e1",id:"oops",sequence:0.5,cup:"cup1",began:99000,local:true})');
  assert.equal(h.run('cupEmoteOf(cup,cup.entrants[0]).age'),1000);
  // ...and the tournament's word for it takes the same bubble on: its number, from when it went up
  h.run('cup.emotes.push({entrant:"e1",id:"oops",sequence:5,age:0.1})');
  assert.equal(h.run('JSON.stringify(cupEmoteOf(cup,cup.entrants[0]))'),JSON.stringify({entrant:'e1',id:'oops',sequence:5,cup:'cup1',began:99000,local:false,age:1000}));
  // (a different one from them is a new bubble)
  h.run('cup.emotes=[{entrant:"e1",id:"luck",sequence:6,age:0.1}]');
  assert.equal(h.run('cupEmoteOf(cup,cup.entrants[0]).began'),100000);
  h.run('cupEmoteShown.clear()');
});

test('your own emote at a table is up at once, and the table\'s word for it carries the same bubble on',()=>{
  const h=harness();
  let now=50000;
  h.context.Date = class extends Date { static now() { return now; } };
  h.run('clearEmotes();emoteTable="t";emoteRound=1;state={id:"t",round:1,viewer:0,game:{},names:["Me","Bo"],status:"playing"};board.el=null');
  h.run('globalThis.sent=sendEmote("wow")');
  assert.equal(h.run('JSON.stringify(activeEmotes[0])'),JSON.stringify({player:0,id:'wow',sequence:0.5,ends:54000,local:true}));
  // the table answers a little later: the same emote, by its number, ending when the one put up here would
  now=50600;
  h.run('syncEmotes({id:"t",round:1,viewer:0,game:{},emotes:[{id:"wow",player:0,sequence:3,remaining_ms:4000}]})');
  assert.equal(h.run('activeEmotes[0].sequence'),3);assert.equal(h.run('activeEmotes[0].ends'),54000);assert.equal(h.run('!!activeEmotes[0].local'),false);
  // (someone else's starts when it is heard of; and a spectator's own waits for the table)
  h.run('syncEmotes({id:"t",round:1,viewer:0,game:{},emotes:[{id:"wow",player:0,sequence:3,remaining_ms:4000},{id:"oops",player:1,sequence:1,remaining_ms:3500}]})');
  assert.equal(h.run('activeEmotes[1].ends'),54100);
  h.run('clearEmotes();state.spectator=true;sendEmote("wow")');
  assert.equal(h.run('Object.keys(activeEmotes).length'),0);
  h.run('clearEmotes();state=null');
});

test('a mouse wheel turned up or down scrolls an emote strip sideways',()=>{
  const h=harness();const [wheel]=h.listeners.wheel;
  const marks=[];Object.assign(h.context.document.documentElement.classList,{add:(name)=>marks.push('+'+name),remove:(name)=>marks.push('-'+name),contains:()=>false});
  const strip={scrollWidth:600,clientWidth:300,moved:0,scrollBy({left,behavior}){assert.equal(behavior,'instant');this.moved+=left;}};
  const turn=(more,over=strip)=>{const event={deltaY:100,deltaX:0,deltaMode:0,ctrlKey:false,stopped:false,preventDefault(){this.stopped=true;},
    target:{closest:(selector)=>(assert.equal(selector,'.emote-faces, .emote-words'),over)},...more};wheel(event);return event.stopped;};
  assert.equal(turn(),true);assert.equal(strip.moved,100);
  // (the strips' snapping is off from then on, and back once the screen is touched: see :root.wheeled)
  assert.deepEqual(marks,['+wheeled']);
  // (the page's other pointerdown listeners want more of a page than this harness has)
  const press=(pointerType)=>{for(const down of h.listeners.pointerdown) try{down({pointerType,target:{closest:()=>null}});}catch{}};
  press('mouse');assert.deepEqual(marks,['+wheeled']);press('touch');assert.deepEqual(marks,['+wheeled','-wheeled']);
  assert.equal(turn({deltaY:-40}),true);assert.equal(strip.moved,60);
  // (a wheel that counts in lines)
  assert.equal(turn({deltaY:3,deltaMode:1}),true);assert.equal(strip.moved,156);
  // left alone: a sideways scroll, a pinch, a strip with nothing more to show, and anywhere else on the page
  assert.equal(turn({deltaX:120,deltaY:10}),false);assert.equal(turn({ctrlKey:true}),false);
  assert.equal(turn({},{...strip,scrollWidth:300}),false);assert.equal(turn({},null),false);assert.equal(strip.moved,156);
});

test('an emote added to the game later starts off the bar, for a new player and for one with a saved bar',()=>{
  const fresh=harness();fresh.run('myFlags.emotes=["save","ranked"]');
  fresh.run('TEXT_EMOTES.push("later");emoteNames.later="Later!";FACE_EMOTES.push("smug");emoteNames.smug="Smug"');
  assert.equal(fresh.run('emoteBar("words").join()'),'luck,thanks,oops,wow,save,ofc,tempo,ranked,wellplayed');
  assert.equal(fresh.run('emoteBar("faces").join()'),'unamused,shocked,laughing,cackling,nervous');
  const edit=fresh.run('emoteEditHtml()');
  assert.match(edit,/aria-label="Add Later! to your bar"/);assert.match(edit,/aria-label="Add Smug to your bar"/);
  fresh.run('state={status:"playing"}');assert.doesNotMatch(fresh.run('emoteButtons()'),/data-emote="(later|smug)"/);
  fresh.run('prefs.emoteWords="wow,luck"');assert.equal(fresh.run('emoteBar("words").join()'),'wow,luck');
  fresh.run('pickEmote("words","later")');assert.equal(fresh.run('emoteBar("words").join()'),'wow,luck,later');
  // the bar that started with five sayings (for a short while) was never a choice: it becomes every saying
  assert.equal(fresh.run('unchosenEmotes({emoteWords:"luck,thanks,oops,wow,save",theme:"night"}).emoteWords'),undefined);
  assert.equal(fresh.run('unchosenEmotes({emoteWords:"luck,thanks,oops,wow"}).emoteWords'),'luck,thanks,oops,wow');
  const h=harness();
  h.run('session.account={id:1,unique_name:"me"};session.preferences={emoteWords:"luck,thanks,oops,wow,save",emoteFaces:"nervous"};syncPrefs()');
  assert.equal(h.run('prefs.emoteWords'),'luck,thanks,oops,wow,save,ofc,tempo,ranked,wellplayed');assert.equal(h.run('prefs.emoteFaces'),'nervous');
});
test('Settings has a Reduce motion switch, off unless chosen',()=>{
  const h=harness();
  assert.match(h.run('prefsHtml()'),/aria-checked="false" data-pref="reduceMotion"[^]*?Reduce motion[^]*?>Off</);
  h.run('prefs.reduceMotion=true');
  assert.match(h.run('prefsHtml()'),/aria-checked="true" data-pref="reduceMotion"[^]*?Reduce motion[^]*?>On</);
});
test('the Play tab\'s matches show what a Ranked series did to each player\'s MMR',()=>{
  const h=harness();
  assert.match(h.run('mmrChange(12)'),/class="mh-delta up"[^>]*>\+12 MMR</);assert.match(h.run('mmrChange(-9)'),/class="mh-delta down"[^>]*>−9 MMR</);
  assert.equal(h.run('mmrChange(0)'),'');assert.equal(h.run('mmrChange(undefined)'),'');
  h.run(`homeData.matches=[{id:'m',names:['Ann','Bo'],avatars:['dog','cat'],viewer:0,winner:1,points:[20,9],wins:[0,1],mmr:[988,1012],rounds:[{round:1,scores:[20,9],winner:1,ended_at:1,mmr:[{delta:-12},{delta:12}]}],updated_at:1,house_rules:true}]`);
  const html=h.run('matchesHtml()');
  assert.doesNotMatch(html,/988|1012/);assert.match(html,/Ann<\/b><span class="mh-delta down"[^>]*>−12 MMR</);
  assert.match(html,/mh-player won"[^]*?Bo<\/b><span class="mh-delta up"[^>]*>\+12 MMR</);
});
test('a session against Golfbot shows the longest streak it reached, in place of the mode\'s icon',()=>{
  const h=harness();
  const games=(list)=>JSON.stringify(list.map((game,i)=>({round:i+1,scores:[1,2],ended_at:i+1,...game})));
  // each game saves the streak as it left it (carried on from earlier sessions): the most of those
  assert.equal(h.run(`sessionStreak({rounds:${games([{winner:0,streak:6},{winner:0,streak:7},{winner:1,streak:0},{winner:0,streak:1}])}})`),7);
  // a session saved before games kept it: the most it won in a row
  assert.equal(h.run(`sessionStreak({rounds:${games([{winner:0},{winner:0},{winner:null},{winner:0}])}})`),2);
  assert.equal(h.run(`sessionStreak({rounds:${games([{winner:1}])}})`),0);
  h.run(`homeData.matches=[{id:'m',solo:true,names:['Ann','Bo'],viewer:0,winner:null,points:[3,9],wins:[2,1],rounds:${games([{winner:0,streak:4},{winner:0,streak:5},{winner:1,streak:0}])},updated_at:1}]`);
  const html=h.run('matchesHtml()');
  assert.match(html,/<span class="mh-kind mh-streak hot" role="img" aria-label="Solo, best streak 5, you won"[^>]*><span class="flame">[^]*?<span class="mh-streak-n"><span class="stk"[^>]*>5<\/span><\/span><\/span>/);
  assert.doesNotMatch(html,/dumbbell/);
  h.run(`homeData.matches[0].rounds=${games([{winner:1,streak:0}])}`);
  assert.match(h.run('matchesHtml()'),/<span class="mh-kind mh-streak" role="img" aria-label="Solo, best streak 0/);
});
test('the Play tab\'s matches: the mode\'s icon, a trophy by whoever is ahead as the series is counted, yellow only when that is you',()=>{
  const h=harness();
  // the kind of game it was, by the icon its way to play has in Start a Game (not the rules it was played with)
  const kinds=[[{rated:true},'Ranked'],[{quick:true},'Quick Play'],[{solo:true},'Solo'],[{local:true},'Pass &amp; Play'],[{tournament:{id:'t'},rated:true},'Tournament'],[{},'With friends']];
  for(const [more,name] of kinds) assert.equal(h.run(`modeIcon(${JSON.stringify(more)})[1]`),name);
  assert.deepEqual(kinds.map(([more])=>h.run(`modeIcon(${JSON.stringify(more)})[0]`)),['sparkles','bolt.fill','dumbbell.fill','person.2.fill','trophy.fill','figure.2']);
  const row=(more)=>{h.run(`homeData.matches=[${JSON.stringify({id:'m',names:['Ann','Bo'],avatars:['dog','cat'],viewer:0,winner:null,points:[20,9],wins:[0,1],rounds:[{round:1,scores:[20,9],winner:1,ended_at:1}],updated_at:1,house_rules:true,...more})}]`);return h.run('matchesHtml()');};
  assert.match(row({viewer:null}),/<span class="mh-kind c-p1" role="img" aria-label="With friends" title="With friends">/);assert.doesNotMatch(row({solo:true}),/House rules/);
  // the icon is in the color the end of a game says the result in: a win of yours yellow, a loss purple (each theme's
  // own, as "You Win!" and "You Lose" are); a match you were not in, or with nobody ahead, keeps the icon's own blue
  assert.match(row({winner:0}),/<span class="mh-kind c-p1 won" role="img" aria-label="With friends, you won" title="With friends, you won">/);
  assert.match(row({winner:1}),/<span class="mh-kind c-p1 lost" role="img" aria-label="With friends, you lost" title="With friends, you lost">/);
  assert.match(row({rated:true}),/<span class="mh-kind c-p1 lost" role="img" aria-label="Ranked, you lost"/); // (undecided: whoever leads it)
  assert.match(row({rated:true,points:[9,9],wins:[1,1]}),/<span class="mh-kind c-p1" role="img" aria-label="Ranked" title="Ranked">/);
  assert.match(row({winner:1,viewer:null}),/<span class="mh-kind c-p1" role="img" aria-label="With friends"/);
  const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  const fillOf=(selector)=>sheet.match(new RegExp(`\\n${selector.replace(/\./g,'\\.')} \\{\\n  --fill: (var\\(--[\\w-]+\\));`))?.[1];
  assert.equal(fillOf('.mh-kind.won'),'var(--p3)');assert.equal(fillOf('.mh-kind.won'),fillOf('.result-title.win'));
  assert.equal(fillOf('.mh-kind.lost'),'var(--sad)');assert.equal(fillOf('.mh-kind.lost'),fillOf('.result-title.lose'));
  // who is ahead: the winner; with none decided, by games won where games decide it (points only between those level on games)…
  assert.equal(h.run('matchLeader({winner:1,points:[3,9],wins:[2,0]})'),1);
  assert.equal(h.run('matchLeader({winner:null,best_of:null,series_mode:"wins",points:[40,31],wins:[2,1]})'),0); // (more games won, though more points)
  assert.equal(h.run('matchLeader({winner:null,best_of:null,series_mode:"points",points:[40,31],wins:[2,1]})'),0); // (play until you leave is counted on games, whatever it is called)
  assert.equal(h.run('matchLeader({winner:null,best_of:5,series_mode:"wins",points:[40,31],wins:[1,1]})'),1); // (level on games: the fewer points)
  // …and in a series played for points, by the fewest points alone; level, nobody
  assert.equal(h.run('matchLeader({winner:null,best_of:5,series_mode:"points",points:[40,31],wins:[2,1]})'),1);
  assert.equal(h.run('matchLeader({winner:null,best_of:5,series_mode:"points",points:[31,31],wins:[2,1]})'),null);
  assert.equal(h.run('matchLeader({winner:null,best_of:null,points:[31,31],wins:[1,1]})'),null);assert.equal(h.run('matchLeader({winner:null,points:[],wins:[]})'),null);
  assert.equal(h.run('matchLeader({winner:null,best_of:null,points:[12,30,8],wins:[1,2,0]})'),1); // (a table of three)
  // the trophy stands where the winner's avatar would: yellow (the "you" look) only when the winner is you
  const theirs=row({winner:1});
  assert.match(theirs,/<span class="mh-player"><span class="mh-ava">[^]*?Ann<\/b>/);assert.match(theirs,/<span class="mh-player won"><span class="mh-ava">[^]*?Bo<\/b>/);assert.doesNotMatch(theirs,/mh-player won you/);
  const mine=row({winner:0});
  assert.match(mine,/<span class="mh-player won you"><span class="mh-ava">[^]*?Ann<\/b>/);assert.doesNotMatch(mine,/mh-player won"/);
  assert.match(row({winner:1,viewer:null}),/<span class="mh-player won"><span class="mh-ava">/); // (a match you were not in)
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(css,/\.mh-player\.won\.you \{\n  --fill: var\(--p3\);\n  --stroke: var\(--paper\);\n\}/);assert.doesNotMatch(css,/\.mh-player\.won \{/);
  // (Aces: its record cards answer a pointer as the other buttons do, and its strip's tabs lift; a press still gives)
  assert.match(css,/  \.list-item:is\(button\):hover,\n  button\.record-card:hover \{\n    transform: translate\(-0\.15rem, -0\.15rem\);\n    box-shadow: 0\.3rem 0\.3rem 0 var\(--shadow\);/);
  assert.match(css,/@media \(hover: hover\) \{\n  \.aces-tab:hover:where\(:not\(\.on\)\) \{\n    transform: translateY\(-0\.2rem\) scale\(1\.06\);\n  \}\n\}\n\.aces-tab:active \{/);
});
test('every match on the Match history page is drawn as a whole card, not only the first',()=>{
  const h=harness();
  const match=(id)=>({id,lobby_name:'Table '+id,names:['Ann','Bo'],viewer:0,winner:0,points:[3,9],wins:[1,0],status:'finished',rounds:[{round:1,scores:[3,9],winner:0,ended_at:1}],updated_at:1});
  const html=h.run(`${JSON.stringify([match('a'),match('b'),match('c')])}.map((match) => matchArticleHtml(match)).join("")`);
  assert.equal((html.match(/<article class="panel c-fw">/g)||[]).length,3);assert.equal((html.match(/class="meta"/g)||[]).length,3);
});

test('Match history draws a card\'s table lazily: its head at once, its games a part at a time as it nears the screen',()=>{
  const h=harness();
  const match=(id,games)=>({id,lobby_name:'Table '+id,names:['Ann','Golfbot'],solo:true,viewer:0,winner:null,points:[games*3,games*9],wins:[games,0],status:'ended',updated_at:1,
    rounds:Array.from({length:games},(_,i)=>({round:i+1,scores:[3,9],winner:0,ended_at:1}))});
  h.run(`historyLists.solo={matches:${JSON.stringify([match('a',4),match('b',45),match('c',4)])},offset:null}`);
  const html=h.run('historyPaneHtml("solo")');
  // the first couple of cards whole when they are short; a long one, and any further down, with the room for its table held
  assert.equal((html.match(/<article class="panel c-fw">/g)||[]).length,3);assert.equal((html.match(/<thead>/g)||[]).length,1);
  assert.equal((html.match(/<tr><th scope="row">\d+<\/th>/g)||[]).length,4);
  assert.match(html,/<div class="match-lazy" data-match-body="b" data-keep="match:b:45" style="min-height:\d+px"><p class="loading">Loading games…<\/p><\/div>/);
  assert.match(html,/data-match-body="c" data-keep="match:c:4"/);assert.doesNotMatch(html,/data-match-body="a"/);
  // (every card still has its name, its chips and its winner at once)
  assert.equal((html.match(/class="match-winner"/g)||[]).length,3);assert.equal((html.match(/class="meta"/g)||[]).length,3);
  // the table goes in a part at a time: its head and first games, then each next part as a table of its own
  // under it with the first one's columns, the last with the totals
  const made=[];
  const el={dataset:{matchBody:'b'},isConnected:true,style:{minHeight:'9px'},offsetHeight:0,innerHTML:'',wrap:null,
    querySelector(what){if(what==='.table-wrap') return this.wrap; if(what==='table') return {};return null;}};
  const wrap={insertAdjacentHTML:(where,part)=>{assert.equal(where,'beforeend');made.push(part);},querySelectorAll:()=>[],
    querySelector:()=>({offsetWidth:300,getBoundingClientRect:()=>({width:300}),querySelectorAll:()=>[40,90,90,80].map(width=>({getBoundingClientRect:()=>({width})}))})};
  assert.equal(h.run('fillMatchRows')(el),false);
  assert.match(el.innerHTML,/^<div class="table-wrap"><div><table class="match-table"><thead>/);assert.doesNotMatch(el.innerHTML,/tfoot|match-rows/);
  assert.equal((el.innerHTML.match(/<tr><th scope="row">/g)||[]).length,20);
  el.wrap=wrap;
  assert.equal(h.run('fillMatchRows')(el),false);assert.equal(el.dataset.filled,undefined);assert.equal(el.style.minHeight,'9px');
  assert.match(made[0],/^<div class="match-rows" style="contain-intrinsic-block-size:auto \d+px;width:300px"><table class="match-table match-part"><colgroup><col style="width:40px"><col style="width:90px"><col style="width:90px"><col style="width:80px"><\/colgroup><tbody><tr><th scope="row">21<\/th>/);
  assert.doesNotMatch(made[0],/thead|tfoot/);assert.equal((made[0].match(/<tr><th scope="row">\d/g)||[]).length,20);
  assert.equal(h.run('fillMatchRows')(el),true);assert.equal(el.dataset.filled,'');assert.equal(el.style.minHeight,'');
  assert.match(made[1],/<th scope="row">41<\/th>[^]*<th scope="row">45<\/th>[^]*<tfoot><tr><th scope="row">Total<\/th>/);assert.equal(made.length,2);
  // (a card that has left the page, or whose match is no longer listed, is dropped)
  assert.equal(h.run('fillMatchRows')({dataset:{matchBody:'b'},isConnected:false}),true);assert.equal(h.run('fillMatchRows')({dataset:{matchBody:'zz'},isConnected:true}),true);
  // a page drawn again leaves a table that was drawn into its card as it is (and any other node is patched as ever)
  const kept=h.run(`(()=>{const node=(keep,equal=false)=>({nodeType:1,nodeName:"DIV",dataset:{keep},attributes:[],touched:false,isEqualNode(){this.touched=true;return equal;},hasAttribute:()=>true,getAttribute:()=>null,setAttribute(){},childNodes:[],replaceWith(){this.touched=true;}});
    const drawn=node("match:b:45"),again=node("match:b:45"),other=node("match:b:45"),grown=node("match:b:46",true);morph(drawn,again);morph(other,grown);return [drawn.touched,other.touched];})()`);
  assert.deepEqual([...kept],[false,true]);
  // a match's own sheet does the same with a long match, and draws a short one whole
  assert.match(h.run(`matchArticleHtml(${JSON.stringify(match('d',45))},true,20)`),/class="match-lazy" data-match-body="d"/);
  assert.match(h.run(`matchArticleHtml(${JSON.stringify(match('e',20))},true,20)`),/^<p class="match-winner">[^]*<div class="table-wrap"><table class="match-table"><thead>[^]*<tfoot>/);
});
test('a rule\'s parts in the stats tables are marked in the table itself (no :has() rule that restyles the whole page)',()=>{
  const h=harness();
  const entry={profile:{label:'Ann'},all:{known_activation_games:3,rule_activations:[{name:'Royal pairs',rate:.5,games:2,win_rate:.5,subrules:[{name:'Kings',rate:.2,games:1,win_rate:1},{name:'Queens',rate:.2,games:1,win_rate:0}]},{name:'Beggars',rate:.1,games:1,win_rate:0}]}};
  const html=h.run(`ruleActivationsHtml(${JSON.stringify(entry)},"all")`);
  assert.match(html,/<tr class="has-parts"><th>Royal pairs<\/th>/);assert.match(html,/<tr class="sub-rule"><th>[^]*?Kings<\/th>/);assert.match(html,/<tr class="sub-rule sub-last"><th>[^]*?Queens<\/th>/);
  assert.match(html,/<tr><th>Beggars<\/th>/);
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8').replace(/\/\*[^]*?\*\//g,'');
  assert.doesNotMatch(css,/:has\(\s*\+|:has\(\s*tfoot/);
});

test('Pool\'s caustics drift inside a still sheet the size of the screen, and the emote bar sits over any lifted card',()=>{
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8').replace(/\/\*[^]*?\*\//g,'');
  // nothing pinned to the screen is larger than it or moving: on an iPhone that stranded the tab bar part way up the page
  assert.doesNotMatch(css,/body::(before|after)/);
  const sheet=css.match(/:root\[data-theme="pool"\] #caustics \{([^}]*)\}/)[1];
  assert.match(sheet,/position: fixed;/);assert.match(sheet,/inset: 0;/);assert.match(sheet,/overflow: hidden;/);assert.match(sheet,/pointer-events: none;/);assert.doesNotMatch(sheet,/animation/);
  const layers=css.match(/#caustics::before,\s*:root\[data-theme="pool"\] #caustics::after \{([^}]*)\}/)[1];
  assert.match(layers,/position: absolute;/);assert.match(layers,/animation: caustics /);
  assert.match(fs.readFileSync(path.join(__dirname,'index.html'),'utf8'),/<div id="caustics" aria-hidden="true"><\/div>/);
  const z=(rule)=>Number(css.match(new RegExp(rule.replace(/[.]/g,'\\.')+' \\{[^}]*?z-index: (\\d+);'))[1]);
  assert.ok(z('.emote-pop')>z('.slot.dragging'));assert.ok(z('.slot.dragging')>z('.slot.returning'));assert.ok(z('.emote-pop')<z('.flyer'));
});

test('an offline friend is greyed in its colors, not by a filter, and a wide avatar is drawn to fit beside a name',()=>{
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  // (Safari on iPhone can leave a filtered sticker undrawn, or where it used to be)
  const rules=[...css.matchAll(/\.friend-row\.offline \.friend-ava \{([^}]*)\}/g)].map((m)=>m[1]);
  assert.equal(rules.length,2);
  for(const rule of rules){assert.doesNotMatch(rule,/filter|opacity:/);assert.match(rule,/--fill:/);assert.match(rule,/--stroke:/);}
  assert.match(css,/@supports \(color: oklch\(from red l c h\)\) \{\s*\.friend-row\.offline \.friend-ava \{/);
  const h=harness();
  h.run('avatars=[{id:"tortoise",icon:"tortoise.fill"},{id:"fork",icon:"fork.knife"}]');
  const across=(id)=>h.run(`ICONS[avatarIcon("${id}")].b[2]`);
  // a narrow one at the size asked for; a wide one smaller, as wide as the column lets it be
  assert.equal(h.run('avatarFit("fork",34,4.6)'),34);
  const fitted=h.run('avatarFit("tortoise",34,4.6)');
  assert.ok(fitted<34);assert.ok(across('tortoise')*fitted/1000<=4.6);assert.ok(across('tortoise')*(fitted+1)/1000>4.6);
  h.run(`homeData.friends={signed_in:true,incoming:[],outgoing:[],friends:[{id:'account:a',unique_name:'a',display_name:'Ann',avatar:'tortoise',status:'offline',last_seen:1},{id:'account:b',unique_name:'b',display_name:'Bo',avatar:'fork',status:'online'}]}`);
  const html=h.run('friendsHtml()');
  const widths=[...html.matchAll(/<span class="friend-ava">[^]*?<svg[^>]*style="width:([\d.]+)rem/g)].map((m)=>Number(m[1]));
  assert.equal(widths.length,2);
  // (each is its glyph and the room its outline takes: none much wider than the column)
  assert.ok(widths.every((w)=>w<5.6),String(widths));
});

test('Puzzle Rush: only its player asks for the next puzzle, never someone watching their table',()=>{
  const h=harness();
  h.run(`globalThis.asked=0; startRulePuzzle=()=>{asked++}; setTimeout=(fn)=>fn(); haptic=()=>{}; board.signatures={};
    globalThis.raceHolder=document.createElement('div');
    globalThis.raced=(spectator)=>{board.raceNext=null;state={id:'t',status:'finished',spectator,puzzle:{count:2,race:{status:'running'}}};
      renderRacePuzzle(raceHolder,{count:2,last:{race_points:3,best:true},race:{status:'running'}});return asked}`);
  // (a spectator who asked would be dealt a puzzle of their own, against PuzzleBot, and leave the table they watch)
  assert.equal(h.run('raced(true)'),0);
  assert.equal(h.run('raced(false)'),1);
});

test('Rule Puzzle levels take 2 more points each 10 levels: the server\'s curve, worked out the same way here',()=>{
  const h=harness();
  const curve='{per_level:10,level_step:2,levels_per_step:10}';
  const at=(points)=>JSON.parse(h.run(`JSON.stringify(pzLevelAt(${points},${curve}))`));
  // levels 1 to 10: 10 points each; 11 to 20: 12; 21 on: 14 (as rule_puzzles.level_of has it)
  assert.deepEqual([0,9,10,99,100,111,112,219,220,233,234,235].map((points)=>at(points).level),[1,1,2,10,11,11,12,20,21,21,22,22]);
  assert.deepEqual(at(105),{level:11,at:5,need:12});assert.deepEqual(at(99),{level:10,at:9,need:10});assert.deepEqual(at(225),{level:21,at:5,need:14});
  // (a curve without a step, as from a server before it: 10 a level throughout)
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(pzLevelAt(235,{per_level:10}))')),{level:24,at:5,need:10});
  // the bar counts to its own level's points
  const html=h.run(`puzzleLevelHtml({total:105,earned:0,${curve.slice(1,-1)}},false)`);
  assert.match(html,/data-pz-left>7 more points to level up!<\/p>/);assert.match(html,/aria-label="Rule Puzzle level 11" aria-valuemin="0" aria-valuemax="12" aria-valuenow="5"/);assert.match(html,/aria-label="Level 11"/);
});
test('Rule Puzzle progress: the points earned take the verdict\'s place, the level and its bar are drawn as they stand, and each result plays once',()=>{
  const h=harness();
  h.run(`fitSummary=()=>{}; globalThis.cues=[]; haptic=kind=>cues.push(kind); globalThis.played=[]; playPuzzleLevel=(meter,progress)=>played.push(progress.total+':'+progress.earned);
    globalThis.resultHolder=document.createElement('div'); board.signatures={};board.sawPlay=true;
    state={id:'table',names:['Me','PuzzleBot']};`);
  // (the harness's elements find nothing: the meter is looked for by what was drawn)
  h.run(`resultHolder.querySelector=(selector)=>selector==='[data-pz-level]'&&/data-play="1"/.test(resultHolder.innerHTML)?{dataset:{play:'1'}}:null`);
  const draw=(count,total,earned)=>h.run(`renderRulePuzzle(resultHolder,{rule:'holdem',count:${count}},
    {best:${earned === 3},top3:${earned > 0},score:9,bot:20,progress:{total:${total},earned:${earned},per_level:10}});
    resultHolder.innerHTML`);
  const text=(html)=>html.replace(/<[^>]+>/g,'');
  const gain=draw(1,9,1);
  // what this puzzle earned, where "Incorrect" was; then the level, above the note on how a move is judged
  assert.match(gain,/<div class="ready-tiles"><div class="ready-tile c-p4 pz-earned" data-pz-earned><span class="tile-points">[^]*?data-t="\+"[^]*?data-t="1"[^]*?class="stk idle pts" data-t="pts"[^]*?<span class="name">Earned<\/span><\/span><\/div>/);
  // (nothing small under a tile; and the panel's stickers drift as stickers do: the numbers, the level)
  assert.doesNotMatch(gain,/tile-tally|This puzzle|7 days/);
  assert.match(gain,/<span class="pz-level-word"><span class="stk idle" data-t="level" style="--ix:/);assert.doesNotMatch(gain.slice(gain.indexOf('summary-panel')),/class="stk(?: pts)?" data-t/);
  assert.doesNotMatch(gain,/pz-verdict/);
  assert.ok(gain.indexOf('pz-note')<gain.indexOf('summary-panel'));assert.ok(gain.indexOf('class="ready-tiles"')<gain.indexOf('data-pz-level'));
  // the bar as it stands, with how far the next level is over it and the level at its end
  assert.match(gain,/<div class="pz-level" data-play="1" data-pz-level>\s*<div class="pz-level-bar">\s*<p class="pz-level-label" data-pz-left>1 more point to level up!<\/p>\s*<div class="pz-level-track" role="progressbar" aria-label="Rule Puzzle level 1" aria-valuemin="0" aria-valuemax="10" aria-valuenow="9"><span class="pz-level-fill" style="--pz-to:0\.9"><\/span><\/div>/);
  assert.match(gain,/<span class="pz-level-badge c-p3" role="img" aria-label="Level 1"><span class="pz-level-word">[^]*?data-t="level"[^]*?<span class="pz-level-num" data-pz-num>[^]*?data-t="1"/);
  const rollover=draw(2,12,3);
  assert.match(rollover,/data-pz-left>8 more points to level up!</);assert.match(rollover,/aria-label="Level 2"/);assert.match(rollover,/class="pz-level-fill" style="--pz-to:0\.2"/);
  assert.match(text(rollover.match(/pz-earned[^]*?<\/div>/)[0]),/\+3pts/);
  // the same result drawn again is not played again; one with no points is not played at all (and says 0, in red)
  h.run('board.signatures={};');
  assert.doesNotMatch(draw(2,12,3),/data-play/);
  const none=draw(3,12,0);
  assert.doesNotMatch(none,/data-play/);assert.match(none,/<div class="ready-tile c-p2 pz-earned" data-pz-earned>/);assert.match(text(none.match(/pz-earned[^]*?<\/div>/)[0]),/^[^+]*0pts/);
  // (a bar with nothing in it yet: the filling is there, at its least, a circle at the bar's start)
  assert.match(draw(4,20,1),/class="pz-level-fill" style="--pz-to:0"/);assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'style.css'),'utf8'),/\.pz-level-fill\.empty/);assert.match(h.run('resultHolder.innerHTML'),/data-pz-left>10 more points to level up!</);
  assert.equal(h.run('cues.join()'),'snap,win,lose,win');
  assert.deepEqual([...h.run('played')],['9:1','12:3','20:1']);
  // without points kept (no progress told), the verdict stands as it did
  h.run('board.signatures={};');
  const plain=h.run(`renderRulePuzzle(resultHolder,{rule:'holdem',count:9},{best:false,top3:false,score:9,bot:20});resultHolder.innerHTML`);
  assert.match(plain,/pz-verdict[^]*?<span class="name">Incorrect<\/span>/);assert.doesNotMatch(plain,/pz-earned|data-pz-level/);
});

test('a rule puzzle result lists the best three moves by margin against PuzzleBot (lower is better), each by its place, and marks yours',()=>{
  const h=harness();
  h.run('fitSummary=()=>{}'); // (the sheet is fitted to a screen this harness has none of)
  const draw=(last)=>h.run(`(()=>{board.signatures={};board.summaryHidden=false;board.resultShown={at:0};board.el=document.createElement('div');
    state={names:['Me','PuzzleBot'],viewer:0,puzzle:{kind:'move',rule:'holdem',count:3}};const holder=document.createElement('div');
    renderRulePuzzle(holder,state.puzzle,${JSON.stringify(last)});return holder.innerHTML;})()`);
  const top=[{text:'Swap discard (7♣) with top left card',value:-12.5,place:1,yours:false},{text:'Go fish',value:-4,place:2,yours:false},{text:'Flip top right card, then decide',value:3.2,place:3,yours:false}];
  const mine=(n)=>top.map((row,i)=>({...row,yours:i===n}));
  const base={score:9,bot:20,margin:-11,rule:'holdem',best:false,top3:false,loss:8.5,expected:-4,best_expected:-12.5,stats:{}};
  // each row: its kind, the line over it (only your own move has one), the move, and its margin
  const labels=(html)=>[...html.matchAll(/<div class="pz-move (\w+)">[^]*?<div class="grow">(?:<small>([^<]*)<\/small>)?<b>([^<]*)<\/b>[^]*?<span class="pz-move-pts">([^<]*)</g)].map((m)=>[m[1],m[2]||'',m[3],m[4]]);
  // what stands by a row that is not yours: its place among the moves (no trophy for the best)
  const marks=(html)=>[...html.matchAll(/<span class="pz-move-mark" role="img" aria-label="([^"]*)"><span class="pz-move-place">(\d)</g)].map((m)=>[m[1],m[2]]);
  // what stands by your own: a tick, a dash or a cross
  const sign=(html)=>{const at=html.match(/<span class="pz-move-mark">(<svg[^]*?<\/svg>)/)[1];const still=(text)=>text.replace(/ style="[^"]*"/g,'');return ['checkmark.circle.fill','minus.circle.fill','xmark.circle.fill'].find((name)=>still(at)===still(h.run(`icon('${name}',26)`)));};
  // the best move made: a tick on the first of the three
  const best=draw({...base,best:true,top3:true,loss:0,expected:-12.5,top:mine(0),place:1,moves:9,value:-12.5,played:top[0].text,better:null});
  assert.deepEqual(labels(best),[['good','Best move · Your move',top[0].text,'-12.5 pts'],['other','','Go fish','-4 pts'],['other','',top[2].text,'+3.2 pts']]);
  assert.match(best,/You 9 pts · PuzzleBot 20 pts/);assert.match(best,/Lower is better!/);
  assert.deepEqual(marks(best),[['2nd best','2'],['3rd best','3']]);assert.equal(sign(best),'checkmark.circle.fill');
  assert.doesNotMatch(best,/Your move was/); // (no line under the moves saying where yours came: its row says)
  // the second best: among the three, with a gray dash (not the best move, but no mistake)
  // what the result is called: the word over it, the sentence a screen reader has, and its tile
  const called=(html)=>[html.match(/<h2[^>]*aria-label="([^"]*)"/)?.[1],html.match(/<div class="ready-tile c-p\d pz-verdict( near)?">/)?.[1]?.trim()||'',html.match(/pz-verdict[^>]*>[^]*?<span class="name">([^<]*)</)[1]];
  assert.deepEqual(called(best),['Correct: you found the best move','','Correct']);
  const second=draw({...base,top3:true,top:mine(1),place:2,moves:9,value:-4,played:'Go fish',better:top[0].text});
  assert.deepEqual(labels(second).map((row)=>row.slice(0,2)),[['other',''],['near','2nd best · Your move'],['other','']]);
  assert.deepEqual(marks(second),[['Best move','1'],['3rd best','3']]);assert.equal(sign(second),'minus.circle.fill');
  assert.doesNotMatch(second,/trophy|pz-move-place first/);
  assert.deepEqual(called(second),['Almost: your move was one of the best three','near','Almost']);
  assert.equal(second.match(/pz-verdict near"><span class="tile-points">[^]*?(<svg[^]*?<\/svg>)/)[1].replace(/ style="[^"]*"/,''),h.run(`icon('minus.circle.fill',34)`).replace(/ style="[^"]*"/,'')); // (it drifts, as the panel's stickers do)
  const third=draw({...base,top3:true,top:mine(2),place:3,moves:9,value:3.2,played:top[2].text,better:top[0].text});
  assert.deepEqual(labels(third).map((row)=>row.slice(0,2)),[['other',''],['other',''],['near','3rd best · Your move']]);assert.equal(sign(third),'minus.circle.fill');
  // a move outside the three: its own line under them, with its place among all the moves
  const off=draw({...base,top,place:7,moves:9,value:10,played:'Swap discard (7♣) with bottom right card',better:top[0].text});
  assert.deepEqual(labels(off).map((row)=>[row[0],row[1],row[3]]),[['other','','-12.5 pts'],['other','','-4 pts'],['other','','+3.2 pts'],['bad','Your move · #7 of 9','+10 pts']]);
  assert.deepEqual(marks(off),[['Best move','1'],['2nd best','2'],['3rd best','3']]);assert.equal(sign(off),'xmark.circle.fill');
  assert.deepEqual(called(off),['Incorrect: there was a better move','','Incorrect']);
  // going fish the second best move, then the card put in its worst place: told as one move on a line of its own,
  // with no place (the puzzle is wrong)
  const fished=draw({...base,top,place:null,moves:9,value:0.1,played:'Go fish then discard draw (K♠)',better:top[0].text});
  assert.deepEqual(labels(fished).map((row)=>[row[0],row[1],row[2],row[3]]).at(-1),['bad','Your move','Go fish then discard draw (K♠)','+0.1 pts']);
  assert.equal(labels(fished).length,4);assert.equal(sign(fished),'xmark.circle.fill');
  assert.deepEqual(called(fished),['Incorrect: there was a better move','','Incorrect']);
  // (the word over each: Correct!, Almost! for one of the best three, Incorrect! for the rest)
  const word=(html)=>html.match(/<span class="word" aria-hidden="true">([^]*?)<\/span>(?:<small|<\/h2>)/)[1].replace(/<span class="result-ico[^]*?<\/svg><\/span>/g,'').replace(/<[^>]*>/g,'').replace(/\s+/g,''); // (letter by letter: the gap between two words is not a letter)
  assert.deepEqual([best,second,third,off].map(word),['Correct!','Almost!','Almost!','Incorrect!']);
  // a move told in pieces: each card it means is a little hand with that card marked, in its
  // owner's color, then what the card is if it shows (the words alone stay, for a screen reader).
  // A card named has its suit's symbol, the sticker that heads the suit on the Your Deck page:
  // its cards' colors (the suit's own as the outline, High contrast cards' when they are on)
  const pieces=[{...top[0],text:'Swap discard (7♣) with top left card (K♥)',parts:['Swap discard (',{card:'7♣'},')',' with ',{owner:0,slot:0,card:'K♥'}]},
    {...top[1],text:'Bonus swap: bottom right card (J♠) with PuzzleBot’s top middle card (2♦)',parts:['Bonus swap: ',{owner:0,slot:5,card:'J♠'},' with ','PuzzleBot’s ',{owner:1,slot:1,card:'2♦'}]},
    {...top[2],parts:['Flip ',{owner:0,slot:2,card:null},' then swap with discard (',{card:'7♣'},')']}];
  const drawn=draw({...base,top:pieces,place:7,moves:9,value:10,played:'Go fish',played_parts:['Go fish'],better:pieces[0].text});
  const hand=(color,on)=>`<span class="mini-hand ${color}" aria-hidden="true">${[0,1,2,3,4,5].map((i)=>i===on?'<i class="on"></i>':'<i></i>').join('')}</span>`;
  const suit=(rank,key)=>`<span class="pz-card suit-${key}">${rank}${h.run(`icon(SUIT_ICON.${key},12,{idle:false,sw:1.4})`)}</span>`;
  assert.match(suit('7','C'),/<svg class="ico"/); // (a sticker: its rough edge and its shadow)
  assert.ok(drawn.includes(`<b aria-label="Swap discard (7♣) with top left card (K♥)">Swap discard (${suit('7','C')}) with <span class="pz-spot">${hand('c-p1',0)} (${suit('K','H')})</span></b>`),drawn);
  assert.ok(drawn.includes(`Bonus swap: <span class="pz-spot">${hand('c-p1',5)} (${suit('J','S')})</span> with PuzzleBot’s <span class="pz-spot">${hand(h.run('colorFor(1)'),1)} (${suit('2','D')})</span></b>`));
  assert.doesNotMatch(drawn.replace(/aria-label="[^"]*"/g,''),/[♠♥♦♣]/);
  const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(sheet,/\.pz-card \{[^}]*--suit: var\(--ink\);\s*--stroke: var\(--suit\);\s*--fill: #e7e7e7;/);
  // (the same colors as the Your Deck page's suit heads, suit for suit)
  const head=(rule)=>(sheet.match(rule)||[])[1]?.replace(/\s+/g,' ');
  assert.equal(head(/\n\.pz-card:is\(\.suit-H, \.suit-D\) \{([^}]*)\}/),head(/\.deck-suit\.suit-D \.deck-suit-head \{([^}]*)\}/));
  assert.equal(head(/\n:root\.contrast-cards \.pz-card\.suit-C \{([^}]*)\}/),head(/\n:root\.contrast-cards \.deck-suit\.suit-C \.deck-suit-head \{([^}]*)\}/));
  assert.match(sheet,/\.pz-card:is\(\.suit-H, \.suit-D\) \{\s*--suit: var\(--red\);/);
  assert.match(sheet,/:root\.contrast-cards \.pz-card\.suit-D \{\s*--suit: #e8782a;/);assert.match(sheet,/:root\.contrast-cards \.pz-card\.suit-C \{\s*--suit: #3f7fd6;/);
  // (the dash by a second or third best move of yours is gray; there is no trophy's yellow)
  assert.match(sheet,/\.pz-move\.near \.pz-move-mark \{\s*--fill: var\(--gray\);/);assert.doesNotMatch(sheet,/\.pz-move-place\.first/);
  assert.match(sheet,/\.pz-verdict\.near \.tile-points \{\s*--fill: var\(--gray\);/);
  // (a face-down card is not named: the flip and what follows it are told as the one move)
  assert.ok(drawn.includes(`>Flip <span class="pz-spot">${hand('c-p1',2)} card</span> then swap with discard (${suit('7','C')})</b>`));
  // (a hyphen in a move's words is no place to break the line)
  assert.match(h.run(`moveWords(['Swap discard with face-down ',{owner:0,slot:1,card:null}])`),/^Swap discard with face\u2011down <span class="pz-spot">/);assert.ok(drawn.includes('>Go fish</b>'));
  // how a move is judged: a note under the moves, in their card; none in the panel
  assert.match(drawn,/<\/div><p class="pz-note">Judged on average margin vs PuzzleBot, so luck is ruled out\. Lower is better!<\/p><\/figure>/);
  assert.match(drawn,/<small>on avg<\/small>/);assert.doesNotMatch(drawn,/<small>on average/);
  assert.doesNotMatch(drawn.slice(drawn.indexOf('summary-panel')),/pz-note/);
  // your two scores, where there was an accuracy: how often the best move, how often one of the
  // best three, each over all time (a dash with nothing to go on), and nothing small under them
  const tiles=(html)=>[...html.matchAll(/<div class="ready-tile (c-p[13])"><span class="tile-points">([^]*?)<\/span><span class="who"><span class="name">([^<]*)<\/span><\/span><\/div>/g)]
    .map((m)=>[m[1],m[2].replace(/<[^>]*>/g,''),m[3]]);
  assert.deepEqual(tiles(best),[['c-p1','–','Best move'],['c-p3','–','Top 3 move']]);assert.doesNotMatch(best,/tile-tally|7 days|This puzzle/);
  const scored=draw({...base,top,place:7,moves:9,value:10,played:'Go fish',stats:{all:{puzzles:8,best:3,best_score:37.5,top3:6,top3_of:8,top3_score:75},week:{puzzles:2,best:1,best_score:50,top3:2,top3_of:2,top3_score:100}}});
  assert.deepEqual(tiles(scored),[['c-p1','38%','Best move'],['c-p3','75%','Top 3 move']]);assert.doesNotMatch(scored,/7 days/);
  assert.match(scored,/<p class="summary-match">Puzzle 3<\/p>/);
  // (the rule it was about follows the puzzle's number, and the moves' card has only its caption)
  h.run(`globalThis.keptCatalog=catalog;catalog=[{key:"holdem",name:"Hold 'em"}]`);
  assert.match(draw({...base,top,place:1,moves:9,value:-3,played:top[0].text}),/<p class="summary-match">Puzzle 3 · Hold &#39;em<\/p>/);
  h.run('catalog=keptCatalog');
  assert.match(scored,/<figure class="eval-chart pz-review c-p4"><div class="pz-move/);assert.doesNotMatch(scored,/figcaption/);assert.doesNotMatch(scored,/Your scores/);assert.doesNotMatch(scored,/accuracy/i);
  // (and How puzzles work tells of the two scores)
  h.run('rulePuzzleHelpSheet()');
  const help=h.nodes.get('sheet').innerHTML;
  assert.match(help,/Scores<\/h2>/);assert.match(help,/<b>best move score<\/b> is how often you made the best move/);assert.match(help,/<b>top 3 move score<\/b> is how often your move was one of the best three/);
  // (kept short, and it says the rule in play need not be what the best move ends on)
  assert.match(help,/<b>One rule<\/b> is in play\. It may or may not be active in the best move(&#39;|')s final hand\./);
  assert.match(help,/the best is Correct, 2nd or 3rd is Almost, anything else is Incorrect/);
  // (the difficulties, and what each earns for the best, 2nd and 3rd best move, in a table under the scores: its words aside)
  const pays=help.match(/<div class="tally pz-pays">(?:<div[^>]*>[^]*?<\/div>)*<\/div>/)[0];
  assert.deepEqual([...pays.matchAll(/pz-diff (\w+)">[^<]*<\/span><\/span><b>([^<]*)<\/b>/g)].map((row)=>row[1]+' '+row[2]),['easy 3·1·1','medium 3·1·1','hard 4·2·1','expert 5·2·1','impossible 10·3·1']);
  assert.match(help,/Puzzles get <b>harder<\/b> as you level up:/);
  assert.ok(help.replace(pays,'').replace(/<svg[^]*?<\/svg>/g,'').replace(/<[^>]*>/g,' ').split(/\s+/).length<170);
  assert.doesNotMatch(help,/accuracy/i);
  // (moves as good as each other share a place)
  const tied=draw({...base,top:[{...top[0],yours:true},{...top[1],place:1},top[2]],place:1,moves:9,value:-12.5,played:top[0].text});
  assert.deepEqual(labels(tied).map((row)=>row[1]),['Best move · Your move','','']);
  assert.deepEqual(marks(tied),[['Best move','1'],['3rd best','3']]);
});

test('the results leaderboard ranks each player, tied margins sharing a place, and more rows load after the first',()=>{
  const h=harness();
  const board=[{name:'Ann',score:9,id:'browser:a',attempts:3},{name:'Bo',score:5,id:'account:b',attempts:1},{name:'Cy',score:5,id:'browser:c',attempts:12},{name:'Di',score:1}];
  const ranked=h.run(`puzzleRowsHtml({board:${JSON.stringify(board)}},30,{ranked:true})`);
  assert.deepEqual([...ranked.matchAll(/<span class="pb-rank">(\d+)<\/span>/g)].map((m)=>m[1]),['1','2','2','4']);
  assert.equal((ranked.match(/data-stats-player=/g)||[]).length,3);
  // under each name, in the secondary text color, how many tries they have had (none known: no line)
  assert.deepEqual([...ranked.matchAll(/<span class="pb-who"><span class="pb-name">([^<]*)<\/span>(?:<small class="pb-tries">([^<]*)<\/small>)?<\/span>/g)].map((m)=>[m[1],m[2]]),[['Ann','3 tries'],['Bo','1 try'],['Cy','12 tries'],['Di',undefined]]);
  assert.match(fs.readFileSync(path.join(__dirname,'style.css'),'utf8'),/\.pb-tries \{[^}]*color: var\(--gray\);/);
  assert.doesNotMatch(h.run(`puzzleRowsHtml({board:${JSON.stringify(board)}})`),/pb-tries|pb-who/);
  // (the home card's list has no places; a page of more rows is only the new ones)
  assert.doesNotMatch(h.run(`puzzleRowsHtml({board:${JSON.stringify(board)}})`),/pb-rank/);
  const more=h.run(`puzzleRowsHtml({board:${JSON.stringify(board)}},19,{from:2})`);
  assert.deepEqual([...more.matchAll(/<span class="pb-name">([^<]*)/g)].map((m)=>m[1]),['Cy','Di']);
});

// A friend's invite link: the welcome's way in works wherever the link was opened.
test('an invite link welcomes the player with Google\'s button laid over Sign in at once, and says what to do inside another app\'s browser',async()=>{
  const h=harness();h.run('session.account=null;session.google_client_id="id";mounted=0;mountGoogleSignIn=()=>{mounted++;return Promise.resolve(true)};home=()=>{}');
  h.context.fetch=async()=>({ok:true,json:async()=>({unique_name:'nathan',display_name:'Nathan',avatar:'tortoise'})});
  await h.run('arriveByInvite("nathan")');
  const sheet=h.nodes.get('sheet').innerHTML;
  assert.match(sheet,/@nathan invited you to play Golf/);assert.match(sheet,/Sign in to make an account and you'll be friends right away/);
  assert.match(sheet,/data-signin>.*Sign in to play together<\/button><span class="google-cover" data-google-cover/);
  assert.equal(h.run('mounted'),1); // (Google's button over it as soon as the sheet is up, not whenever the Play tab next redraws)
  // an account from before that never chose its unique name chooses it here (friends at once then)
  h.run('session.account={id:"1",unique_name:null}');await h.run('arriveByInvite("nathan")');
  assert.match(h.nodes.get('sheet').innerHTML,/Choose your unique name and you'll be friends/);assert.match(h.nodes.get('sheet').innerHTML,/data-unique-name>/);assert.doesNotMatch(h.nodes.get('sheet').innerHTML,/data-signin/);
  // inside Instagram's browser Google signs nobody in: the link is copied, to open in Safari or Chrome
  h.run('session.account=null;navigator.userAgent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0"');
  await h.run('arriveByInvite("nathan")');
  const inApp=h.nodes.get('sheet').innerHTML;
  assert.match(inApp,/Google doesn't allow signing in from inside Instagram\. Copy the link and open it in Safari or Chrome/);
  assert.match(inApp,/data-copy="https:\/\/example\.test\/golf\/invite\/nathan"/);assert.doesNotMatch(inApp,/data-signin|data-google-cover/);
  let said='';h.context.toastSaid=t=>{said=t;};h.run('toast=t=>toastSaid(t)');
  assert.equal(h.run('canSignIn()'),false);await h.run('signIn()');assert.match(said,/from inside Instagram\. Open Golf in Safari or Chrome/);
  // Safari itself, Chrome for iPhone and Golf on the Home Screen are browsers proper; an app's own is not
  h.run('navigator.userAgent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"');assert.equal(h.run('inAppBrowser()'),null);
  h.run('navigator.userAgent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1"');assert.equal(h.run('inAppBrowser()'),null);
  h.run('navigator.userAgent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"');assert.equal(h.run('inAppBrowser()'),'this app');
  h.run('navigator.standalone=true');assert.equal(h.run('inAppBrowser()'),null);h.run('navigator.standalone=false');
  h.run('navigator.userAgent="Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 [FB_IAB/Orca-Android;FBAV/400.0]"');assert.equal(h.run('inAppBrowser()'),'Messenger');
  h.run('navigator.userAgent="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"');assert.equal(h.run('inAppBrowser()'),null);
});

// The end of a Ranked split: the first home screen after it looks back on it, once.
test('a finished split\'s recap: the podium, your place, MMR and records, then on to the next; seen once it is put away',async()=>{
  const h=harness();h.run('session.player_id="account:42";session.csrf_token="tok";page="home"');
  const row=(id,label,avatar,mmr,wins,losses,draws,games)=>({id,label,avatar,mmr,provisional:false,wins,draws,losses,games});
  const me={...row('account:42','Alice','a',1119,16,19,0,{wins:77,draws:2,losses:93}),rank:3};
  const recap={number:1,ended_at:1,players:9,seen:false,preview:false,next:{number:2,starts_at:1,ends_at:Date.now()/1000+13.2*86400},
    top:[row('account:1','Hope','frog',1229,14,4,0,{wins:50,draws:1,losses:30}),row('account:2','Nathan',null,1135,36,29,1,{wins:170,draws:8,losses:148}),row('account:42','Alice','a',1119,16,19,0,{wins:77,draws:2,losses:93})],me};
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>({recap})};};
  await h.run('offerSplitRecap()');
  assert.equal(h.requests.at(-1).url,'/golf/api/split/recap');
  const sheet=h.nodes.get('sheet').innerHTML;
  assert.match(sheet,/<section class="sheet c-fw split-sheet"/);assert.match(sheet,/<h2 id="split-sheet-title">You made the podium!<\/h2>/);assert.match(sheet,/3rd of 9 in Split 1\. Congratulations!/);
  // the headline alone, centered (no trophy over it); the top three as rows of the board in gold,
  // silver and bronze, each with a trophy of its metal, you starred
  assert.match(sheet,/<div class="sheet-head claim-head"><h2 id="split-sheet-title">You made the podium!<\/h2><\/div>/);
  assert.match(sheet,/Top of Split 1/);
  assert.match(sheet,/board-row c-p3 leader-row" style="--i:0"[\s\S]*?Hope<\/span><\/strong><small>Series 14W–4L–0D<\/small><small>Games 50W–30L–1D<\/small>/);
  assert.match(sheet,/board-row c-silver" style="--i:1"[\s\S]*?Nathan/);assert.match(sheet,/board-row c-bronze mine" style="--i:2"[\s\S]*?you-star[\s\S]*?Alice/);
  assert.equal((sheet.match(/lead-rate/g)||[]).length,3);assert.equal((sheet.match(/<span class="rank"><span class="tilt"/g)||[]).length,3);assert.doesNotMatch(sheet,/<span class="rank"><span class="stk/);
  // the new split, in a line: whole weeks as weeks
  assert.match(sheet,/<p class="hint dark split-next">Split 2 has begun · ends in 2 weeks<\/p>/);
  // your own split: final MMR big, then your place, series and games records
  assert.match(sheet,/<section class="panel c-p1 split-you"><p class="split-you-title">[\s\S]*?Your split<\/p>/);
  assert.match(sheet,/<p class="split-place"><b>3rd<\/b> of 9 players<\/p>/);
  assert.match(sheet,/<div class="stat-tiles split-tiles"><div><b>16W–19L–0D<\/b><span>series<\/span><\/div><div><b>77W–93L–2D<\/b><span>games<\/span><\/div><\/div>/);
  assert.match(sheet,/data-sheet-close>[\s\S]*?On to Split 2!/);
  // put away (however): seen, for this player, on the server; and not asked for again this page
  h.run('closeSheet()');
  const seen=h.requests.at(-1);assert.equal(seen.url,'/golf/api/split/recap/seen');assert.deepEqual(JSON.parse(seen.options.body),{split:1,csrf_token:'tok'});
  const asked=h.requests.length;await h.run('offerSplitRecap()');assert.equal(h.requests.length,asked);
  // the winner, and someone further down; one who sat it out sees how the board finished
  h.run('splitRecapSheet('+JSON.stringify({...recap,me:{...me,rank:1}})+')');assert.match(h.nodes.get('sheet').innerHTML,/You won Split 1!<\/h2>[\s\S]*?Top of the board, out of 9\. Congratulations!/);
  h.run('splitRecapSheet('+JSON.stringify({...recap,me:{...me,rank:12}})+')');assert.match(h.nodes.get('sheet').innerHTML,/Split 1 is over!<\/h2>[\s\S]*?You finished 12th of 9\./);
  h.run('splitRecapSheet('+JSON.stringify({...recap,me:null})+')');
  assert.match(h.nodes.get('sheet').innerHTML,/Here's how the board finished\./);assert.match(h.nodes.get('sheet').innerHTML,/You didn't play Ranked in Split 1\. Split 2 is on now/);assert.doesNotMatch(h.nodes.get('sheet').innerHTML,/stat-tiles/);
  // a debug preview is never marked seen
  h.run('splitRecapSheet('+JSON.stringify(recap)+',true)');const before=h.requests.length;h.run('closeSheet()');assert.equal(h.requests.length,before);
  assert.equal(h.run('[1,2,3,4,11,12,13,21,22,23,101,111].map(ordinal).join()'),'1st,2nd,3rd,4th,11th,12th,13th,21st,22nd,23rd,101st,111th');
});

test('a split recap already seen, or none, opens nothing; someone new who sat it out is spared it',async()=>{
  const h=harness();h.run('page="home"');
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>({recap:{number:1,seen:true,me:null,top:[],players:0,next:{number:2,ends_at:0}}})};};
  await h.run('offerSplitRecap()');assert.equal(h.nodes.get('sheet').innerHTML,'');assert.equal(h.requests.length,1);
  const g=harness();g.run('page="home";session.account=null;session.csrf_token="t"');
  g.context.fetch=async(url,options)=>{g.requests.push({url,options});return {ok:true,json:async()=>({recap:{number:1,seen:false,me:null,top:[],players:3,next:{number:2,ends_at:0}}})};};
  await g.run('offerSplitRecap()');assert.equal(g.nodes.get('sheet').innerHTML,'');
  assert.deepEqual(g.requests.map(r=>r.url),['/golf/api/split/recap','/golf/api/split/recap/seen']);
  const n=harness();n.run('page="home"');n.context.fetch=async()=>({ok:true,json:async()=>({recap:null})});
  await n.run('offerSplitRecap()');assert.equal(n.nodes.get('sheet').innerHTML,'');
});

// The server keeps sessions in memory: a page open across a restart has to get one again.
test('a page whose session the server has lost (it was restarted) opens one again and asks once more, with Google\'s button laid out for the new nonce',async()=>{
  const h=harness();h.run('session.csrf_token="old";session.google_nonce="n1";remounted=0;mountGoogleSignIn=()=>{remounted++;return Promise.resolve(true)}');
  const calls=[];let lost=true;
  h.context.fetch=async(url,options)=>{calls.push({url,body:options.body&&JSON.parse(options.body)});
    if(url==='/golf/api/session') return {ok:true,json:async()=>({username:'Player',avatar:null,account:null,room_id:null,csrf_token:'new',google_nonce:'n2'})};
    if(lost){lost=false;return {ok:false,status:401,json:async()=>({detail:'Open the home page to create a session.'})};}
    return {ok:true,json:async()=>({done:true})};};
  assert.deepEqual(await h.run('api("/api/presence","POST",{username:"Alice",csrf_token:"old"})'),{done:true});
  assert.deepEqual(calls.map(c=>c.url),['/golf/api/presence','/golf/api/session','/golf/api/presence']);
  assert.equal(calls[2].body.csrf_token,'new');
  assert.equal(h.run('[session.csrf_token,session.google_nonce,session.username,session.avatar].join()'),'new,n2,Alice,a'); // (this device's name and look stay)
  assert.equal(h.run('remounted'),1);
  // a stale token (another tab of this browser started the session over) is taken the same way
  lost=true;calls.length=0;h.context.fetch=async(url,options)=>{calls.push({url});if(url==='/golf/api/session') return {ok:true,json:async()=>({csrf_token:'newer',google_nonce:'n3'})};
    if(lost){lost=false;return {ok:false,status:403,json:async()=>({detail:'Refresh the page and try again.'})};}return {ok:true,json:async()=>({})};};
  await h.run('api("/api/name","POST",{username:"Al",csrf_token:"new"})');assert.equal(calls.length,3);assert.equal(h.run('session.csrf_token'),'newer');
  // once: a session the server will not give is given up on, with its reason
  h.context.fetch=async()=>({ok:false,status:401,json:async()=>({detail:'Open the home page to create a session.'})});
  await assert.rejects(h.run('api("/api/presence","POST",{})'),/Open the home page/);
});

// Quick Play: a second queue beside Ranked, for casual games played one after another
test('Quick Play sits under Play Ranked in Start a Game, with a queue, count and sub line of its own',()=>{
  const h=harness();
  h.run('startOpen=true;presenceState.queue={status:"off"};presenceState.queue_size=2;presenceState.quick_queue_size=3');
  const html=h.run('startGameHtml()');
  const at=(mark)=>html.indexOf(mark);
  assert.ok(at('data-queue-toggle="ranked"')>0&&at('data-queue-toggle="ranked"')<at('data-queue-toggle="quick"')&&at('data-queue-toggle="quick"')<at('data-nav="solo"'),html);
  assert.match(html,/class="btn c-s4 start-mode" data-queue-toggle="quick">[^]*?Quick Play<span class="sub" id="quick-sub">Nothing at stake!<\/span>/);
  assert.match(html,/id="quick-count" class="badge" hidden/);
  // (and Play Ranked says what it is, too)
  assert.match(html,/Play Ranked<span class="sub" id="queue-sub">Play a series, gain MMR!<\/span>/);
  assert.equal(h.run('queueWaiting()'),5); // (both queues together, on Start a Game's corner and the Play tab)
  // waiting in the Quick Play queue: its sub line says so, Ranked's still says what it is, and Start a Game (closed) names the queue
  h.run('presenceState.queue={status:"waiting",mode:"quick"}');
  assert.equal(h.run('queuedIn("quick")'),true);assert.equal(h.run('queuedIn("ranked")'),false);
  const open=h.run('startGameHtml()');
  assert.match(open,/id="quick-sub">In queue… tap to leave</);assert.match(open,/id="queue-sub">Play a series, gain MMR!<\/span>/);
  h.run('startOpen=false');
  assert.match(h.run('startGameHtml()'),/Start a Game<span class="sub">Quick Play · In queue… tap to leave<\/span>/);
  // the pill names the queue, waiting and with a match found (casual games, not a series)
  assert.match(h.run('queuePillHtml(presenceState.queue)'),/<b>Quick Play<\/b><small>In queue<\/small>[^]*aria-label="Leave the Quick Play queue"/);
  const offer=h.run('queuePillHtml({status:"offer",mode:"quick",opponent:"Bo",accepted:false,lobby:{best_of:null,series_mode:"points",house_rules:true}})');
  assert.match(offer,/aria-label="Quick Play match found"/);assert.match(offer,/vs <span class="queue-who">Bo<\/span><br>Casual games · nothing at stake · House rules/);
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"ranked"})'),/<b>Ranked<\/b>[^]*aria-label="Leave the Ranked queue"/);
  // and is in the orange of the Quick Play button (c-s4), where Ranked's keeps its yellow
  assert.match(h.run('queuePillHtml(presenceState.queue)'),/^<div class="queue-pill quick">/);
  assert.match(offer,/^<div class="queue-pill offer open quick"/);assert.match(offer,/class="btn c-s4 queue-accept" data-queue-reply="accept"/);assert.doesNotMatch(offer,/c-p3/);
  assert.match(h.run('queuePillHtml({status:"offer",mode:"quick",opponent:"Bo",accepted:true})'),/class="btn c-s4 queue-accept" disabled/);
  const ranked=h.run('queuePillHtml({status:"offer",mode:"ranked",opponent:"Bo",accepted:false})');
  assert.match(ranked,/^<div class="queue-pill offer open" /);assert.match(ranked,/class="btn c-p3 queue-accept"/);
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"ranked"})'),/^<div class="queue-pill">/);
});

test('a match found is accepted for a player in the menus; not at a table, in the background, or with the setting off',async()=>{
  const h=harness();
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>url.includes('/respond')?{status:'offer',id:'o1',mode:'quick',opponent:'Bo',accepted:true}:{id:'q1',quick:true,names:['Alice','Bo'],status:'playing'}};};
  h.run('renderQueueBanner=()=>{};renderSocial=()=>{};renderHomeLive=()=>{};enterRoom=(next)=>{globalThis.entered=next;};toast=()=>{}');
  const offer='presenceState.queue={status:"offer",id:"o1",mode:"quick",opponent:"Bo",accepted:false}';
  assert.equal(h.run('prefs.autoAccept'),true); // on until turned off
  assert.match(h.run('prefsHtml()'),/aria-checked="true" data-pref="autoAccept"[^]*?Auto-accept matches[^]*?>On</);
  // at a table (Golfbot, a puzzle): asked as ever
  h.run(`page="room";${offer}`);await h.run('autoAcceptOffer()');assert.equal(h.requests.length,0);
  // in the menus but with Golf in the background: not yet
  h.run('page="home";document.visibilityState="hidden"');await h.run('autoAcceptOffer()');assert.equal(h.requests.length,0);
  // turned off: never
  h.run('document.visibilityState="visible";prefs.autoAccept=false');await h.run('autoAcceptOffer()');assert.equal(h.requests.length,0);
  assert.match(h.run('prefsHtml()'),/aria-checked="false" data-pref="autoAccept"[^]*?Auto-accept matches[^]*?>Off</);
  // on, in the menus, in front: accepted, once
  h.run('prefs.autoAccept=true');await h.run('autoAcceptOffer()');
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].url,'/golf/api/queue/offers/o1/respond');assert.equal(JSON.parse(h.requests[0].options.body).accept,true);
  assert.equal(h.run('presenceState.queue.accepted'),true);
  await h.run('autoAcceptOffer()');h.run(offer);await h.run('autoAcceptOffer()');assert.equal(h.requests.length,1);
  // the other player accepted already: straight to the table
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>url.includes('/respond')?{status:'matched',room_id:'q1'}:{id:'q1',quick:true,names:['Alice','Bo'],status:'playing'}};};
  h.run('presenceState.queue={status:"offer",id:"o2",mode:"ranked",opponent:"Cy",accepted:false}');await h.run('autoAcceptOffer()');
  assert.equal(h.requests[1].url,'/golf/api/queue/offers/o2/respond');assert.equal(h.requests[2].url,'/golf/api/queue/enter');assert.equal(h.run('entered.id'),'q1');
});

test('joining Quick Play posts its queue, and the match found is told as casual games',async()=>{
  const h=harness();
  h.context.fetch=async(url,options)=>{h.requests.push({url,options});return {ok:true,json:async()=>url.includes('/queue/join')?{status:'waiting',mode:JSON.parse(options.body).mode}:{id:'q1',quick:true,names:['Alice','Bo'],status:'playing'}};};
  h.run('renderQueueBanner=()=>{};renderSocial=()=>{};renderHomeLive=()=>{};enterRoom=(next)=>{globalThis.entered=next;};globalThis.toasts=[];toast=(text)=>globalThis.toasts.push(text)');
  await h.run('joinQueue("quick")');
  assert.equal(h.requests[0].url,'/golf/api/queue/join');assert.equal(JSON.parse(h.requests[0].options.body).mode,'quick');
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(presenceState.queue)')),{status:'waiting',mode:'quick'});
  await h.run('joinQueue()'); // (Ranked, as before, when no queue is named)
  assert.equal(JSON.parse(h.requests[1].options.body).mode,'ranked');
  await h.run('enterQueueMatch()');
  assert.equal(h.run('entered.id'),'q1');assert.match(h.run('toasts[0]'),/^Quick Play · casual games/);
});

test('between Quick Play games the next is asked for and accepted as a Ranked rematch is; a lobby closed offers another opponent',()=>{
  const h=harness();
  h.run('fitSummary=()=>{};settleLifted=()=>{};evalChart=()=>"";summaryEmotesHtml=()=>""');
  const draw=(table)=>h.run(`(()=>{board.signatures={};board.summaryHidden=false;board.resultShown={at:0};board.el=document.createElement('div');
    state=${JSON.stringify({id:'q',name:'Quick Play',names:['Me','Bo'],viewer:0,quick:true,rated:false,best_of:null,series_mode:'points',round:3,wins:[1,1],points:[14,17],ready:[false,false],
      history:[{round:1,scores:[6,9],winner:0},{round:2,scores:[8,8],winner:null}],timeline:[],status:'round_over',game:{phase:'over'},avatars:['dog','cat'],...table})};
    renderSummary();return board.el.querySelector('[data-summary]').innerHTML;})()`);
  const between=draw({});
  assert.match(between,/data-action="next_round"[^>]*>[^]*?Rematch</);assert.doesNotMatch(between,/data-action="rematch"|>Ready</);
  assert.match(between,/Quick Play · 2 games played/);
  assert.match(between,/14 total/);assert.match(between,/17 total/); // each game's score, and the running total under each player
  assert.match(draw({ready:[true,false]}),/disabled[^>]*>[^]*?Waiting…</);
  assert.match(draw({ready:[false,true]}),/data-action="next_round" aria-label="Accept rematch"/);
  // the opponent gone: the lobby is closed, with Exit (a sticker over its word, on the left) and Play again
  // (back into the queue for another opponent) as the full button beside it
  const closed=draw({status:'closed',message:'Your opponent left. Play again against someone else, or exit to the menu.'});
  assert.match(closed,/<h2>Lobby closed<\/h2>/);assert.match(closed,/Your opponent left/);
  assert.match(closed,/<div class="summary-actions closed-actions"><button type="button" class="close-btn c-p2" data-leave>[^]*?<span>Exit<\/span><\/button><button type="button" class="btn c-p1 summary-main" data-quick-requeue="quick">[^]*?Play again<\/span><\/button><\/div>/);
  assert.doesNotMatch(closed,/Find another opponent|Back to menu/);
  // (a Ranked table closed stays as it was)
  const ranked=draw({quick:false,rated:true,status:'closed',message:'The other player left.'});
  assert.match(ranked,/<h2>Table closed<\/h2>/);assert.doesNotMatch(ranked,/data-quick-requeue/);
});

test('a tap on a button drawn again under the finger still counts; one that slides onto another control does not',()=>{
  const h=harness();
  const filter=h.listeners.click.find((cb)=>/pressedControl/.test(String(cb)));
  const down=h.listeners.pointerdown.find((cb)=>/lastPress = \{/.test(String(cb)));
  const button=(attrs)=>({tagName:'BUTTON',isConnected:true,attributes:Object.entries(attrs).map(([name,value])=>({name,value})),closest(){return this;}});
  const tap=(pressed,clicked)=>{
    down({pointerId:1,target:pressed,clientX:10,clientY:10});
    if(pressed.redrawn) pressed.isConnected=false; // (the results drawn again between the press and its click)
    let lost=false;
    filter({isTrusted:true,target:clicked,stopImmediatePropagation(){lost=true;},preventDefault(){}});
    return !lost;
  };
  const again=button({'data-action':'next_round',class:'btn summary-main'});
  assert.equal(tap(again,again),true);
  // the other player readied up as this one tapped Rematch: the button is now Accept rematch, which does the same
  assert.equal(tap(Object.assign(button({'data-action':'next_round'}),{redrawn:true}),button({'data-action':'next_round','aria-label':'Accept rematch'})),true);
  // (drawn again as something else, or a press that slid onto another control still there: no click)
  assert.equal(tap(Object.assign(button({'data-action':'next_round'}),{redrawn:true}),button({'data-leave':''})),false);
  assert.equal(tap(button({'data-action':'next_round'}),button({'data-action':'next_round'})),false);
});

test('the results\' Play again answers at once, waits for a move still on its way, and can be pressed again if turned away',async(t)=>{
  const h=harness();
  h.context.setTimeout=(fn)=>setTimeout(fn,0);
  t.after(()=>{h.context.setTimeout=()=>1;h.run('busy=false');}); // (the page's own timers, let run meanwhile, go back to never firing)
  h.run(`globalThis.sent=[];globalThis.answer=false;state={id:'t',version:4,status:'round_over'};busy=true;
    move=async(action)=>{sent.push([action,busy]);return answer;};
    globalThis.makeButton=()=>{const cls=new Set();return {disabled:false,isConnected:true,cls,classList:{add:(n)=>cls.add(n),remove:(n)=>cls.delete(n),contains:(n)=>cls.has(n)},closest:()=>null};};
    globalThis.button=makeButton();`);
  const going=h.run('resultsMove(button,"next_round")');
  // (pressed in and held, before anything has been sent: the last move of the game is still on its way)
  assert.equal(h.run('JSON.stringify([button.disabled,[...button.cls],sent.length])'),'[true,["pending"],0]');
  await new Promise((done)=>setTimeout(done,30));
  assert.equal(h.run('sent.length'),0);
  h.run('busy=false');
  assert.equal(await going,false);
  // (sent once that move had landed; turned away, the button is as it was)
  assert.deepEqual(h.run('JSON.stringify(sent)'),'[["next_round",false]]');
  assert.deepEqual([h.run('button.disabled'),h.run('button.cls.size')],[false,0]);
  // gone through, with the results fading out for the next deal: it stays pressed in as they go
  h.run('answer=true;button=makeButton();button.closest=(q)=>q===".leaving"?{}:null');
  assert.equal(await h.run('resultsMove(button,"next_round")'),true);
  assert.equal(h.run('JSON.stringify([button.disabled,[...button.cls]])'),'[true,["pending"]]');
});

test('the results fade out as the next game is dealt, and are fitted to the screen by their laid-out size',()=>{
  const h=harness();
  let later=null;
  h.context.setTimeout=(fn)=>{later=fn;return 1;};
  h.run(`board.signatures={summary:'shown'};globalThis.holder={innerHTML:'<section class="summary">',firstElementChild:{},cls:new Set()};
    holder.classList={add:(n)=>holder.cls.add(n),remove:(n)=>holder.cls.delete(n),contains:(n)=>holder.cls.has(n)};leaveSummary(holder);`);
  // (still there, fading, and taking no taps: see [data-summary].leaving in style.css)
  assert.equal(h.run('JSON.stringify([[...holder.cls],holder.innerHTML,board.signatures.summary])'),'[["leaving"],"<section class=\\"summary\\">",""]');
  h.run('leaveSummary(holder)'); // (each update of the new game leaves it fading)
  later();
  assert.deepEqual([h.run('holder.cls.size'),h.run('holder.innerHTML')],[0,'']);
  // with nothing showing, nothing fades
  h.run('board.signatures={summary:""};holder.innerHTML="";holder.firstElementChild=null;leaveSummary(holder)');
  assert.equal(h.run('holder.cls.size'),0);
  // The graph narrows by as much as the results run over the screen. Fitted as they are drawn, they are still
  // springing in at half size: the graph's laid-out size is what counts, not its size on screen.
  h.run(`globalThis.plot={style:{maxWidth:''},offsetWidth:360,offsetHeight:200,getBoundingClientRect:()=>({width:180,height:100})};
    board.el={querySelector:()=>({scrollHeight:860,clientHeight:800,scrollTop:40,querySelectorAll:()=>[],querySelector:()=>plot})};fitSummary();`);
  assert.equal(h.run('plot.style.maxWidth'),'248.4px'); // (360 less 62 × 360/200; by the size on screen it was half that)
});

test('Watch cards carry no chip for the kind of game (their list says it); Match history says it with the mode\'s icon, and no chip',()=>{
  const h=harness();
  const card=(more)=>h.run(`watchCardHtml(${JSON.stringify({id:'w',names:['Ann','Bo'],scores:[0,0],points:[5,9],wins:[1,0],avatars:[],round:2,best_of:null,watchers:0,...more})},0)`);
  for(const more of [{quick:true},{rated:true,best_of:5,series_mode:'points'},{},{solo:true,names:['Ann','Golfbot']}])
    assert.doesNotMatch(card(more),/wc-mode|>Ranked<|>Quick Play<|>Casual</);
  assert.match(card({quick:true}),/<span>Tap to spectate!<\/span><span class="wc-kind"/);
  h.run(`homeData.matches=[{id:'m',names:['Ann','Bo'],avatars:['dog','cat'],viewer:0,winner:null,points:[20,19],wins:[1,1],quick:true,rounds:[{round:1,scores:[9,10],winner:0,ended_at:1},{round:2,scores:[11,9],winner:1,ended_at:2}],updated_at:2,house_rules:true}]`);
  assert.doesNotMatch(h.run('matchesHtml()'),/mh-tag|>Quick Play</);
  assert.match(h.run('matchesHtml()'),/<span class="mh-kind c-p1 lost" role="img" aria-label="Quick Play, you lost" title="Quick Play, you lost">/);
  const meta=(more)=>h.run(`matchMetaHtml(${JSON.stringify({names:['Ann','Bo'],rounds:[],updated_at:1,status:'abandoned',best_of:null,...more})})`);
  assert.match(meta({quick:true}),/<span class="pill">Play until you leave<\/span><span class="pill">Abandoned<\/span>/);
  assert.doesNotMatch(meta({quick:true}),/Quick Play/);
  assert.match(meta({rated:true,best_of:5,series_mode:'points',voided:true}),/<span class="pill">5 games · total pts<\/span><span class="pill">Voided<\/span>/);
});

test('Rain check unlocks the "gtg!" saying, held back until it is earned',()=>{
  const h=harness();
  assert.equal(h.run('JSON.stringify(FLAGS.find((flag)=>flag.name==="Rain check"))'),JSON.stringify({name:'Rain check',reward:'word',word:'gtg',detail:'Void a Ranked series.'}));
  assert.equal(h.run('emoteNames.gtg'),'gtg!');assert.equal(h.run('TEXT_EMOTES.includes("gtg")'),true);
  assert.equal(h.run('flagUnlocked("word","gtg")'),false);
  h.run('myFlags.emotes=["gtg"]');assert.equal(h.run('flagUnlocked("word","gtg")'),true);
});

test('The Tutorial sits under Solve Daily, and starts a game of its own against Golfbot',async()=>{
  const h=harness();
  // (not started yet: it says what it is)
  assert.match(h.run('tutorialButtonHtml()'),/^<button type="button" class="btn c-p4 solve-btn tutorial-btn" data-tutorial-start>.*Tutorial<span class="sub">Learn the basics in a few turns<\/span>/);
  assert.doesNotMatch(h.run('tutorialButtonHtml()'),/% Completed/);
  h.run('homeData.puzzle=null');assert.match(h.run('puzzleHtml()'),/data-tutorial-start/);
  h.run('homeData.puzzle={number:3,day:"2026-12-05",hand:[{card:null},{card:null},{card:null},{card:null},{card:null},{card:null}],board:[],best:null,moves:5,theme:""}');
  assert.match(h.run('puzzleHtml()'),/data-puzzle-start>[\s\S]*<\/button><button type="button" class="btn c-p4 solve-btn tutorial-btn" data-tutorial-start>/);
  h.run('enterRoom = next => { globalThis.entered = next; }; session.room_id=null');
  await h.run('startTutorial()');
  const request=h.requests.find((r)=>r.url==='/golf/api/tutorial');
  assert.equal(request.options.method,'POST');assert.equal(JSON.parse(request.options.body).username,'Alice');
});

test("A hand shows its owner's designs on every screen, the piles show the designs of whoever is looking, and a card picked up shows its holder's",async()=>{
  const h=harness();
  h.run('myFlags.cards=["ripped-5d"];deckChoices={"5D":"ripped-5d"};state={id:"t",viewer:0,skins:[{"5D":"ripped-5d"},{}],names:["Me","Bo"]}');
  const skin=(owner,card='{label:"5",suit:"D"}')=>h.run(`tableSkin(${card},${owner})?.id||null`);
  // my design: in my hand and on the piles (null), not in the other hand (Golfbot's, or a player with none for it)
  assert.equal(skin(0),'ripped-5d');assert.equal(skin('null'),'ripped-5d');assert.equal(skin(1),null);
  assert.equal(skin(0,'{label:"6",suit:"D"}'),null);assert.equal(skin(0,'null'),null);
  // drawn that way on the board: torn in my hand, whole in theirs, with the Ripped 5 rule in play or not
  for(const rule of [false,true]){
    h.run(`state.rules={ripped_five:${rule}}`);
    assert.match(h.run('faceHtml({label:"5",suit:"D",rank:5},tableSkin({label:"5",suit:"D"},0)||false)'),/class="face front red suit-D ripped"/);
    assert.doesNotMatch(h.run('faceHtml({label:"5",suit:"D",rank:5},tableSkin({label:"5",suit:"D"},1)||false)'),/ripped/);
  }
  // none of my own: theirs in their hand, the ordinary face in mine and on the piles (their discards are plain to me)
  h.run('deckChoices={};state.skins=[{},{"5D":"ripped-5d"}]');
  assert.equal(skin(1),'ripped-5d');assert.equal(skin(0),null);assert.equal(skin('null'),null);
  // both of us with one: each hand its owner's, the pile mine
  h.run('deckChoices={"5D":"ripped-5d"};state.skins=[{"5D":"ripped-5d"},{"5D":"ripped-5d"}]');
  assert.equal(skin(0),'ripped-5d');assert.equal(skin(1),'ripped-5d');assert.equal(skin('null'),'ripped-5d');
  // on the board: the hands by their seats, the discard by whoever is looking (whoever threw it away), the
  // card picked up by the player whose turn it is
  const five={label:"5",suit:"D",rank:5,visible:true};
  h.run(`deckChoices={"5D":"ripped-5d"};state.skins=[{"5D":"ripped-5d"},{}];state.game={players:[[{visible:true,card:${JSON.stringify(five)}}],[{visible:true,card:${JSON.stringify(five)}}]],discard:${JSON.stringify(five)},discard_owner:1,held:${JSON.stringify(five)},current:1,turn_order:[0,1],turns:1,draw_count:5,phase:"swap"}`);
  const at=(key)=>h.run(`boardView().table[${JSON.stringify(key)}].skin?.id||null`);
  assert.equal(at('0:0'),'ripped-5d');assert.equal(at('1:0'),null);assert.equal(at('discard:'),'ripped-5d');assert.equal(at('held:'),null);
  h.run('state.game.current=0;state.game.discard_owner=0');
  assert.equal(at('held:'),'ripped-5d');assert.equal(at('discard:'),'ripped-5d');
  // (the other way about: their design shows in their hand and when they pick a card up, never on the pile)
  h.run('deckChoices={};state.skins=[{},{"5D":"ripped-5d"}];state.game.current=1;state.game.discard_owner=1');
  assert.equal(at('0:0'),null);assert.equal(at('1:0'),'ripped-5d');assert.equal(at('held:'),'ripped-5d');assert.equal(at('discard:'),null);
  h.run('delete state.game');
  // a design not yet unlocked is not worn
  h.run('deckChoices={"5D":"ripped-5d"};myFlags.cards=[];state.skins=[{},{}]');
  assert.equal(skin(0),null);assert.equal(skin(1),null);assert.equal(skin('null'),null);
  // watching a table: each hand its owner's, the piles in my own deck
  h.run('myFlags.cards=["ripped-5d"];state.spectator=true;state.skins=[{},{"5D":"ripped-5d"}]');
  assert.equal(skin(0),null);assert.equal(skin(1),'ripped-5d');assert.equal(skin('null'),'ripped-5d');
  // a table that does not know my designs (the server restarted, I signed in since) is told them, once
  const told=()=>h.requests.filter((r)=>r.url==='/golf/api/deck').length;
  h.run('state.spectator=false;state.skins=[{},{}];tellTableDeck();tellTableDeck()');
  assert.equal(told(),1);assert.deepEqual(JSON.parse(h.requests.find((r)=>r.url==='/golf/api/deck').options.body),{choices:{'5D':'ripped-5d'}});
  // (one that knows them is left alone, as is one I am only watching)
  h.run('state.id="u";state.skins=[{"5D":"ripped-5d"},{}];tellTableDeck()');assert.equal(told(),1);
  h.run('state.id="v";state.skins=[{},{}];state.spectator=true;tellTableDeck()');assert.equal(told(),1);
  h.run('state.spectator=false;tellTableDeck()');assert.equal(told(),2);
});

test('The Tutorial button says how far through you are, and is gone once the Tutorial is done',()=>{
  const h=harness();
  const hand=(up)=>[0,1,2,3,4,5].map((i)=>({visible:up.includes(i),card:up.includes(i)?{label:'7',suit:'H'}:null}));
  const set=(game,more={})=>h.run(`state=${JSON.stringify({id:'t',tutorial:true,status:'playing',viewer:0,names:['Me','Golfbot'],...more,game:{phase:'setup',turns:0,decision_player:0,discard:null,held:null,players:[hand([]),hand([])],legal:{flip:[],swap:[],trade:[[],[]]},...game}})}`);
  h.run('homeData.puzzle=null');
  set({});
  assert.equal(h.run('tutorStep().title'),'Welcome to Golf!');assert.equal(h.run('prefs.tutorial'),0);
  // each lesson passed counts, and a tap that comes with the step itself (a double-tap) does not skip the next one
  h.run('tutor.shownAt=-1e9;onTutorTap()');assert.equal(h.run('tutor.step'),1);
  assert.equal(h.run('prefs.tutorial'),Math.round(100/h.run('TUTOR_STEPS.length')));
  h.run('tutor.shownAt=performance.now();onTutorTap()');assert.equal(h.run('tutor.step'),1);
  h.run('tutor.shownAt=-1e9;onTutorTap()');assert.equal(h.run('tutor.step'),2);
  const sofar=h.run('prefs.tutorial');assert.ok(sofar>0&&sofar<100);
  assert.match(h.run('tutorialButtonHtml()'),new RegExp(`Tutorial<span class="sub">${sofar}% Completed</span>`));
  assert.match(h.run('puzzleHtml()'),/data-tutorial-start/);
  // started over (a new deal), the coach begins again but what was reached is kept
  h.run('tutor.step=6');set({});assert.equal(h.run('tutorStep().title'),'Welcome to Golf!');assert.equal(h.run('prefs.tutorial'),sofar);
  // the last word tapped away: done, and the button is gone from under Solve Daily
  set({phase:'choose',turns:6,players:[hand([0,1]),hand([0,1])]});
  h.run('tutor.step=TUTOR_STEPS.length-1;tutor.shownAt=-1e9;onTutorTap()');
  assert.equal(h.run('tutorStep()'),null);assert.equal(h.run('prefs.tutorial'),100);
  assert.equal(h.run('tutorialButtonHtml()'),'');assert.doesNotMatch(h.run('puzzleHtml()'),/data-tutorial-start|tutorial-btn/);
  // settings taken from an account never undo it, and one further along there brings this device up to it
  h.run('adoptPrefs({tutorial:40})');assert.equal(h.run('prefs.tutorial'),100);
  h.run('prefs.tutorial=20;adoptPrefs({tutorial:60})');assert.equal(h.run('prefs.tutorial'),60);
  h.run('adoptPrefs({})');assert.equal(h.run('prefs.tutorial'),60);
  // a tutorial game played to its end counts as the Tutorial done, wherever the coach was
  set({phase:'over'},{status:'finished'});assert.equal(h.run('tutorStep()'),null);assert.equal(h.run('prefs.tutorial'),100);
  // (and a game that is not the tutorial's never touches it)
  h.run('prefs.tutorial=0');set({phase:'over'},{status:'finished',tutorial:false});h.run('tutorStep()');assert.equal(h.run('prefs.tutorial'),0);
});

test("The Tutorial's coach keeps clear of what it points at, leaves Golfbot's turn in view, and says only what was played",()=>{
  const h=harness();
  const hand=(labels)=>labels.map((label)=>({visible:!!label,card:label?{label,suit:'H'}:null}));
  const set=(game)=>h.run(`state=${JSON.stringify({id:'t',tutorial:true,status:'playing',viewer:0,names:['Me','Golfbot'],game:{phase:'choose',turns:1,decision_player:1,discard:{label:'2',suit:'S'},held:null,players:[hand(['7',null,'3','7',null,null]),hand([null,'K',null,null,'9',null])],legal:{flip:[],swap:[],trade:[[],[]]},...game}})}`);
  // the bubble: under a spot in the top half, over one in the bottom half, in the middle with nothing to point at
  const top=(rects,height=100)=>h.run(`tutorBubbleTop(${JSON.stringify(rects.map(([t,b])=>({left:0,right:100,top:t,bottom:b})))},${height},874)`);
  assert.equal(top([]),387);
  assert.equal(top([[518,810]]),384);   // (the hand: 34 clear above it)
  assert.equal(top([[100,300]]),334);   // (Golfbot's hand: under it)
  // several spots: clear of them all (Golfbot's hand and the piles lit for its turn: the bubble goes under the piles)
  assert.equal(top([[64,346],[372,502],[377,507]]),541);
  // (the turn tag at the bottom with Golfbot's hand lit too: between them, against the tag)
  assert.equal(top([[722,884],[64,346]],115),573);
  // no room clear of everything: beside the lot, held on the screen
  assert.equal(top([[100,800]],400),12);
  // a card's face: its rank and suit, in two corners, drawn twice: their edges on one layer (.marks.edge,
  // overlaid on the card) and their insides on another over it (.marks); the card's border, .rim, is
  // laid back over that; and the noise, .grain, is the last thing on the face, over everything
  const face=h.run('faceHtml({label:"5",suit:"S",rank:5},false)');
  assert.match(face,/^<span class="face front suit-S"><span class="marks edge">(<span class="corner"><b>5<\/b><svg [^]*?<\/svg><\/span>){2}<\/span><span class="marks">(?:<span class="corner"><b>5<\/b><svg [^]*?<\/svg><\/span>){2}<\/span><span class="rim"><\/span><span class="grain"><\/span><\/span><span class="face back"><\/span>$/);
  assert.doesNotMatch(face,/class="ico[^"]*\bflat\b/); // (the suit has the stickers' rough edge)
  // the 5 of diamonds is torn in its Ripped design alone: the Ripped 5 rule in play does not tear it
  h.run('state={rules:{ripped_five:true}}');
  assert.doesNotMatch(h.run('faceHtml({label:"5",suit:"D",rank:5},false)'),/ripped|rip-half/);
  assert.doesNotMatch(h.run('faceHtml({label:"5",suit:"D",rank:5})'),/ripped|rip-half/);
  const torn=h.run('faceHtml({label:"5",suit:"D",rank:5},CARD_SKINS.find((skin)=>skin.id==="ripped-5d"))');
  assert.match(torn,/ripped"><span class="rip-half top"><\/span><span class="rip-half bottom"><\/span><span class="marks edge">[^]*<\/span><span class="marks">[^]*<\/span><span class="rim"><\/span><span class="grain"><\/span><\/span><span class="face back">/);
  // a 6 and a 9 are underlined, in both corners; no other rank is
  // (the line has the stickers' rough edge: its edge and its inside are the same roughened bar, drawn twice)
  for(const label of ['6','9']) assert.equal(h.run(`faceHtml({label:"${label}",suit:"H",rank:${label}},false)`).match(new RegExp(`<b class="lined">${label}<svg class="rank-line edge"[^>]*><path d="(M[^"]+z)"/></svg><svg class="rank-line"[^>]*><path d="\\1"/></svg></b>`,'g')).length,4);
  assert.doesNotMatch(h.run('rankLineHtml()'),/d="M0 0H/);assert.match(h.run('rankLineHtml()'),/d="M-?[\d.]+ -?[\d.]+l( -?[\d.]+){20,}z"/);
  for(const [label,rank] of [['5',5],['8',8],['10',10],['Q',12]]) assert.doesNotMatch(h.run(`faceHtml({label:"${label}",suit:"H",rank:${rank}},false)`),/lined/);
  // a card with a picture of its own (a goose on a Queen): the picture is under the rank and suit (it has
  // the card's one shadow: they have none); the border is laid back over it, under the noise
  const goose=h.run('faceHtml({label:"Q",suit:"S",rank:12},{art:"canada-goose"})');
  assert.match(goose,/^<span class="face front suit-S pictured"><span class="art canada-goose"><\/span><span class="marks edge">(<span class="corner"><b>Q<\/b><svg [^]*?<\/svg><\/span>){2}<\/span><span class="marks">(?:<span class="corner"><b>Q<\/b><svg [^]*?<\/svg><\/span>){2}<\/span><span class="rim"><\/span><span class="grain"><\/span><\/span><span class="face back"><\/span>$/);
  assert.doesNotMatch(goose,/skin|style="--skin/);
  assert.doesNotMatch(face,/class="art|pictured/); // (an ordinary card has no picture)
  // what the cards are worth: cards like the table's, of no suit (the 3 and the 10 apart, the rest left out
  // between them, "face value" under the two), with the points as sticker numerals
  const values=h.run('tutorValuesHtml()');
  assert.equal(values.match(/class="example-card is-face"/g).length,7);
  assert.equal(values.match(/class="corner"/g).length,28);
  assert.equal(values.match(/<span class="face front"><span class="marks edge">[^]*?<\/span><span class="marks">[^]*?<\/span><span class="rim"><\/span><span class="grain"><\/span><\/span>/g).length,7); // (built as the table's are)
  assert.match(values,/<b>3<\/b>[^]*?tv-dots[^]*?<b>10<\/b>[^]*?class="tv-pts words">[^]*?data-t="face"[^]*?data-t="value"/);
  assert.doesNotMatch(values,/suit-|front red|<svg/); // (a rank alone: no suit, so every card is the plain face)
  assert.equal(values.match(/class="tv-dots"/g).length,1);
  assert.deepEqual([...values.matchAll(/class="tv-pts">.*?data-t="([^"]+)"/g)].map((m)=>m[1]),['1','−2','10','10','0']);
  // a card in flight at the coach's shaded table (the deal, a move) flies inside the table and under the shade
  assert.match(fs.readFileSync(path.join(__dirname,'motion.js'),'utf8'),/\(to\.closest\?\.\("\.board\.tutoring, \.board\.drafting"\) \|\| document\.body\)\.appendChild\(flyer\);/);
  assert.match(fs.readFileSync(path.join(__dirname,'style.css'),'utf8'),/\n\.tutor \{\n  position: fixed;\n  inset: 0;\n  z-index: 60;\n\}[^]*?\n\.board\.tutoring \.flyer,\n\.board\.drafting \.flyer \{\n  z-index: 59;\n\}/);
  // what the coach says is on a panel like any other in Golf, in the fairway's green
  assert.match(fs.readFileSync(path.join(__dirname,'board.js'),'utf8'),/<div class="tutor-bubble panel c-fw" role="status" aria-live="polite"><\/div>/);
  { const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8'); const rule=sheet.match(/\n\.tutor-bubble \{[^}]*\}/)[0];
    assert.doesNotMatch(rule,/background|border|color:/);assert.match(rule,/box-shadow: 0\.4rem 0\.4rem 0 var\(--shadow\);/); }
  assert.doesNotMatch(values,/3–10|class="stk idle/);
  // the pair made: the coach says so; a turn that made none is not called a swap
  set({});h.run('tutor.key="t";tutor.step=7');
  assert.equal(h.run('tutorStep().text(state.game)'),'Nice! Your two 7s cancel out, so that column is worth 0.');
  // (it is read and tapped away, not waited out: Golfbot's turn, which would take it down, comes after)
  assert.equal(h.run('tutorKind(tutorStep())'),'tap');
  set({players:[hand(['7',null,'3',null,'K',null]),hand([null,'K',null,null,'9',null])]});h.run('tutor.step=7');
  assert.equal(h.run('tutorStep().text(state.game)'),"That's your turn done.");
  assert.doesNotMatch(h.run('tutorStep().text(state.game)'),/Swapping|Nice/);
  h.run('tutor.step=8');assert.equal(h.run('tutorStep().kind'),'wait');assert.equal(h.run('tutorStep().text()'),"Now it's Golfbot's turn.");
  assert.equal(h.run('typeof tutorStep().spot'),'function'); // (its turn is lit, not talked over)
  // a move staged on the pair lesson: "That's the move" only for the pair itself
  set({decision_player:0,discard:{label:'3',suit:'S'},players:[hand(['7',null,'3',null,null,null]),hand([null,'K',null,null,'9',null])]});h.run('tutor.step=6');
  assert.equal(h.run('JSON.stringify(tutorPair(state.game))'),'{"up":2,"hidden":5}');
  h.run('board.staged={action:"swap",extra:{index:5}}');
  assert.match(h.run('tutorStagedText(tutorStep(),state.game)'),/^That's the move\. Tap Confirm to play it/);
  h.run('board.staged={action:"swap",extra:{index:1}}');
  assert.match(h.run('tutorStagedText(tutorStep(),state.game)'),/^Tap Confirm to play it, or anything else to take it back\.$/);
  h.run('board.staged=null');
  // after the last lesson's turn Golfbot's is waited out, and only then the last word
  set({decision_player:1,turns:5});h.run('tutor.step=TUTOR_STEPS.length-2;tutor.turns=null');
  assert.equal(h.run('tutorStep().kind'),'wait');assert.match(h.run('tutorStep().text()'),/^Golfbot's turn\.$/);
  set({decision_player:0,turns:6});assert.equal(h.run('tutorStep().title'),"That's the game");
});

test("The Tutorial's coach steps through the flips, the pair (the one move it takes there), going fish and a flip, then leaves the game to the player",async()=>{
  const h=harness();
  const hand=(up)=>[0,1,2,3,4,5].map((i)=>({visible:up.includes(i),card:up.includes(i)?{label:['7','K','3','2','7','9'][i],suit:'H'}:null}));
  const set=(game)=>h.run(`state=${JSON.stringify({id:'t',tutorial:true,status:'playing',viewer:0,names:['Me','Golfbot'],game:{phase:'setup',turns:0,decision_player:0,discard:{label:'4',suit:'S'},held:null,players:[hand([]),hand([])],legal:{flip:[],swap:[],trade:[[],[]]},...game}})}`);
  set({});
  assert.equal(h.run('tutorStep().title'),'Welcome to Golf!');
  assert.equal(h.run('tutorStep().text()'),'In Golf, the lowest score wins. You and Golfbot each start with six cards, face down.');
  h.run('tutor.step=1');assert.equal(h.run('tutorStep().text()'),'Two of the same card in a column cancel out to 0.');
  h.run('tutor.step=2');assert.equal(h.run('tutorStep().text()'),'To start, double-tap any two of your cards to flip them over.');
  // both flipped and the discard made a 7: the flips are done, the turn tag is next; the pair lesson names the card below the 7
  set({phase:'choose',discard:{label:'7',suit:'S'},players:[hand([0,2]),hand([1,4])]});
  assert.equal(h.run('tutorStep().text()'),"Golfbot flipped two of its cards too. This tag shows whose turn it is, and you're up first.");
  h.run('tutor.step=4');assert.equal(h.run('tutorStep().text()'),'On your turn you take one card. You can draw from the go-fish pile, which is face down…');
  h.run('tutor.step=5');assert.equal(h.run('tutorStep().text(state.game)'),"…or take the top of the discard pile, which is face up. Right now that's a 7.");
  h.run('tutor.step=6');
  assert.equal(h.run('JSON.stringify(tutorPair(state.game))'),'{"up":0,"hidden":3}');
  h.run('prefs.confirm=false'); // (with Confirm on, a move's line ends "Then tap Confirm.": see below)
  assert.equal(h.run('tutorStep().text(state.game)'),'The discard is a 7, and you already have a 7. Pair them up: drag the discard onto the face-down card below your 7. (You can also tap the discard, then that card.)');
  // that move is the only one the lesson takes: the discard onto the card under the 7. Any other (another card of yours,
  // a draw, a flip) is turned away, and the coach gives a shake so it is seen why
  h.run('globalThis.shakes=0;globalThis.buzzes=[];haptic=(kind)=>buzzes.push(kind);board.el={querySelector:(selector)=>selector===".tutor-bubble"?{animate(){shakes++;}}:null}');
  assert.equal(h.run('tutorRefuses("swap",{index:3})'),false);assert.equal(h.run('shakes'),0);
  for(const [action,extra] of [['swap',{index:4}],['swap',{index:0}],['draw',{}],['flip',{index:1}]]) assert.equal(h.run(`tutorRefuses(${JSON.stringify(action)},${JSON.stringify(extra)})`),true,action);
  assert.equal(h.run('shakes'),4);assert.deepEqual([...new Set(h.run('buzzes'))],['lose']);
  // (asked without the shake, for the places a carried card may be put down: only the one)
  assert.deepEqual([0,1,2,3,4,5].map((index)=>h.run(`tutorTakes("swap",{index:${index}})`)),[false,false,false,true,false,false]);assert.equal(h.run('shakes'),4);
  // (move() asks before anything is sent; a move waiting on Confirm is never staged; a flip never starts to turn)
  const sent=h.requests.length;
  assert.equal(await h.run('move("draw")'),false);assert.equal(await h.run('flipMove([0,1])'),false);
  h.run('board.staged=null;board.selected=[[0,1]];paintSelection=()=>{};stageMove({action:"swap",extra:{index:4},from:["discard",null],to:[0,4]})');assert.equal(h.run('board.staged'),null);
  assert.equal(h.requests.length,sent);
  // the lesson's steps alone: no other step turns anything away, nor does a table that is not the Tutorial's
  h.run('tutor.step=9');assert.equal(h.run('tutorRefuses("flip",{index:1})'),false);
  h.run('tutor.step=6;state.tutorial=false');assert.equal(h.run('tutorRefuses("draw",{})'),false);h.run('state.tutorial=true');
  // (with no pair to make, the discard may go on any card; and with Confirm on, the coach says to tap it)
  h.run('state.game.discard={label:"K",suit:"S"}');assert.equal(h.run('tutorStep().text(state.game)'),'The discard is a King, worth 0 points. Take it: drag it onto any of your face-down cards. (You can also tap the discard, then the card.)');
  assert.equal(h.run('tutorRefuses("swap",{index:4})'),false);
  h.run('prefs.confirm=true');assert.match(h.run('tutorStep().text(state.game)'),/\(You can also tap the discard, then the card\.\) Then tap Confirm\.$/);h.run('prefs.confirm=false;state.game.discard={label:"7",suit:"S"}');
  // as the pair lesson comes up, Golfbot is asked to wait: what the coach says of the move is to be read first
  const holds=()=>h.requests.filter((request)=>request.url==='/golf/api/lobbies/t/tutorial-hold').map((request)=>JSON.parse(request.options.body).hold);
  h.run('TUTOR_STEPS[6].enter()');assert.deepEqual(holds(),[true]);
  // the swap played: the coach says so, and stays until it is tapped away, Golfbot's turn still to come; the tap lets Golfbot go
  set({phase:'choose',turns:1,decision_player:1,discard:{label:'2',suit:'S'},players:[hand([0,2,3]),hand([1,4])]});
  assert.equal(h.run('tutorStep().text(state.game)'),"That's your turn done."); // (this hand's cards are not a pair: with one made it is "Nice! Your two 7s cancel out…", see the test above)
  assert.equal(h.run('tutor.step'),7);assert.equal(h.run('tutorKind(tutorStep())'),'tap');
  h.run('renderTutor=()=>{};tutor.shownAt=-1e9;onTutorTap()');
  assert.deepEqual(holds(),[true,false]);assert.equal(h.run('tutor.step'),8);
  assert.equal(h.run('tutorStep().text(state.game)'),"Now it's Golfbot's turn.");assert.equal(h.run('tutorStep().kind'),'wait');
  // (its turn played, yours again is the go-fish lesson)
  set({phase:'choose',turns:2,decision_player:0,players:[hand([0,2,3]),hand([1,4,5])]});
  assert.equal(h.run('tutorStep().text()'),"You're up again. This time, draw a card: double-tap the go-fish pile.");
  set({phase:'drawn',turns:2,held:{label:'K',suit:'C'},players:[hand([0,2,3]),hand([1,4,5])]});
  assert.equal(h.run('tutorStep().text(state.game)'),"You drew a King, worth 0 points. Drag it onto one of your cards to keep it, or onto the discard pile if you don't want it. You can also flip a face-down card first.");
  // a face-down card flipped while holding the draw: keep one or the other (the same step, not a stray from it)
  set({phase:'drawn_revealed',turns:2,held:{label:'K',suit:'C'},players:[hand([0,2,3,4]),hand([1,4,5])],legal:{flip:[],swap:[4],trade:[[],[]]}});
  assert.equal(h.run('tutorStep().text(state.game)'),'You flipped a 7, worth 7 points. Drag the King onto it to replace it, or onto the discard pile to keep the 7.');
  assert.deepEqual(h.run('JSON.stringify(tutorStep().phases)'),'["drawn","drawn_revealed"]');
  set({phase:'choose',turns:4,decision_player:0,players:[hand([0,2,3,4]),hand([1,4,5])]});
  assert.equal(h.run('tutorStep().text(state.game)'),"There's one more thing you can do: instead of taking a card, double-tap one of your face-down cards to flip it.");
  // flipped, the choices (and that cards can be dragged) are named, and the action buttons singled out
  set({phase:'revealed',turns:4,decision_player:0,players:[hand([0,2,3,4,5]),hand([1,4,5])]});
  assert.equal(h.run('tutorStep().text(state.game)'),'Now pick one: swap it with the discard, draw from the go-fish pile, or end your turn. Use the buttons, or just drag the cards.');
  assert.equal(h.run('typeof tutorActionButtons'),'function');
  set({phase:'choose',turns:6,decision_player:0,players:[hand([0,1,2,3,4]),hand([1,4,5])]});
  assert.equal(h.run('tutorStep().title'),"That's the game");
  assert.equal(h.run('tutorStep().text()'),'The game ends once someone has all six cards face up. Everyone else gets one more turn, then every card is revealed and the lowest score wins. Finish this one. Good luck!');
  // every line the coach has is short: none over 175 characters, whatever the cards (the longest are the ones with a move to explain)
  for(const step of h.run('TUTOR_STEPS.map((step,i)=>i)')){
    for(const game of ['{phase:"drawn",held:{label:"10",suit:"C"},discard:{label:"10",suit:"S"},players:state.game.players,legal:{swap:[]}}','{phase:"drawn_revealed",held:{label:"Q",suit:"H"},discard:{label:"Q",suit:"S"},players:state.game.players,legal:{swap:[4]}}'])
      assert.ok(h.run(`TUTOR_STEPS[${step}].text(${game}).length`)<=175,h.run(`TUTOR_STEPS[${step}].text(${game})`));
  }
  h.run('tutor.step=TUTOR_STEPS.length');assert.equal(h.run('tutorStep()'),null);
  // a fresh deal at the same table starts the coach over; a table that is not the tutorial has none
  set({});assert.equal(h.run('tutorStep().title'),'Welcome to Golf!');
  h.run('state.tutorial=false');assert.equal(h.run('tutorStep()'),null);
});

test('Once the Tutorial\'s game is over, the house rules are offered before its results, and taught a move each',()=>{
  const h=harness();
  h.run('accept=()=>{}'); // (what the server sends back is not the point here)
  const hand=(up,label='7')=>[0,1,2,3,4,5].map((i)=>({visible:up.includes(i),card:up.includes(i)?{label,suit:'H'}:null}));
  const set=(more,game={})=>h.run(`state=${JSON.stringify({id:'t',tutorial:true,status:'playing',viewer:0,names:['Me','Golfbot'],history:[],...more,game:{phase:'choose',turns:0,decision_player:0,current:0,discard:{label:'J',suit:'H'},held:null,players:[hand([0,1,4]),hand([0,4])],legal:{flip:[],swap:[0,1,2,3,4,5],trade:[[],[]]},...game}})}`);
  // the game over: offered (once the moment the results wait for is past), with the results held back for the answer
  set({status:'finished',tutorial_offer:true},{phase:'over'});
  h.run('board.summaryHold={key:"x",until:performance.now()+60000}');
  assert.equal(h.run('tutorStep()'),null);
  h.run('board.summaryHold.until=0');
  const offer=h.run('tutorStep()');
  assert.equal(offer.title,'Learn the house rules?');assert.equal(offer.label,undefined);assert.equal(offer.kind,'choice');assert.equal(offer.quit,true);assert.equal(offer.link,undefined);assert.equal(h.run('tutorStepDone(tutorStep(),state.game)'),false);
  // its answers: in to the first lesson, or (a plain link) past them to the results
  h.run('tutor.shownAt=-1e9;onTutorTap({target:{closest:()=>null}})');assert.equal(h.run('tutor.step'),0); // (a tap beside them is no answer)
  h.run('tutor.shownAt=-1e9;onTutorTap({target:{closest:()=>({dataset:{tutorAct:"learn"}})}})');
  const sent=()=>h.requests.filter((r)=>/tutorial-lesson/.test(r.url)).map((r)=>JSON.parse(r.options.body).lesson);
  assert.deepEqual(sent(),[0]);
  // a lesson: the rule over the cards it is about, then the one move that brings it into play (no other is let through)
  set({tutorial_lesson:{index:0,count:13,rule:'royal_pairs',move:3,setup:[0,3]}});
  let step=h.run('tutorStep()');
  assert.equal(step.label,'House Rule 1 of 13');assert.equal(step.title,'J-J / Q-Q bonus swap');assert.equal(step.door,true);assert.equal(step.link,undefined);
  h.run('tutor.shownAt=-1e9;onTutorTap()');
  step=h.run('tutorStep()');assert.equal(step.kind,'do');
  assert.equal(h.run('tutorTakes("swap",{index:2})'),false);assert.equal(h.run('tutorTakes("flip",{index:3})'),false);
  assert.equal(h.run('tutorTakes("swap",{index:3})'),true);
  // what it takes after (the bonus swap), and what it did; tapped away, on to the next lesson
  set({tutorial_lesson:{index:0,count:13,rule:'royal_pairs',move:3,setup:[0,3]}},{phase:'bonus'});
  assert.match(h.run('tutorStep().text(state.game)'),/bonus swap/);
  set({tutorial_lesson:{index:0,count:13,rule:'royal_pairs',move:3,setup:[0,3]}},{phase:'choose',current:1,decision_player:1,turns:1});
  step=h.run('tutorStep()');assert.equal(step.foot,'Tap anywhere for the next rule');
  h.run('tutor.going=false;tutor.shownAt=-1e9;onTutorTap()');assert.deepEqual(sent(),[0,1]);
  // (skipped from any lesson: out of them, to the results)
  // (the leave door on a lesson's card: out to the results, the lesson kept to come back to)
  h.run('tutor.going=false;tutor.shownAt=-1e9;onTutorTap({target:{closest:()=>({dataset:{tutorAct:"pause"}})}})');assert.deepEqual(sent(),[0,1,null]);
  assert.equal(JSON.parse(h.requests.filter((r)=>/tutorial-lesson/.test(r.url)).at(-1).options.body).pause,true);
  // the last lesson's last word goes to the results, and has no skip
  set({tutorial_lesson:{index:12,count:13,rule:'all_in_color',move:5,setup:[0,1,2,3,4,5]}},{phase:'choose',current:1,decision_player:1,turns:1});
  h.run('tutorStep();tutor.step=tutor.steps.length-1');
  step=h.run('tutorStep()');assert.match(step.foot,/every house rule/);assert.equal(step.door,true);
  h.run('tutor.going=false;tutor.shownAt=-1e9;onTutorTap()');assert.deepEqual(sent(),[0,1,null,null]);
  // every rule has its lesson, and no line the coach says of one is over 175 characters
  const rules=h.run('Object.keys(LESSONS)');assert.equal(rules.length,13);
  for(const [i,rule] of rules.entries()){
    set({tutorial_lesson:{index:i,count:13,rule,move:rule==='beggars'?null:2,setup:[0]}});
    for(const [n,text] of h.run(`lessonSteps(state.tutorial_lesson).map((s)=>s.text?.(state.game) ?? "")`).entries())
      assert.ok(text.length<=175,`${rule} ${n}: ${text}`);
  }
  // Beggars: Golfbot flips (let go once read), you guess in its dialog (the coach steps aside), and trade
  set({tutorial_lesson:{index:8,count:13,rule:'beggars',move:null,setup:[0]}},{current:1,decision_player:1});
  const holds=()=>h.requests.filter((r)=>/tutorial-hold/.test(r.url)).map((r)=>JSON.parse(r.options.body).hold);
  h.run('tutorStep();tutor.shownAt=-1e9;onTutorTap()');h.run('tutorStep();tutor.shownAt=-1e9;onTutorTap()');
  assert.equal(JSON.stringify(holds()),'[false]');assert.equal(h.run('tutorStep().kind'),'wait');
  set({tutorial_lesson:{index:8,count:13,rule:'beggars',move:null,setup:[0]}},{phase:'guess',current:1,decision_player:0});
  assert.equal(h.run('tutorStep().modal'),true);
  set({tutorial_lesson:{index:8,count:13,rule:'beggars',move:null,setup:[0]}},{phase:'guess_trade',current:1,decision_player:0});
  assert.match(h.run('tutorStep().text(state.game)'),/^Right!/);
  set({tutorial_lesson:{index:8,count:13,rule:'beggars',move:null,setup:[0]}},{phase:'choose',current:0,decision_player:0,last_guess:{correct:false}});
  assert.match(h.run('tutorStep().text(state.game)'),/^Not this time/);
  // the results, once the offer is answered or the lessons are done
  set({status:'finished',tutorial_offer:false},{phase:'over'});assert.equal(h.run('tutorStep()'),null);
});

test('with tooltips off, a bonus move (a swap, trade, peek, lock or burn) still says what to do',()=>{
  const h=harness();
  const hand=()=>[0,1,2,3,4,5].map(()=>({visible:false,card:null}));
  const set=(game)=>h.run(`state=${JSON.stringify({id:'t',status:'playing',viewer:0,names:['Me','Golfbot'],rules:{},game:{phase:'choose',turns:2,decision_player:0,current:0,discard:null,held:null,players:[hand(),hand()],legal:{flip:[],swap:[],trade:[[],[]],pick:[]},...game}})}`);
  h.run('prefs.hideTips=true;globalThis.__bonus=null;document.documentElement.classList.toggle=(name,on)=>{if(name==="bonus-move")globalThis.__bonus=on;}');
  set({});assert.equal(h.run('promptText()[0]'),null); // (an ordinary turn: no prompt)
  assert.equal(h.run('globalThis.__bonus'),false);
  for(const [phase,words] of [['lock',/lock it in place/],['burn',/burn it/],['peek',/peek/],['socialism',/Swap a card/],['bonus',/Bonus swap/],['guess_trade',/Trade/]]){
    set({phase,ability:{kind:phase,player:0,left:1}});
    assert.match(h.run('promptText()[0]'),words,phase);
    assert.equal(h.run('globalThis.__bonus'),true,phase);
  }
  // (someone else's bonus move: whose turn it is, as ever)
  set({phase:'lock',decision_player:1,ability:{kind:'lock',player:1,left:1}});
  assert.match(h.run('promptText()[0]'),/Golfbot is locking a card/);
  h.run('prefs.hideTips=false');
});

test('before a limited-time mode, a sheet says what it is, with Play and "Don\'t show again"',()=>{
  const h=harness();
  h.run('raceWin={open:true,opens_in:0,closes_in:3*86400,days:7};raceWinAt=performance.now()');
  assert.equal(h.run('ltmIntroWanted("race")'),true);assert.equal(h.run('ltmIntroWanted("draft")'),true);assert.equal(h.run('ltmIntroWanted("ranked")'),false);
  h.run('ltmIntroSheet("race")');
  const sheet=h.nodes.get('sheet').innerHTML;
  assert.match(sheet,/<h2>Puzzle Rush<\/h2>/);assert.match(sheet,/one minute/);
  assert.match(sheet,/data-ltm-play="race">[^]*Play Puzzle Rush!/);
  assert.match(sheet,/data-ltm-intro-skip="race"[^>]*>[^]*Don't show again<\/span><b class="pref-value">Off/);
  h.run('ltmIntroSheet("draft")');
  assert.match(h.nodes.get('sheet').innerHTML,/Play Rule Draft!/);assert.match(h.nodes.get('sheet').innerHTML,/eight rules, two at a time/);
  // switched off, it is not shown before that mode again (the other's still is)
  h.run('setPref("raceIntroHidden",true)');assert.equal(h.run('ltmIntroWanted("race")'),false);assert.equal(h.run('ltmIntroWanted("draft")'),true);
  assert.match(h.run('ltmIntroToggle("race")'),/Don't show again<\/span><b class="pref-value on">On/);
  h.run('setPref("raceIntroHidden",false)');
  // not out yet: the same sheet, with how long to go, and no Play (nor a switch) until it is
  h.run('raceWin={open:false,opens_in:2*3600+5*60,closes_in:9*86400,days:7};raceWinAt=performance.now()');
  h.run('ltmIntroSheet("race")');
  const locked=h.nodes.get('sheet').innerHTML;
  assert.match(locked,/<h2>Puzzle Rush<\/h2>/);assert.match(locked,/disabled>[^]*Unlocks in 2 hrs</);
  assert.equal(h.run('ltmUnlockShort(20*60)'),'20 mins');assert.equal(h.run('ltmUnlockShort(30)'),'a minute');assert.equal(h.run('ltmUnlockShort(3600)'),'1 hr');
  assert.doesNotMatch(locked,/data-ltm-play|data-ltm-intro-skip/);
  // (the Daily Puzzle's says so for today)
  assert.match(h.run('puzzleIntroToggle()'),/Don't show again today/);
});

test('a friend\'s challenge: a notification switch of its own, on unless turned off; the sheet says they are told',()=>{
  const h=harness();
  assert.equal(h.run('prefs.challengeAlerts'),true);
  assert.ok(h.run('DEVICE_PREFS').includes('challengeAlerts'));
  h.run('prefs.alerts=true');
  assert.match(h.run('alertsHtml()'),/data-pref="challengeAlerts"[^>]*>[^]*A friend challenges you/);
  assert.equal(h.run('alertsWanted(prefs).challenges'),true);
  h.run('prefs.challengeAlerts=false');assert.equal(h.run('alertsWanted(prefs).challenges'),false);
  h.run('prefs.challengeAlerts=true;prefs.alerts=false');assert.equal(h.run('alertsWanted(prefs).challenges'),false);
  // (the subscription says so)
  assert.match(fs.readFileSync(path.join(__dirname,'app.js'),'utf8'),/challenges: !!wanted\.challenges,/);
  // the sheet: under its title, that they will be told
  h.run('globalThis.__sheet="";openSheet=(html)=>__sheet=html;challengeSheet("lily","Lily")');
  assert.match(h.run('__sheet'),/<h2>Challenge Lily<span class="sheet-sub">Lily will get a notification that you challenged them!<\/span><\/h2>/);
  assert.doesNotMatch(h.run('__sheet'),/Pick what to play/);
});
test('new settings: a red dot with no number on the gear and on their page\'s button until Preferences is opened, then NEW on each for five seconds',()=>{
  const h=harness();
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(unseenSettings())')),['casualAlerts','dropAlerts','challengeAlerts']);
  assert.match(h.run('topbar()'),/data-settings[^>]*>[^]*<span class="badge c-p2 new-dot" data-new-badge="gear" aria-label="Something new"><\/span>/);
  assert.match(h.run('settingsBodyHtml()'),/Notifications<span class="badge c-p2 new-dot" data-new-badge="notifications"[^>]*><\/span><\/button>/);
  assert.match(h.run('notesTabsHtml()'),/data-notes-view="prefs"[^]*?<span class="badge c-p2 new-dot" data-new-badge="prefs" aria-label="Something new"><\/span>/);
  // Preferences shown: seen (kept on this device), the dots gone, and the pills up beside their rows (not in them: a greyed switch leaves its pill bright)
  h.run('globalThis.__timers=[];setTimeout=(fn,ms)=>__timers.push([fn,ms]);globalThis.__kept={};localStorage.setItem=(k,v)=>__kept[k]=v;notesView="prefs"');
  const page=h.run('notesViewHtml()');
  assert.deepEqual(JSON.parse(h.run('JSON.stringify(unseenSettings())')),[]);
  assert.match(h.run('__kept["golf-settings-seen"]'),/challengeAlerts/);
  assert.match(h.run('topbar()'),/data-new-badge="gear" aria-label="Something new" hidden>/);
  assert.equal((page.match(/data-new-pill=/g)||[]).length,3);
  assert.match(page,/<div class="pref-slot"><button[^]*?A friend challenges you[^]*?<\/button><span class="flag-new pref-new c-s4" data-new-pill="challengeAlerts"/);
  assert.equal(h.run('__timers.at(-1)[1]'),5000);
  h.run('__timers.at(-1)[0]()');
  assert.doesNotMatch(h.run('alertsHtml()'),/data-new-pill|pref-slot/);
  h.run('seeNewSettings("notifications")');assert.equal(h.run('__timers.length'),1); // (once only)
});
test('notifications not yet read: counted on the way to History, a dot on the gear, marked in History, and a chip on the home screen',()=>{
  const h=harness();
  h.run('for (const key of unseenSettings()) settingsSeen.add(key)');
  h.run('notesUnread=2;notesList={unread:2,items:[{id:2,at:Date.now()/1000-60,kind:"challenges",title:"Ann challenged you!",body:"To Quick Play. Open Golf to answer.",unread:true},{id:1,at:Date.now()/1000-120,kind:"records",title:"Record broken!",body:"You now hold Lowest score.",unread:true},{id:0,at:1,kind:"drops",title:"Old news",body:"",unread:false}]}');
  // (the gear: a dot, no number; the Notifications button and History: the count)
  assert.match(h.run('topbar()'),/<span class="badge c-p2 new-dot" data-new-badge="gear" aria-label="Something new"><\/span>/);
  assert.match(h.run('settingsBodyHtml()'),/Notifications<span class="badge c-p2" data-new-badge="notifications" aria-label="2 unread notifications">2<\/span>/);
  assert.match(h.run('notesTabsHtml()'),/data-new-badge="prefs"[^>]*hidden>[^]*data-new-badge="history" aria-label="2 unread notifications">2</);
  // History: each row with its kind's symbol, the unread ones marked; with notifications off, a word that they are all kept here
  h.run('prefs.alerts=false');
  const list=h.run('notesHistoryHtml()');
  assert.match(list,/Notifications are off, so these weren't sent to your device/);
  assert.equal((list.match(/class="note-row unread"/g)||[]).length,2);
  assert.match(list,/class="note-row" [^]*Old news/);
  assert.match(list,/Ann challenged you![^]*To Quick Play\. Open Golf to answer\./);
  h.run('prefs.alerts=true');assert.doesNotMatch(h.run('notesHistoryHtml()'),/notes-off/);
  // the home screen's chip, as the patch notes' is: how many, and a way to History
  assert.match(h.run('notesCardHtml()'),/<button type="button" class="chip patch-chip notes-chip c-p2" data-notes-open>[^]*<span>2 new notifications<\/span>/);
  assert.match(h.run('playPaneHtml()'),/data-notes-card[^>]*><button type="button" class="chip patch-chip notes-chip c-p2"/);
  h.run('notesUnread=1');assert.match(h.run('notesCardHtml()'),/<span>1 new notification<\/span>/);
  h.run('notesUnread=0');assert.equal(h.run('notesCardHtml()'),'');
  // (a presence update asked for before History was read is out of date: it changes nothing)
  h.run('notesMoves=3;notesTold(5,2)');assert.equal(h.run('notesUnread'),0);
  assert.match(fs.readFileSync(path.join(__dirname,'app.js'),'utf8'),/notesTold\(presenceState\.notifications_unread \|\| 0, notesAsked\)/);
  // opened on History while there is something unread there
  assert.match(fs.readFileSync(path.join(__dirname,'app.js'),'utf8'),/notesView = view \|\| \(notesUnread \? "history" : "prefs"\);/);
});
test('someone joining Quick Play, Rule Draft or a Puzzle Rush: a switch of its own, and a toast with Golf open',()=>{
  const h=harness();
  // (its own switch on the Notifications page, and its own kind on the subscription)
  h.run('prefs.alerts=true;prefs.casualAlerts=true');
  assert.match(h.run('alertsHtml()'),/data-pref="casualAlerts"[^>]*>[^]*Someone joins Quick Play or an LTM/);
  assert.equal(h.run('alertsWanted(prefs).casual'),true);
  h.run('prefs.casualAlerts=false');assert.equal(h.run('alertsWanted(prefs).casual'),false);
  assert.equal(h.run('DEVICE_PREFS.includes("casualAlerts")'),true);
  // with Golf open: a toast when one of the casual queues grows
  h.run('prefs.casualAlerts=true;presenceState.queue={status:"off"};page="home";document.visibilityState="visible";globalThis.__toasts=[];toast=(text)=>__toasts.push(text)');
  h.run('casualJoinedToast({quick:0,draft:0,race:0},{quick:1,draft:0,race:0})');
  assert.deepEqual(h.run('JSON.stringify(__toasts)'),JSON.stringify(['Someone joined Quick Play. Tap Quick Play to play them.']));
  h.run('casualJoinedToast({quick:1,draft:0,race:0},{quick:1,draft:0,race:2})');
  assert.match(h.run('__toasts.at(-1)'),/Puzzle Rush/);
  // (not while in a queue yourself, nor with the switch off)
  h.run('presenceState.queue={status:"waiting",mode:"ranked"};casualJoinedToast({quick:0},{quick:1})');assert.equal(h.run('__toasts.length'),2);
  h.run('presenceState.queue={status:"off"};prefs.casualAlerts=false;casualJoinedToast({quick:0},{quick:1})');assert.equal(h.run('__toasts.length'),2);
  h.run('prefs.alerts=false;prefs.casualAlerts=true');
});

test('Puzzle Master\'s puzzle card: one card of your own, shown and worn alone, cut into puzzle pieces',()=>{
  const h=harness();
  assert.equal(h.run('PUZZLE_CARDS.length'),39);assert.equal(h.run('PUZZLE_CARDS.includes("5D")'),false);
  assert.equal(h.run('PUZZLE_CARDS.some((card) => /^[JQK]/.test(card))'),false);
  // the server says which card is yours: Your Deck offers that one alone (locked until the flag is earned)
  h.run('myFlags.puzzle_card="puzzle-7h";myFlags.cards=[]');
  assert.equal(h.run('deckOffers(cardSkin("puzzle-7h"))'),true);assert.equal(h.run('deckOffers(cardSkin("puzzle-7s"))'),false);
  assert.equal(h.run('deckOffers(cardSkin("raccoon-js"))'),true);
  assert.equal(h.run('flagUnlocked("card","puzzle-7h")'),false);
  h.run('myFlags.cards=["puzzle-7h"]');assert.equal(h.run('flagUnlocked("card","puzzle-7h")'),true);
  assert.equal(h.run('JSON.stringify(unlockedSkins())'),'["puzzle-7h"]');
  // its flag's card is yours
  assert.equal(h.run('FLAGS.find((flag) => flag.name === "Puzzle Master").skin'),'puzzle-7h');
  // worn, the card is drawn cut into puzzle pieces, its rank and suit on it as ever
  const face=h.run('faceHtml({label:"7",suit:"H"}, cardSkin("puzzle-7h"))');
  assert.match(face,/class="face front red suit-H puzzle"/);assert.match(face,/<span class="marks">/);
});

test('Ace of Clubs: 50 hours of Golf unlocks the Ace of Clubs with the golf club across it, in the card\'s own colors',()=>{
  const h=harness();
  const flag=h.run('JSON.stringify(FLAGS.find((flag) => flag.name === "Ace of Clubs"))');
  assert.deepEqual(JSON.parse(flag),{name:'Ace of Clubs',atEnd:true,added:'2026-12-15',reward:'card',skin:'club-ac',rewardName:'Ace of Clubs Card Skin',detail:'Play 50 hours of Golf.'});
  assert.equal(h.run('FLAG_LOCKED.card.includes("club-ac")'),true);
  assert.match(h.run('faceHtml({label:"A",suit:"C"}, cardSkin("club-ac"))'),/class="face front suit-C pictured"><span class="art golf-club"><\/span>/);
  // (one picture for each color the card comes in: black, on the light and dark themes, and the high contrast blue)
  const fs=require('fs'),path=require('path');const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  for(const color of ['black','black-dark','black-night','blue','blue-dark','blue-night']){
    assert.match(sheet,new RegExp(`card-art-golf-club-${color}\\.png`));assert.equal(fs.existsSync(path.join(__dirname,'assets',`card-art-golf-club-${color}.png`)),true);
  }
});

test('an emote picture is asked for by its versioned URL, so new artwork replaces the browser\'s copy at once',()=>{
  const h=harness();
  // no version known (a page without boot-data): the plain URL, as before
  assert.equal(h.run('emoteSrc("laughing")'),'/golf/static/emotes/laughing.png');
  h.run('emoteVersions.laughing="0123456789abcdef"');
  assert.equal(h.run('emoteSrc("laughing")'),'/golf/static/emotes/laughing.png?v=0123456789abcdef');
  assert.equal(h.run('emoteSrc("shocked")'),'/golf/static/emotes/shocked.png');
  // every place that draws an emote goes through it
  for(const file of ['app.js','board.js','tabs.js','tournament.js'])
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname,file),'utf8').replace(/const emoteSrc = .*/,''),/static\/emotes\//,file);
});

test("A newly unlocked card skin is counted on the You tab and on Your Deck's button, and has a NEW pill in Your Deck, until its card is tapped",async()=>{
  const h=harness();
  const stored={};
  h.context.localStorage.setItem=(key,value)=>{stored[key]=value;};
  const badges=[0,1].map(()=>({hidden:true,textContent:'',label:'',setAttribute(name,value){this.label=value;}}));
  h.context.document.querySelectorAll=(selector)=>selector==='[data-deck-new]'?badges:[];
  const fresh=()=>[...h.run('newSkins()')];
  // nothing kept on this device yet: nothing is counted until the flags are known
  h.run('deckSeen=null;page="home";deck="home";homeTab="play";youView="profile";myFlags.cards=["ripped-5d"];myFlags.unclaimed=[]');
  assert.deepEqual(fresh(),[]);assert.match(h.run('deckNewHtml()'),/^<span class="badge c-p1" data-deck-new aria-label="0 new card skins" hidden><\/span>$/);
  // then it starts from what is unlocked already: a design earned before is not new
  h.run('settleDeckSeen();renderDeckNew()');
  assert.deepEqual(fresh(),[]);assert.deepEqual(JSON.parse(stored['golf-deck-seen']),['ripped-5d']);assert.equal(badges[0].hidden,true);
  assert.doesNotMatch(h.run('deckHtml()'),/deck-new/);
  // a flag earned: its four designs are counted on both badges, and in a bar drawn afresh
  h.run('myFlags.cards=["ripped-5d","goose-qs","goose-qc","goose-qh","goose-qd"];renderDeckNew()');
  assert.deepEqual(fresh(),['goose-qs','goose-qc','goose-qh','goose-qd']);
  for(const badge of badges){assert.equal(badge.hidden,false);assert.equal(badge.textContent,4);assert.equal(badge.label,'4 new card skins');}
  assert.match(h.run('tabBarHtml("play")'),/data-home-tab="you"[^>]*><span class="tab-ico">(?:(?!<\/button>)[^])*?<\/svg><\/span><span class="badge c-p1" data-deck-new aria-label="4 new card skins">4<\/span><\/span><span class="tab-label">You<\/span><\/button>/);
  assert.match(h.run('youTabsHtml()'),/data-you-view="deck"[^]*?<span>Your Deck<\/span><span class="badge c-p1" data-deck-new aria-label="4 new card skins">4<\/span><\/button>/);
  assert.doesNotMatch(h.run('youTabsHtml()'),/data-you-view="profile"[^]*?data-deck-new[^]*?data-you-view="deck"/);
  // in Your Deck each of the four has a small NEW pill, in the box and worn alike; nothing else does
  const pills=()=>h.run('deckHtml()').split('data-deck-key="').slice(1).filter((part)=>part.includes('<span class="flag-new deck-new c-s4" aria-hidden="true">NEW</span></button>')).map((part)=>part.slice(0,part.indexOf('"')));
  assert.deepEqual(pills().sort(),['goose-qc','goose-qd','goose-qh','goose-qs']);
  h.run('deckChoices={"QH":"goose-qh"}');assert.deepEqual(pills().sort(),['goose-qc','goose-qd','goose-qh','goose-qs']);h.run('deckChoices={}');
  // opening Your Deck alone leaves them new
  h.run('homeTab="you";youView="deck";renderDeckNew()');assert.equal(fresh().length,4);assert.equal(badges[1].hidden,false);
  // a card tapped has been seen: its pill goes, and the counts are one fewer
  const removed=[];
  const card=(key)=>({dataset:{deckKey:key},querySelectorAll:(selector)=>selector==='.deck-new'?[{remove(){removed.push(key);}}]:[]});
  h.run('reducedMotion={matches:true}');
  h.context.tapped=card('goose-qh');h.run('seeDeckCard(tapped)');
  assert.deepEqual(fresh(),['goose-qs','goose-qc','goose-qd']);assert.deepEqual(removed,['goose-qh']);
  for(const badge of badges){assert.equal(badge.hidden,false);assert.equal(badge.textContent,3);assert.equal(badge.label,'3 new card skins');}
  assert.deepEqual(pills().sort(),['goose-qc','goose-qd','goose-qs']);
  assert.deepEqual(JSON.parse(stored['golf-deck-seen']).sort(),['goose-qh','ripped-5d']);
  // (a card that is not new: nothing changes)
  h.context.tapped=card('classic:AS');h.run('seeDeckCard(tapped)');h.context.tapped=card('goose-qh');h.run('seeDeckCard(tapped)');
  assert.equal(fresh().length,3);assert.deepEqual(removed,['goose-qh']);
  // the last of them tapped: the counts go
  for(const key of ['goose-qs','goose-qc','goose-qd']){h.context.tapped=card(key);h.run('seeDeckCard(tapped)');}
  assert.deepEqual(fresh(),[]);for(const badge of badges){assert.equal(badge.hidden,true);assert.equal(badge.label,'0 new card skins');}
  assert.doesNotMatch(h.run('deckHtml()'),/deck-new/);
  // a device with nothing kept, and a flag's Flag Complete! popup still waiting: that flag's designs are new
  h.run('deckSeen=null;youView="profile";myFlags.unclaimed=["Silly Goose"];settleDeckSeen()');
  assert.deepEqual(fresh(),['goose-qs','goose-qc','goose-qh','goose-qd']);
  assert.deepEqual([...h.run('flagSkins(FLAGS.find((flag)=>flag.name==="Tear it up!"))')],['ripped-5d']);
  assert.deepEqual([...h.run('flagSkins(FLAGS.find((flag)=>flag.name==="Good Sport"))')],[]);
});

test('with auto-accept on, a match found is never put to a player in the menus: they stay "In queue" until the table opens',async()=>{
  const h=harness();
  h.run('renderSocial=()=>{};renderHomeLive=()=>{};toast=(text)=>{(globalThis.toasts||=[]).push(text);};page="home"');
  const offer=(more='')=>`presenceState.queue={status:"offer",id:"o1",mode:"quick",opponent:"Bo",accepted:false${more}}`;
  const pill=()=>h.run('queuePillHtml(shownQueue())');
  // found, and accepted for them: the pill, Start a Game and Quick Play's line all say the queue still
  for(const more of ['',',accepted:true']){
    h.run(offer(more));
    assert.equal(h.run('quietOffer()'),true);assert.equal(h.run('shownQueue().status'),'waiting');
    assert.match(pill(),/^<div class="queue-pill quick"><span class="queue-info" role="status" aria-label="Quick Play: In queue">/);
    assert.doesNotMatch(pill(),/Match found|Accept|Waiting for|data-queue-reply/);assert.match(pill(),/data-queue-leave/);
    assert.equal(h.run('queueLabel()'),'In queue… tap to leave');assert.equal(h.run('queueStartLabel()'),'Quick Play · In queue… tap to leave');
  }
  // (the queue itself is as the server has it)
  assert.equal(h.run('presenceState.queue.status'),'offer');
  // at a table, or with the setting off: put to them as ever
  for(const how of ['page="room"','prefs.autoAccept=false']){
    h.run(`page="home";prefs.autoAccept=true;${how};${offer()}`);
    assert.equal(h.run('quietOffer()'),false);assert.match(pill(),/<b>Match found!<\/b>[^]*data-queue-reply="decline"[^]*data-queue-reply="accept"/);
    assert.equal(h.run('queueLabel()'),'Match found!');
    h.run(offer(',accepted:true'));assert.match(pill(),/Waiting for Bo…/);
  }
  // one that could not be accepted for them is shown, for its Accept button
  h.run('page="home";prefs.autoAccept=true;renderQueueBanner=()=>{globalThis.drawn=(globalThis.drawn||0)+1;}');
  h.context.fetch=async()=>({ok:false,status:500,json:async()=>({detail:'no'})});
  h.run('document.visibilityState="visible"');h.run(offer());await h.run('autoAcceptOffer()');
  assert.equal(h.run('quietOffer()'),false);assert.match(pill(),/data-queue-reply="accept"/);assert.ok(h.run('drawn')>=1);
  // (the next offer is quiet again)
  h.run('presenceState.queue={status:"offer",id:"o2",mode:"ranked",opponent:"Cy",accepted:false}');assert.equal(h.run('quietOffer()'),true);
  // Play Ranked tapped meanwhile leaves the queue, as it does while waiting
  assert.match(fs.readFileSync(path.join(__dirname,'app.js'),'utf8'),/if \(queuedIn\(mode\) && shownQueue\(\)\.status === "waiting"\) return await leaveQueue\(\);/);
  // the other player declined: nothing is said (they were in the queue all along); an offer that ran out is
  h.run('followTournament=async()=>{};presenceBusy=false;toasts=[]');
  let next={queue:{status:'waiting',mode:'ranked',notice:'Your opponent declined. Still looking for another player.'},queue_size:1,players:[],invitations:[],invited:[]};
  h.context.fetch=async()=>({ok:true,json:async()=>next});
  await h.run('pollPresence()');assert.deepEqual([...h.run('toasts')],[]);
  h.run('presenceState.queue={status:"offer",id:"o3",mode:"ranked",opponent:"Cy",accepted:true}');
  next={...next,queue:{status:'off',notice:'The queue offer expired. Join again when you are ready.'}};
  await h.run('pollPresence()');assert.deepEqual([...h.run('toasts')],['The queue offer expired. Join again when you are ready.']);
  // (a notice to someone who was shown the offer is passed on as ever)
  h.run('prefs.autoAccept=false;toasts=[];presenceState.queue={status:"offer",id:"o4",mode:"ranked",opponent:"Cy",accepted:false}');
  next={...next,queue:{status:'waiting',mode:'ranked',notice:'Your opponent declined. Still looking for another player.'}};
  await h.run('pollPresence()');assert.deepEqual([...h.run('toasts')],['Your opponent declined. Still looking for another player.']);
});

test('Aces marks what has changed since it was last looked at: counts on its tab and its views, and how far each player has moved',()=>{
  const h=harness();
  const stored={};
  h.context.localStorage.setItem=(key,value)=>{stored[key]=value;};
  const badges={};
  const badge=()=>({hidden:true,textContent:'',label:'',setAttribute(name,value){this.label=value;}});
  h.context.document.querySelectorAll=(selector)=>{const view=selector.match(/^\[data-aces-new="(\w+)"\]$/)?.[1];return view?[badges[view]||=badge()]:[];};
  const tab=badge();h.run('setCount=(id,count,label)=>{globalThis.tabCount=[id,count,label];}');
  const row=(id,more={})=>({id,label:id,mmr:1000,wins:1,draws:0,losses:0,best_streak:1,current_streak:0,level:1,points:1,puzzles:1,best_score:50,...more});
  const boards=(pvp,solo=['a'],puzzles=['a'],records={luck:{id:'a',label:'a'}})=>({pvp:pvp.map((id)=>row(id)),solo:solo.map((id)=>row(id)),puzzles:puzzles.map((id)=>row(id)),records});
  const set=(value)=>h.run(`homeData.boards=${JSON.stringify(value)}`);
  const counts=()=>Object.fromEntries(['records','pvp','solo','puzzles'].map((view)=>[view,h.run(`acesNewCount("${view}")`)]));
  h.run('acesSeen=null;page="home";deck="home";homeTab="play";acesView="records";refreshParked=()=>{globalThis.refreshed=(globalThis.refreshed||0)+1;}');
  // a device that has kept nothing starts from the boards as they are: nothing is marked
  set(boards(['a','b','c','d']));h.run('acesCheck()');
  assert.deepEqual(counts(),{records:0,pvp:0,solo:0,puzzles:0});assert.deepEqual(JSON.parse(stored['golf-aces-seen']).pvp,['a','b','c','d']);
  assert.deepEqual([...h.run('tabCount')].slice(0,2),['aces-new',0]);
  // then the boards change: d climbs two places (past b and c), e joins at the foot; a record changes hands
  set(boards(['a','d','b','c','e'],['a'],['a'],{luck:{id:'b',label:'b'}}));h.run('acesCheck()');
  // (counted: those who climbed or joined, not those they passed; and the record)
  assert.deepEqual(counts(),{records:1,pvp:2,solo:0,puzzles:0});
  assert.deepEqual([...h.run('tabCount')],['aces-new',3,'3 changes since you last looked']);
  assert.equal(badges.pvp.hidden,false);assert.equal(badges.pvp.textContent,2);assert.equal(badges.records.textContent,1);assert.equal(badges.solo.hidden,true);
  // each view's button on the strip has its count (as the Aces tab has them all, on the bar)
  assert.match(h.run('acesTabsHtml()'),/data-aces-view="pvp"[^>]*>[\s\S]*?<span>PvP<\/span><span class="badge c-p2" data-aces-new="pvp" aria-label="2 changes since you last looked">2<\/span><\/button>/);
  assert.match(h.run('tabBarHtml("play")'),/data-home-tab="aces"[^>]*><span class="tab-ico">[\s\S]*?<span id="aces-new" class="badge" hidden><\/span><\/span>/);
  // a board says how far each player has moved, on the corner of their card: up, down, or new to it
  h.run('acesView="pvp"');
  const pills=(html)=>[...html.matchAll(/aria-label="(\d+)\. (\w+),[^"]*?(?:, (up \d+ places?|down \d+ places?|new on the board))?">\s*(?:<span class="rank-move ([\w -]+)">([^<]*)<\/span>)?/g)].map((m)=>[m[2],m[4]||'',m[5]||'',m[3]||'']);
  assert.deepEqual(pills(h.run('acesPaneHtml()')),[['a','','',''],['d','up c-fw','+2','up 2 places'],['b','down c-p2','−1','down 1 place'],['c','down c-p2','−1','down 1 place'],['e','new c-s4','NEW','new on the board']]);
  // (a board with nothing to compare with marks nothing)
  assert.doesNotMatch(h.run('leaderboardBody("pvp",homeData.boards)'),/rank-move/);
  // looking at PvP marks it seen (its counts go, here and on the tab), but its cards keep their marks while it is in front
  h.run('homeTab="aces";acesCheck()');
  assert.deepEqual(counts(),{records:1,pvp:0,solo:0,puzzles:0});assert.equal(h.run('tabCount')[1],1);assert.equal(badges.pvp.hidden,true);
  assert.deepEqual(JSON.parse(stored['golf-aces-seen']).pvp,['a','d','b','c','e']);
  assert.equal(pills(h.run('acesPaneHtml()')).filter((row)=>row[1]).length,4);
  // (and a change while it is in front is marked from where the look began: d is now up three)
  set(boards(['d','a','b','c','e'],['a'],['a'],{luck:{id:'b',label:'b'}}));h.run('acesCheck()');
  assert.deepEqual(pills(h.run('acesPaneHtml()')).slice(0,2),[['d','up c-fw','+3','up 3 places'],['a','down c-p2','−1','down 1 place']]);assert.equal(h.run('acesNewCount("pvp")'),0);
  // Records: the record with a new holder has a NEW pill, the others none
  h.run('acesView="records";acesCheck()');
  assert.equal(h.run('refreshed'),1); // (PvP has left the front: a page of it kept in waiting is drawn again, unmarked)
  assert.deepEqual([...h.run('acesFreshRecords()')],['luck']);assert.equal(h.run('acesPaneHtml()').match(/<span class="flag-new record-new c-s4" data-record-new="luck">NEW<\/span>/g).length,1);
  // its pill goes five seconds after it has been seen (on screen, with Records in front), and stays gone however the page is drawn again;
  // one scrolled out of sight has not been seen, and waits
  const pill=(top)=>({dataset:{recordNew:'luck'},gone:false,getBoundingClientRect:()=>({top,bottom:top+20}),remove(){this.gone=true;}});
  h.run('globalThis.shownPills=[];page="home";deck="home";homeTab="aces";document.visibilityState="visible";innerHeight=800;reducedMotion={matches:true};root.querySelectorAll=(selector)=>selector.includes("[data-record-new]")?shownPills:[]');
  const below=pill(900);h.context.shownPills=[below];
  h.run('tendRecordPills(1000);tendRecordPills(9000)');assert.equal(below.gone,false);assert.deepEqual([...h.run('acesFreshRecords()')],['luck']);
  const seen=pill(300);h.context.shownPills=[seen];
  h.run('tendRecordPills(10000);tendRecordPills(14900)');assert.equal(seen.gone,false);
  h.run('tendRecordPills(15000)');assert.equal(seen.gone,true);
  assert.deepEqual([...h.run('acesFreshRecords()')],[]);assert.doesNotMatch(h.run('acesPaneHtml()'),/record-new/);
  // (another view in front, or the page in the background: nothing is being looked at, and the wait starts over)
  const later=pill(300);later.dataset.recordNew='other';h.context.shownPills=[later];
  h.run('tendRecordPills(20000);acesView="pvp";tendRecordPills(24000);acesView="records";tendRecordPills(26000)');assert.equal(later.gone,false);
  h.run('tendRecordPills(31000)');assert.equal(later.gone,true);
  h.run('root.querySelectorAll=()=>[]');
  assert.deepEqual(counts(),{records:0,pvp:0,solo:0,puzzles:0});assert.equal(h.run('tabCount')[1],0);
  // back on PvP: it was seen, so nothing is marked on it now
  h.run('acesView="pvp";acesCheck()');
  assert.doesNotMatch(h.run('acesPaneHtml()'),/rank-move/);
  // leaving Aces, then a change: counted on the tab again, and marked when it is next opened
  h.run('homeTab="play";acesCheck()');
  set(boards(['d','a','b','c','e'],['a'],['z','a'],{luck:{id:'b',label:'b'}}));h.run('acesCheck()');
  assert.deepEqual(counts(),{records:0,pvp:0,solo:0,puzzles:1});assert.equal(h.run('tabCount')[1],1);
  h.run('acesView="puzzles"');assert.deepEqual(pills(h.run('acesPaneHtml()')),[['z','new c-s4','NEW','new on the board'],['a','down c-p2','−1','down 1 place']]);
});

test('Puzzle Rush: a limited-time button, a queue pill like the other queues, and helpers for the table',async()=>{
  const h=harness();
  h.run('startOpen=true;presenceState.queue={status:"off"};raceLobby=null');
  const start=h.run('startGameHtml()');
  assert.match(start,/<button type="button" class="btn c-s5 race-mode start-mode" data-race-join>[^]*?Puzzle Rush<span class="sub" id="race-sub">1 min to race others in puzzles<\/span>[^]*?<span class="flag-new race-limited c-p2" data-race-pill><span>7 days left<\/span><\/span><span id="race-count" class="badge" hidden><\/span><\/button>/);
  // it is out for a week: the pill counts the days it has left (a day begun is a day left)
  const pillAt=(win)=>{h.run(`raceWin=${JSON.stringify(win)};raceWinAt=performance.now()`);return h.run('racePillHtml()').replace(/<svg[^]*?<\/svg>/,'[unlock]');};
  assert.equal(pillAt({open:true,opens_in:0,closes_in:7*86400,days:7}),'<span>7 days left</span>');
  assert.equal(pillAt({open:true,opens_in:0,closes_in:6*86400-5,days:7}),'<span>6 days left</span>');
  assert.equal(pillAt({open:true,opens_in:0,closes_in:3600,days:7}),'<span>1 day left</span>');
  // before it is released: a padlock and the time to go, to the second (hours:minutes:seconds, then minutes:seconds), and its button is locked
  assert.equal(pillAt({open:false,opens_in:5*3600+42*60+10,closes_in:8*86400,days:7}),'[unlock]<span>05:42:10</span>');
  assert.match(h.run('racePillHtml()'),/^<svg class="ico[^"]*"/);assert.equal(h.run('racePillHtml()').match(/<path d="([^"]*)"/)[1],h.run('glyph("lock.fill",12)').match(/<path d="([^"]*)"/)[1]);
  assert.equal(pillAt({open:false,opens_in:41*60+7,closes_in:8*86400,days:7}),'[unlock]<span>41:07</span>');
  // (Play Solo and Play Puzzles say only their names: no line under them)
  assert.match(h.run('startGameHtml()'),/data-nav="solo">[^]*?<span>Play Solo<\/span>[^]*?data-rule-puzzles>[^]*?<span>Play Puzzles<\/span>/);
  assert.deepEqual([h.run('raceWindowNow().open'),h.run('raceWindowNow().over')],[false,false]);
  // (pressed while locked, its button says how long in words)
  assert.deepEqual([4*3600+20*60+9,3600+60,3600,20*60+5,60,59].map((s)=>h.run(`raceUnlockWords(${s})`)),['4 hrs and 20 mins','1 hr and 1 min','1 hr and 0 mins','20 mins','1 min','less than a minute']);
  assert.match(h.run('startGameHtml()'),/class="btn c-s5 race-mode locked start-mode" data-race-join>/);
  // once it has gone, so has its button
  h.run('raceWin={open:false,opens_in:0,closes_in:0,days:7};raceWinAt=performance.now()');
  assert.equal(h.run('raceWindowNow().over'),true);assert.doesNotMatch(h.run('startGameHtml()'),/data-race-join/);
  h.run('raceWin={open:true,opens_in:0,closes_in:7*86400,days:7};raceWinAt=performance.now()');
  // in its queue: the pill the other queues have, in its own color, with Leave; and its button says so
  h.run('raceLobby={id:"r1",status:"gathering",players:[]}');
  assert.equal(h.run('raceWaiting()'),true);assert.equal(h.run('raceSub()'),'In queue… tap to leave');
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"race"})'),/^<div class="queue-pill race"><span class="queue-info" role="status" aria-label="Puzzle Rush: In queue">[^]*?data-race-leave aria-label="Leave the Puzzle Rush queue"/);
  // those waiting for a race count with the queues' on Start a Game's corner and the Play tab, you among them
  // from the moment you join (before the server next says how many there are) until you leave
  h.run('raceLobby=null;presenceState.queue_size=1;presenceState.quick_queue_size=0;presenceState.race_waiting=0;globalThis.drawBanner=renderQueueBanner;renderQueueBanner=()=>{}');
  assert.equal(h.run('queueWaiting()'),1);
  await h.run('followRace({id:"r1",status:"gathering",players:[{you:true}]})');
  assert.equal(h.run('raceWaiting()'),true);assert.equal(h.run('presenceState.race_waiting'),1);assert.equal(h.run('queueWaiting()'),2);
  await h.run('followRace({id:"r1",status:"gathering",players:[{you:true},{}]})');assert.equal(h.run('queueWaiting()'),3);
  h.run('api=async()=>({})');await h.run('leaveRace()');
  assert.equal(h.run('raceWaiting()'),false);assert.equal(h.run('queueWaiting()'),2);
  h.run('clearInterval(raceTimer);presenceState.queue_size=0;presenceState.race_waiting=0;renderQueueBanner=drawBanner');
  // (sat at a table for it: no longer in the queue)
  h.run('raceLobby={id:"r1",status:"countdown",room_id:"x",players:[]}');assert.equal(h.run('raceWaiting()'),false);
  assert.deepEqual(['90','59.9','9.01','0'].map((s)=>h.run(`raceClock(${s})`)),['1:30','1:00','0:10','0:00']);
  assert.deepEqual([1,2,3,11,22].map((n)=>h.run(`placeWord(${n})`)),['1st','2nd','3rd','11th','22nd']);
  assert.equal(h.run('raceNotYet({status:"countdown"})'),true);assert.equal(h.run('raceNotYet({status:"running"})'),false);
  assert.deepEqual([120,90,60].map((s)=>h.run(`raceLength(${s})`)),['2 minutes','90 seconds','1 minute']);
  // your points still flying to you are not yet shown: your score without them, and the place that leaves you in
  h.run('raceTest={players:[{name:"You",you:true,seat:0,points:6},{name:"Bo",seat:1,points:4},{name:"Cy",seat:2,points:3}]}');
  assert.deepEqual([...h.run('raceShown(raceTest,0).map((p)=>p.name+p.points)')],['You6','Bo4','Cy3']);
  assert.deepEqual([...h.run('raceShown(raceTest,2).map((p)=>p.name+p.points)')],['You4','Bo4','Cy3']);
  assert.deepEqual([...h.run('raceShown(raceTest,3).map((p)=>p.name+p.points)')],['Bo4','You3','Cy3']);
  // (level with someone meanwhile, whoever was ahead before stays ahead: you only pass them as the point lands)
  assert.deepEqual([...h.run('raceShown(raceTest,2,[1,0,2]).map((p)=>p.name+p.points)')],['Bo4','You4','Cy3']);
  assert.deepEqual([...h.run('raceShown(raceTest,3,[1,2,0]).map((p)=>p.name+p.points)')],['Bo4','Cy3','You3']);
  assert.equal(h.run('raceTest.players[0].points'),6);
  // what a racer says on the result is a speech bubble beside their name, in their color (as in a tournament's standings)
  h.run('state={viewer:0,names:["You"]};activeEmotes={101:{id:"gg",sequence:4,ends:Date.now()+4000},0:{id:"laughing",sequence:5,ends:Date.now()+4000}}');
  assert.match(h.run('rowEmote(101,"c-s1","Bo")'),/^<span class="spectator-emote from-left cup-emote c-s1" role="status" aria-label="Bo: Good game!" style="animation-delay:-\d+ms"><b class="spectator-say">Good game!<\/b><\/span>$/);
  assert.match(h.run('rowEmote(0,"c-s0","Ann")'),/^<span class="spectator-emote from-left cup-emote c-s0" role="status" aria-label="Ann: Laughing"[^>]*><img src="[^"]*" alt=""><\/span>$/);
  assert.equal(h.run('rowEmote(102,"c-s2","Cy")'),'');
  h.run('activeEmotes={};state=null');
  // (queued for a race, Start a Game says so without naming it again)
  h.run('raceLobby={id:"r1",status:"gathering",players:[]};startOpen=false;root.querySelector=(selector)=>selector===".start-btn"?(globalThis.startBtn||={innerHTML:"",querySelector:()=>null}):null;setCount=()=>{};renderStartLabel()');
  assert.match(h.run('startBtn.innerHTML'),/Start a Game<span class="sub">In queue… tap to leave<\/span>/);assert.doesNotMatch(h.run('startBtn.innerHTML'),/Puzzle Rush/);
  // before the start, every card of the hand is face down; once it is running, the puzzle's own show
  const slot=(visible)=>({visible,card:{label:"7",suit:"H",rank:7}});
  h.run(`state={id:"t",viewer:0,names:["Me","PuzzleBot"],round:1,puzzle:{kind:"move",race:{status:"countdown"}},game:{phase:"choose",players:[${JSON.stringify([slot(true),slot(false)])},${JSON.stringify([slot(true)])}],discard:null,held:null,draw_count:5,turn_order:[0,1],current:0}}`);
  assert.deepEqual([h.run('boardView().table["0:0"].key'),h.run('boardView().table["0:1"].key')],['X','X']);
  h.run('state.puzzle.race.status="running"');
  assert.notEqual(h.run('boardView().table["0:0"].key'),'X');assert.equal(h.run('boardView().table["0:1"].key'),'X');
});
// Your Deck: a card is carried as an emote is in Settings > Emotes (held a moment by a finger, moved a little by a mouse)
test('a card of Your Deck is carried onto the card it swaps with; let go anywhere else, or called off, it goes back',()=>{
  const h=harness();
  assert.match(h.run('deckHtml()'),/Tap a card, then the card to swap it with, or hold and drag it there/);
  // (a mouse pressed on such a card is picking it up, not turning the pages; a finger's swipe is free until the card is held)
  h.run('globalThis.card=(key,which,slot,box,equip)=>({dataset:{deckKey:key,deckCard:which,deckSlot:slot,...(equip?{deckEquip:equip}:{})},isConnected:true,style:{translate:"10px 20px"},classList:{add(){},remove(){},toggle(){},contains:()=>false},getBoundingClientRect:()=>({left:box[0],top:box[1],right:box[0]+50,bottom:box[1]+70}),closest(selector){return selector.includes("[data-deck-pick]")?this:null;}})');
  h.run('globalThis.queen=card("classic:QS","QS","deck",[100,100]);globalThis.goose=card("goose-qs","QS","box",[100,300],"QS:goose-qs");globalThis.ace=card("gold-as","AS","box",[160,300],"AS:gold-as")');
  h.run('page="home";deck="home";homeTab="you";startOpen=false;root.querySelector=(selector)=>selector==="[data-home]"?{}:selector.includes("data-you-shown")?{querySelectorAll:()=>[queen,goose,ace],contains:()=>true}:null');
  assert.equal(h.run('pagerBlocked(queen,"mouse")'),true);assert.equal(h.run('pagerBlocked(queen,"touch")'),false);
  // where it would land: only a card it can swap with (the same card, in the other place), and only under the pointer
  assert.equal(h.run('deckDropAt({el:queen},125,335)===goose'),true);
  assert.equal(h.run('deckDropAt({el:queen},185,335)'),null); // (another card's design)
  assert.equal(h.run('deckDropAt({el:queen},125,135)'),null); // (itself)
  assert.equal(h.run('deckDropAt({el:goose},125,135)===queen'),true);
  assert.equal(h.run('deckDropAt({el:queen},125,250)'),null); // (between them)
  // let go over it: the two swap (the design is the one from the box), and the click that follows is no tap
  h.run('globalThis.swaps=[];globalThis.sprung=[];swapDeckCard=(choice)=>swaps.push(choice);paintDeckPick=()=>{};motionFor=()=>({to(targets){sprung.push(targets);return this;},kick(){return this;}});globalThis.reducedMotion={matches:true};deckDragEnded=0;globalThis.getSelection=()=>({removeAllRanges(){}});haptic=()=>{}');
  h.run('deckPick="classic:QS";deckDrag={el:queen,pointer:1,active:true,moved:true,over:goose};deckDragEnd({pointerId:2,type:"pointerup"})');
  assert.equal(h.run('!!deckDrag'),true); // (another pointer's)
  h.run('deckDragEnd({pointerId:1,type:"pointerup"})');
  assert.deepEqual([...h.run('swaps')],['QS:goose-qs']);assert.equal(h.run('deckDrag'),null);assert.equal(h.run('deckPick'),null);assert.ok(h.run('deckDragEnded')>0);
  h.run('deckDrag={el:goose,pointer:1,active:true,moved:true,over:queen};deckDragEnd({pointerId:1,type:"pointerup"})');
  assert.deepEqual([...h.run('swaps')],['QS:goose-qs','QS:goose-qs']);
  // let go over nothing, or called off over a card: nothing swaps, and it is put down where it was
  h.run('deckPick="classic:QS";deckDrag={el:queen,pointer:1,active:true,moved:true,over:null};deckDragEnd({pointerId:1,type:"pointerup"})');
  h.run('sprung.length=0;deckPick="classic:QS";deckDrag={el:queen,pointer:1,active:true,moved:true,over:goose};deckDragEnd({pointerId:1,type:"pointercancel"})');
  assert.equal(h.run('swaps.length'),2);assert.equal(h.run('deckPick'),null);
  // (it glides back on its springs, upright again, as a card let go at the table does)
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('sprung'))),[{x:0,lean:0}]);
  // carried, it moves as a card does at the table: on its springs, leaning into the way it goes by how fast, upright again when it stops;
  // and from the press to the letting go, nothing on the page is selected as text
  // (every listener for the event hears it, as on a page; the ones for other screens want more of a page than this harness is)
  const fire=(type,event)=>h.listeners[type].forEach((listener)=>{try{listener(event);}catch{}});
  const root=h.context.document.documentElement;const marks=new Set();root.classList={add:(name)=>marks.add(name),remove:(name)=>marks.delete(name),toggle:(name,on)=>(on?marks.add(name):marks.delete(name)),contains:(name)=>marks.has(name)};
  h.run('sprung.length=0;globalThis.kicked=[];motionFor=()=>({to(targets){sprung.push(targets);return this;},kick(impulse){kicked.push(impulse);return this;}});seeDeckCard=()=>{};deckPick=null;deckDrag=null;globalThis.clock=1000;performance.now=()=>clock');
  fire('pointerdown',{target:h.run('queen'),button:0,pointerId:7,pointerType:'mouse',clientX:120,clientY:130});
  assert.equal(marks.has('carrying'),true);assert.equal(h.run('deckDrag.active'),false);
  let stopped=0;fire('selectstart',{preventDefault(){stopped++;}});assert.equal(stopped,1);
  h.run('clock+=16');fire('pointermove',{pointerId:7,pointerType:'mouse',clientX:122,clientY:131}); // (not far enough to be a carry yet)
  assert.equal(h.run('deckDrag.active'),false);assert.equal(h.run('sprung.length'),0);
  h.run('clock+=16');fire('pointermove',{pointerId:7,pointerType:'mouse',clientX:150,clientY:140});
  assert.equal(h.run('deckDrag.active'),true);assert.equal(h.run('deckPick'),'classic:QS');
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('sprung[0]'))),{scale:1.14,lift:1,y:-6});assert.deepEqual(JSON.parse(JSON.stringify(h.run('kicked'))),[{scale:2.4}]);
  const first=h.run('sprung.at(-1)');assert.equal(first.x,30);assert.equal(first.y,4);assert.ok(first.lean>0&&first.lean<=20,String(first.lean));
  h.run('clock+=16');fire('pointermove',{pointerId:7,pointerType:'mouse',clientX:60,clientY:140}); // (flung back the other way: it leans that way, and no further than a table's card)
  assert.equal(h.run('sprung.at(-1).x'),-60);assert.equal(h.run('sprung.at(-1).lean'),-20);
  // over the card it can swap with: a little pop, and letting go there swaps them
  h.run('clock+=16');fire('pointermove',{pointerId:7,pointerType:'mouse',clientX:125,clientY:335});
  assert.equal(h.run('deckDrag.over===goose'),true);assert.deepEqual(JSON.parse(JSON.stringify(h.run('kicked.at(-1)'))),{scale:1.2});
  fire('pointerup',{pointerId:7,type:'pointerup'});
  assert.deepEqual([...h.run('swaps')].at(-1),'QS:goose-qs');assert.equal(h.run('deckDrag'),null);assert.equal(marks.has('carrying'),false);
  stopped=0;fire('selectstart',{preventDefault(){stopped++;}});assert.equal(stopped,0); // (and text can be selected again)
  h.run('swaps.length=2');
  // held and let go where it was: it stays picked up, as a tap would leave it; a swipe that never held it carries nothing
  h.run('deckDragEnded=0;deckPick="classic:QS";deckDrag={el:queen,pointer:1,active:true,moved:false,held:false,over:null};deckDragEnd({pointerId:1,type:"pointerup"})');
  assert.equal(h.run('deckPick'),'classic:QS');assert.ok(h.run('deckDragEnded')>0);
  h.run('deckDragEnded=0;deckDrag={el:queen,pointer:1,active:false,moved:false,over:null};deckDragEnd()');
  assert.equal(h.run('deckDrag'),null);assert.equal(h.run('deckDragEnded'),0);assert.equal(h.run('swaps.length'),2);
});
test('Settings says whether offline play is good to go on this device, and a tap sets it up when it is not',async()=>{
  const h=harness();
  h.run('globalThis.stored={};localStorage.getItem=(key)=>stored[key]??null;localStorage.setItem=(key,value)=>{stored[key]=String(value);};globalThis.said=[];toast=(text)=>{said.push(text);}');
  h.run('navigator.serviceWorker={};window.caches={};globalThis.Worker=function(){}');
  const value=()=>h.run('settingsBodyHtml()').match(/data-offline-check[^]*?<b class="pref-value( on)?">([^<]*)<\/b>/).slice(1);
  assert.deepEqual(value(),[undefined,'Not set up']);
  assert.doesNotMatch(h.run('settingsBodyHtml({pages:false})'),/data-offline-status/); // (not in a table's menu)
  h.run('let finish;keepForOffline=()=>(offlineKeeping=new Promise((done)=>{finish=()=>{stored["golf-offline"]="{}";offlineKeeping=null;done(true);};}))');
  h.run('offlineCheck()');
  assert.deepEqual(value(),[undefined,'Setting up']);
  await h.run('finish(),offlineKeeping||Promise.resolve()');await h.run('Promise.resolve()');
  assert.deepEqual(value(),[' on','Ready']);
  h.run('offlineCheck()');
  assert.deepEqual([...h.run('said')],['Getting offline play ready on this device…','Puzzles, Solo and Pass & Play can be played on this device with no connection.','Puzzles, Solo and Pass & Play can be played on this device with no connection.']);
  h.run('delete stored["golf-offline"];delete navigator.serviceWorker;said.length=0;offlineCheck()');
  assert.deepEqual(value(),[undefined,'Unavailable']);assert.deepEqual([...h.run('said')],["This browser can't keep Golf for offline play."]);
  assert.match(fs.readFileSync(path.join(__dirname,'app.js'),'utf8'),/if \("offlineCheck" in data\) return offlineCheck\(\);/);
});
// Playing with no connection: solo games dealt in this browser (offline.js, offline-worker.js, sw.js)
test('with no connection Play Solo is dealt on this device, and its table answers the page as the server would',async()=>{
  const h=harness();
  h.run('globalThis.flips=0;offlineChanged=()=>{flips++;};globalThis.stored={};localStorage.getItem=(key)=>stored[key]??null;localStorage.setItem=(key,value)=>{stored[key]=String(value);};localStorage.removeItem=(key)=>{delete stored[key];}');
  assert.equal(h.run('offlineTable("offline-abc")'),true);assert.equal(h.run('offlineTable("abc")'),false);assert.equal(h.run('offlineTable(null)'),false);
  // a request that never reaches the site says so in words, and is marked; the next that does clears it
  assert.equal(h.run('offlineNow()'),false);
  h.run('globalThis.realFetch=fetch;fetch=async()=>{throw new TypeError("Failed to fetch");}');
  const failed=await h.run('api("/api/leaderboards").then(()=>null,(error)=>[error.message,error.offline])');
  assert.deepEqual([...failed],["Can't reach Golf. Check your connection.",true]);
  assert.equal(h.run('offlineNow()'),true);assert.equal(h.run('flips'),1);
  assert.equal(h.run('offlineNote("Loading…")'),"You're offline.");
  h.run('fetch=realFetch');await h.run('api("/api/leaderboards")');
  assert.equal(h.run('offlineNow()'),false);assert.equal(h.run('flips'),2);assert.equal(h.run('offlineNote("Loading…")'),'Loading…');
  h.run('navigator.onLine=false');
  assert.equal(h.run('offlineNow()'),true);assert.equal(h.run('unreachable().message'),"You're offline.");
  // the home screen says only that, and what can still be played (nothing, until what that takes is kept here)
  h.run('page="home";startOpen=true;presenceState.queue={status:"off"};raceLobby=null');
  assert.equal(h.run('offlineReady()'),false);
  assert.match(h.run('playPaneHtml()'),/^<div class="tab-body play-body offline-home"><header class="tab-head"><h1 class="tab-title" aria-label="You&#39;re Offline">[^]*<\/h1><p class="tab-sub">Open Golf with a connection once, and it can be played offline\.<\/p><\/header><\/div>$/);
  for(const here of ['data-nav="passplay"','data-nav="solo"','data-rule-puzzles']) assert.match(h.run('startGameHtml()'),new RegExp(`class="btn c-\\w+ offline start-mode" ${here}`));
  h.run('globalThis.Worker=function(){};stored["golf-offline"]=JSON.stringify({version:"v1",engine:"https://cdn.example/py/",python:"https://example.test/golf/api/offline/python?v=1"})');
  assert.equal(h.run('offlineReady()'),true);
  const offlineHome=h.run('playPaneHtml()');
  assert.match(offlineHome,/<p class="tab-sub">Play Puzzles, Solo or Pass &amp; Play matches!<\/p><\/header><\/div>$/);
  assert.doesNotMatch(offlineHome,/Daily Puzzle|Friends|Match History|Tutorial|credit/);
  // Start a Game: Play with Friends is Pass & Play, straight to its screen; it, Play Solo and Play Puzzles can be played, the rest are dimmed
  const list=h.run('startGameHtml()');
  assert.match(list,/<button type="button" class="btn c-p1 start-mode" data-nav="passplay">[^]*?<span>Pass &amp; Play<\/span>/);
  assert.doesNotMatch(list,/data-nav="friends"|Play with Friends/);
  assert.match(list,/class="btn c-p2 start-mode" data-nav="solo">/);assert.match(list,/class="btn c-p4 start-mode" data-rule-puzzles>/);
  for(const needs of ['data-queue-toggle="ranked"','data-queue-toggle="quick"','data-race-join']) assert.match(list,new RegExp(`class="btn c-\\w+ offline[\\w -]* start-mode" ${needs}`));
  assert.equal(h.run('startLabel()'),'');
  // (with a connection: the home screen and the list as ever)
  h.run('navigator.onLine=true');
  assert.match(h.run('playPaneHtml()'),/Daily Puzzle/);assert.match(h.run('startGameHtml()'),/data-nav="friends"[^]*?Play with Friends/);assert.doesNotMatch(h.run('startGameHtml()'),/ offline[\w -]* start-mode|data-nav="passplay"/);
  // Play Solo with no connection: no request is made of the site; the table is dealt here and sat down at
  h.run('navigator.onLine=false;globalThis.calls=[];globalThis.entered=null;enterRoom=(next)=>{entered=next;};toast=(text)=>{globalThis.said=text;};offlineCall=async(call,...args)=>{calls.push([call,...args]);return call==="resume"?null:{id:"offline-x1",status:"playing",offline:true,version:1};}');
  const before=h.requests.length;
  await h.run('playSolo()');
  assert.equal(h.requests.length,before);assert.equal(h.run('entered.id'),'offline-x1');assert.equal(h.run('said'),'Setting up the table on this device…');
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('calls'))),[['start',{username:'Alice',avatar:'a',deck:{}}]]);
  assert.equal(h.run('offlineSeated'),'offline-x1');
  // (a run against Golfbot kept on this device is picked up before a new one is dealt; a Pass & Play game kept here is not Play Solo's to pick up)
  h.run('calls=[];stored["golf-offline-table"]=JSON.stringify({kind:"solo",save:{room:{id:"offline-old"}}});offlineCall=async(call,...args)=>{calls.push(call);return {id:"offline-old",status:"playing",offline:true,version:9};}');
  assert.equal(h.run('offlineSavedId()'),'offline-old');assert.equal(h.run('offlineSavedKind()'),'solo');
  await h.run('playSolo()');assert.deepEqual([...h.run('calls')],['resume']);assert.equal(h.run('entered.id'),'offline-old');
  h.run('calls=[];stored["golf-offline-table"]=JSON.stringify({kind:"passplay",save:{room:{id:"offline-pp"}}})');
  await h.run('playSolo()');assert.deepEqual([...h.run('calls')],['start']);
  // Pass & Play and a puzzle are dealt here the same way: what the page sends the site goes to the table in this browser
  h.run('calls=[];offlineCall=async(call,...args)=>{calls.push([call,...args]);return {id:"offline-"+call,status:"playing",offline:true,version:1};}');
  assert.equal((await h.run('api("/api/pass-play","POST",{names:["Ann","Bo"],avatars:["a","b"],house_rules:true,first:"random",rules:{}})')).id,'offline-pass_play');
  assert.equal((await h.run('api("/api/rule-puzzle","POST",{addons:["v3"]})')).id,'offline-puzzle');
  // (a puzzle's with the add-on rules chosen for it: see puzzleRulesHtml)
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('calls'))),[['pass_play',{names:['Ann','Bo'],avatars:['a','b'],house_rules:true,first:'random',rules:{}}],['puzzle',{username:'Alice',avatar:'a',deck:{},addons:['v3']}]]);
  assert.equal(h.requests.length,before);
  // (nothing else is: a match with rules of its own against Golfbot, the Tutorial, a table for friends)
  for(const [url,body] of [['/api/solo',{practice:false}],['/api/tutorial',{}],['/api/lobbies',{}]]) assert.equal(h.run(`offlineDeal(${JSON.stringify(url)},"POST",${JSON.stringify(body)})`),null);
  h.run('fetch=async()=>{throw new TypeError("Failed to fetch");}');
  assert.deepEqual([...await h.run('api("/api/tutorial","POST",{}).then(()=>null,(error)=>[error.message,error.offline])')],["You're offline.",true]);
  h.run('fetch=realFetch');
  // with a connection it is the server's game, as ever; one in name only (the request never arrives) and it is dealt here after all
  h.run('navigator.onLine=true;stored["golf-offline-table"]=JSON.stringify({kind:"solo",save:{room:{id:"offline-old"}}})');
  await h.run('playSolo()');assert.equal(h.requests.at(-1).url,'/golf/api/solo');
  h.run('calls=[];fetch=async()=>{throw new TypeError("Failed to fetch");}');
  assert.equal((await h.run('api("/api/pass-play","POST",{names:["Ann","Bo"]})')).id,'offline-pass_play');assert.equal(h.run('offlineNow()'),true);
  h.run('fetch=realFetch');await h.run('api("/api/leaderboards")');
  // the next puzzle at a table being played here is dealt here, connection or not
  const asked=h.requests.length;
  h.run('calls=[];page="room";state={id:"offline-puzzle",puzzle:{kind:"move"}}');
  assert.equal((await h.run('api("/api/rule-puzzle","POST",{})')).id,'offline-puzzle');assert.equal(h.requests.length,asked);
  h.run('state={id:"a-server-table",puzzle:{kind:"move"}}');await h.run('api("/api/rule-puzzle","POST",{})');assert.equal(h.requests.at(-1).url,'/golf/api/rule-puzzle');
  h.run('state=null;page="home";offlineCall=async(call,...args)=>{calls.push(call);return {id:"offline-old",status:"playing",offline:true,version:9};};offlineSeated="offline-old"');
  // its table has no socket, and answers api() itself: the same addresses, no request of the site
  h.run('connectRoom("offline-old")'); // (there is no WebSocket in this harness to open)
  h.run('calls=[];offlineCall=async(call,...args)=>{calls.push([call,...args]);if(call==="act"&&args[0].version!==9)return Promise.reject(Object.assign(new Error("The table changed. Please try your action again."),{status:409}));return {id:"offline-old",version:10};}');
  const made=h.requests.length;
  await h.run('api("/api/lobbies/offline-old/action","POST",{action:"draw",version:9})');
  await h.run('api("/api/lobbies/offline-old/preview","POST",{action:"swap",index:2,version:9})');
  await h.run('api("/api/lobbies/offline-old/emote","POST",{emote:"gg"})');
  await h.run('api("/api/lobbies/offline-old/state")');
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('calls'))),[['act',{action:'draw',version:9}],['preview',{action:'swap',index:2,version:9}],['emote','gg'],['state']]);
  assert.deepEqual([...await h.run('api("/api/lobbies/offline-old/action","POST",{action:"draw",version:3}).then(()=>null,(error)=>[error.message,error.status])')],['The table changed. Please try your action again.',409]);
  assert.equal(h.requests.length,made);
  assert.equal(h.run('offlineRoute("/api/lobbies/abc123/action","POST",{})'),null);assert.equal(h.run('offlineRoute("/api/solo","POST",{})'),null);
  // (a table that is not the one here, nor the one kept: gone, as the server says of one it has closed)
  assert.deepEqual([...await h.run('api("/api/lobbies/offline-other/state").then(()=>null,(error)=>[error.message,error.status])')],['That table is not being played any more.',404]);
  // what the worker hands back with a table is put by, so the game is still there next time
  assert.deepEqual(JSON.parse(JSON.stringify(h.run('offlineKept({id:"offline-old",version:11,kept:"{\\"save\\":{\\"room\\":{\\"id\\":\\"offline-old\\"}}}"})'))),{id:'offline-old',version:11});
  assert.equal(h.run('offlineSavedId()'),'offline-old');
  // getting up: the table is forgotten
  assert.deepEqual(JSON.parse(JSON.stringify(await h.run('api("/api/lobbies/offline-old/leave","POST")'))),{ok:true});
  assert.equal(h.run('offlineSavedId()'),null);assert.equal(h.run('offlineSeated'),null);
  // opened with no connection: the page was told of the session long ago, so the table to go back to is the one kept here
  h.run('navigator.onLine=false;session.room_id="a-server-table";presenceState.queue={status:"waiting",mode:"ranked"};siteOut=false;offlineBoot()');
  assert.equal(h.run('session.room_id'),null);assert.equal(h.run('presenceState.queue.status'),'off');assert.equal(h.run('siteOut'),true);
  h.run('stored["golf-offline-table"]=JSON.stringify({save:{room:{id:"offline-kept"}}});offlineBoot()');assert.equal(h.run('session.room_id'),'offline-kept');
  h.run('navigator.onLine=true;siteOut=false;session.room_id="a-server-table";offlineBoot()');assert.equal(h.run('session.room_id'),'a-server-table');
});
test('the service worker hands back what was kept when the site cannot be reached, and nothing but the network\'s when it can',async()=>{
  const kept=new Map(),put=[],asked=[];
  let up=true;
  const strip=(url)=>url.split('?')[0];
  const urlOf=(request)=>typeof request==='string'?new URL(request,'https://example.test/golf/sw.js').href:request.url;
  const cache={
    async match(request,options={}){const url=urlOf(request);if(kept.has(url))return kept.get(url).clone();if(options.ignoreSearch)for(const [key,value] of kept)if(strip(key)===strip(url))return value.clone();return undefined;},
    async put(request,response){put.push(urlOf(request));kept.set(urlOf(request),response);},
  };
  const handlers={};
  const context=vm.createContext({URL,Response,Promise,setTimeout,console,caches:{open:async()=>cache},
    fetch:async(request)=>{asked.push(urlOf(request));if(!up)throw new TypeError('Failed to fetch');return new Response(`network:${urlOf(request)}`,{headers:{'content-type':urlOf(request).includes('/static/')?'text/plain':'text/html; charset=utf-8'}});},
    self:{addEventListener:(type,handler)=>{handlers[type]=handler;},registration:{scope:'https://example.test/golf/'},skipWaiting(){},clients:{claim(){}}}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'sw.js'),'utf8'),context,{filename:'sw.js'});
  const get=async(url,{mode='cors',method='GET'}={})=>{let answer;handlers.fetch({request:{url,method,mode},respondWith:(promise)=>{answer=promise;}});return answer===undefined?undefined:answer.then((response)=>response.text(),(error)=>`error:${error.message}`);};
  // what the service worker leaves alone: anything but a GET, the API, other sites
  assert.equal(await get('https://example.test/golf/api/solo',{method:'POST'}),undefined);
  assert.equal(await get('https://example.test/golf/api/presence'),undefined);
  assert.equal(await get('https://accounts.example/gsi/client'),undefined);
  assert.equal(await get('https://example.test/golf/privacy',{mode:'navigate'}),undefined);
  // the page: the site's, and kept; the site out of reach, the one kept, marked as such
  assert.equal(await get('https://example.test/golf/',{mode:'navigate'}),'network:https://example.test/golf/');
  await new Promise((done)=>setImmediate(done));
  assert.deepEqual(put,['https://example.test/golf/offline-shell']);
  kept.set('https://example.test/golf/offline-shell',new Response('<!doctype html>\n<html lang="en"><body>kept</body></html>'));
  up=false;
  assert.equal(await get('https://example.test/golf/lobby/offline-abc',{mode:'navigate'}),'<!doctype html>\n<html data-offline-shell lang="en"><body>kept</body></html>');
  // a file named by its version never changes: what is kept answers, with no request made; one not kept is fetched and kept
  kept.set('https://example.test/golf/static/app.js?v=abc',new Response('kept app'));
  kept.set('https://example.test/golf/static/assets/card-back.png?k=123',new Response('kept back'));
  kept.set('https://cdn.jsdelivr.net/pyodide/v1/full/pyodide.mjs',new Response('kept python'));
  up=true;asked.length=0;put.length=0;
  assert.equal(await get('https://example.test/golf/static/app.js?v=abc'),'kept app');
  assert.equal(await get('https://cdn.jsdelivr.net/pyodide/v1/full/pyodide.mjs'),'kept python');
  assert.deepEqual(asked,[]);
  assert.equal(await get('https://example.test/golf/static/style.css?v=new'),'network:https://example.test/golf/static/style.css?v=new');
  assert.deepEqual(put,['https://example.test/golf/static/style.css?v=new']);
  // any other file is the network's while there is one (so a new picture is seen at once)…
  assert.equal(await get('https://example.test/golf/static/assets/card-back.png'),'network:https://example.test/golf/static/assets/card-back.png');
  // …and what is kept when there is not: under whatever version it was kept, or the one asked for is not there
  up=false;
  assert.equal(await get('https://example.test/golf/static/assets/card-back.png'),'kept back');
  assert.equal(await get('https://example.test/golf/static/assets/card-back.png?v=2'),'kept back');
  assert.equal(await get('https://example.test/golf/static/app.js?v=older'),'kept app');
  assert.equal(await get('https://example.test/golf/static/assets/never-kept.png'),'error:Failed to fetch');
});
test('the offline game\'s worker reads Pyodide and the game from what was kept itself, needing no service worker (an iPhone\'s gave it none)',async()=>{
  const engine='https://cdn.jsdelivr.net/pyodide/v1/full/',python='https://example.test/golf/api/offline/python?v=1';
  const kept=new Map([[engine+'pyodide.mjs','kept loader'],[engine+'pyodide.asm.wasm','kept wasm'],[python,'{"files":{}}']]);
  const looked=[],asked=[];
  const posted=[];
  const self={location:{href:'https://example.test/golf/static/offline-worker.js'},fetch:async(url)=>{asked.push(String(url));throw new TypeError('Failed to fetch');}};
  const context=vm.createContext({URL,Blob,Response,Request,Promise,JSON,String,Error,TypeError,Object,setTimeout,clearTimeout,console,self,postMessage:(message)=>posted.push(message),
    caches:{open:async(name)=>({match:async(url)=>{looked.push([name,String(url)]);return kept.has(String(url))?new Response(kept.get(String(url))):undefined;}})}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'offline-worker.js'),'utf8'),context,{filename:'offline-worker.js'});
  // (asked to load: Pyodide's own modules are looked for in the cache the page names, before any network)
  await self.onmessage({data:{id:1,call:'load',args:[{engine,python,cache:'golf-offline-v1'}]}});
  assert.ok(looked.some(([name,url])=>name==='golf-offline-v1'&&url===engine+'pyodide.mjs'));
  assert.ok(looked.some(([,url])=>url===engine+'pyodide.asm.mjs'));
  // (what isn't kept goes to the network, which is down: the load fails, and says so)
  assert.equal(posted.at(-1).id,1);assert.ok('error' in posted.at(-1));
  // what Pyodide and the game fetch is answered from what was kept, with no network at all
  assert.equal(await (await self.fetch(engine+'pyodide.asm.wasm')).text(),'kept wasm');
  assert.equal(await (await self.fetch(new URL(python))).text(),'{"files":{}}');
  assert.ok(!asked.includes(engine+'pyodide.asm.wasm')&&!asked.includes(python));
  // (anything else is the network's)
  await assert.rejects(self.fetch('https://example.test/golf/api/presence'),/Failed to fetch/);
  assert.ok(asked.includes('https://example.test/golf/api/presence'));
});
test('offline play that is set up but will not start says so, and is not told it was never set up',async()=>{
  const h=harness();
  h.run('globalThis.stored={"golf-offline":JSON.stringify({version:"v1",engine:"https://cdn.example/py/",python:"https://example.test/golf/api/offline/python?v=1"})};localStorage.getItem=(key)=>stored[key]??null;localStorage.setItem=(key,value)=>{stored[key]=String(value);}');
  h.run('globalThis.sent=[];globalThis.Worker=function(){this.postMessage=(message)=>{sent.push(message);Promise.resolve().then(()=>this.onmessage({data:{id:message.id,error:"no wasm"}}));};this.terminate=()=>{};};console.error=()=>{}');
  const failed=await h.run('offlineCall("start",{}).then(()=>null,(error)=>[error.message,error.offline])');
  assert.deepEqual([...failed],["Offline play couldn't start on this device. Try again, or open Golf with a connection.",true]);
  // (the worker is told which cache the page kept everything in)
  assert.equal(h.run('sent[0].call'),'load');assert.equal(h.run('sent[0].args[0].cache'),'golf-offline-v1');
  // with nothing kept at all, it was never set up
  h.run('delete stored["golf-offline"]');
  const never=await h.run('offlineCall("start",{}).then(()=>null,(error)=>error.message)');
  assert.equal(never,"Offline play isn't set up on this device yet. Open Golf with a connection first.");
});
// a player's page: what is on it comes in from the top down the once, as a tab's rows and cards do
test('a profile just opened gives everything on it a turn to come in: each number a row at a time, cards from their grid\'s turn',()=>{
  const h=harness();
  const part=(classes,{children=[],cards=false}={})=>{const set=new Set(classes.split(' ')),turns={};return {classes:set,turns,children,classList:{contains:(name)=>set.has(name),add:(name)=>set.add(name)},style:{setProperty:(name,value)=>{turns[name]=value;}},querySelector:(selector)=>(cards&&selector==='.record-slot'?{}:null)};};
  const rows=[part('board-row'),part('board-row'),part('board-row')];
  const parts=[part('profile-head'),part('btn profile-friend'),part('list leader-list profile-rows',{children:rows}),part('tab-head'),part('flag-grid',{cards:true}),part('tab-head')];
  const body=part('profile-body',{children:parts});
  h.context.holder={querySelector:(selector)=>(selector==='.profile-body'?body:null)};
  h.run('globalThis.reducedMotion={matches:false};profileEnter(holder)');
  assert.equal(body.classes.has('entering'),true);
  // (who they are, the friend button, then their numbers one by one, then each heading and what is under it)
  assert.deepEqual([parts[0],parts[1],...rows,parts[3],parts[4],parts[5]].map((el)=>el.turns['--p']),[0,1,2,3,4,5,6,7]);
  assert.deepEqual(parts[2].turns,{}); // (the list itself takes no turn: its rows do)
  // (a grid of cards is not moved as well: its cards pop for themselves, from its turn)
  assert.deepEqual(parts.map((el)=>el.classes.has('enters')),[true,true,false,true,false,true]);
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(css,/\.profile-body\.entering > \.enters,\n\.profile-body\.entering \.profile-rows \.board-row \{\n  animation: row-in 0\.45s var\(--spring\) calc\(min\(var\(--p, 0\), 14\) \* 55ms \+ 60ms\) both;/);
  assert.match(css,/\.profile-body\.entering \.record-slot \{\n  animation-delay: calc\(min\(var\(--p, 0\), 14\) \* 55ms \+ min\(var\(--i\), 9\) \* 45ms \+ 60ms\);/);
  // with motion reduced, or nothing there to bring in (the profile did not load), nothing is marked
  const still=part('profile-body',{children:[part('profile-head')]});
  h.context.holder={querySelector:()=>still};h.run('reducedMotion={matches:true};profileEnter(holder)');
  assert.equal(still.classes.has('entering'),false);assert.deepEqual(still.children[0].turns,{});
  h.run('reducedMotion={matches:false};profileEnter({querySelector:()=>null});profileEnter(null)');
});

// a player's page: their record, each count with its letter; and the friends who are online, beside the table on a large screen
test('a profile writes a record as its wins, losses and draws each with its letter, Golfbot\'s too',()=>{
  const h=harness();
  h.run('leaderboardCache={records:{}};myFlags={earned:[],progress:{}}');
  const bot=h.run(`profileHtml(${JSON.stringify({id:'bot:golfbot',label:'Golfbot',personal:{vs_people:{wins:12,losses:7,draws:1,games:20},pvp_streak:{streak:4},most_time:{seconds:7200}}})},null)`);
  assert.match(bot,/<strong>Record vs People<\/strong><\/div><b class="rate">12W-7L-1D<small><\/small><\/b>/);assert.doesNotMatch(bot,/12–7–1/);
  const side=(wins)=>({profile:{id:'account:'+wins,label:'P'+wins},overall:{rounds:10,round_wins:wins,round_losses:3,round_draws:1,round_win_rate:.6,match_wins:2,match_losses:1,match_draws:0,match_win_rate:.66}});
  const page=h.run(`profileHtml(${JSON.stringify({id:'account:9',label:'Ann',unique_name:'ann',flags:[],personal:{}})},${JSON.stringify({player:side(6),comparison:side(4)})},{compareOpen:true})`);
  assert.match(page,/<th scope="row">Game record<\/th><td>6W-3L-1D<\/td><td>4W-3L-1D<\/td>/);
  assert.match(page,/<th scope="row">Series record<\/th><td>2W-1L-0D<\/td><td>2W-1L-0D<\/td>/);
  assert.doesNotMatch(page,/W–L–D/);
});
test('beside the table, on a large screen: your friends, slim, with no MMR and one mark each',()=>{
  const h=harness();
  const friend=(name,status,more={})=>({id:'account:'+name,unique_name:name.toLowerCase(),display_name:name,avatar:'dog',mmr:1200,status,...more});
  h.run(`state={id:"t",viewer:0,names:["Me","Bo"]};homeData.friends={signed_in:true,friends:${JSON.stringify([friend('Ann','in_game',{room_id:'r1',points:12}),friend('Bea','puzzle'),friend('Cy','online'),friend('Dee','offline',{last_seen:1})])}}`);
  const html=h.run('boardFriendsHtml()');
  assert.match(html,/^<span class="box-label">Friends<\/span><div class="bf-list" role="list">/);
  // every friend, as the Play tab's box lists them: their avatar, their name, and a mark with no words by it
  // (a dot in a game, orange, and a dot online, green; none for one who is not online); no MMR, no points, nothing to press
  const rows=html.split('<div class="bf-row ').slice(1);
  assert.equal(rows.length,4);
  assert.match(rows[0],/^playing" role="listitem" aria-label="Ann, in a game"><span class="bf-ava">[^]*?<\/span><b>Ann<\/b><span class="bf-state" aria-hidden="true">/);
  assert.match(rows[1],/^playing" role="listitem" aria-label="Bea, solving the puzzle">/);
  assert.match(rows[2],/^online" role="listitem" aria-label="Cy, online">/);
  assert.match(rows[3],/^offline" role="listitem" aria-label="Dee, offline"><span class="bf-ava">[^]*?<\/span><b>Dee<\/b><span class="bf-state" aria-hidden="true"><\/span><\/div>/);
  const marks=rows.map((row)=>row.slice(row.indexOf('class="bf-state"')));
  // (here alone the binoculars are a dot: the same small circle as the online one, told apart by the row's colors)
  assert.equal(marks[0]===marks[1],true);assert.equal(marks[0],marks[2]);assert.doesNotMatch(html,/binoculars/);
  assert.equal((marks[0].match(/<svg/g)||[]).length,1);
  { const sheet=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
    assert.match(sheet,/\.bf-row\.playing \.bf-state \{\n    --fill: var\(--s4b, var\(--fw3\)\);\n    --stroke: var\(--s4, var\(--fw\)\);\n  \}/);
    assert.match(sheet,/\.bf-row\.online \.bf-state \{\n    --fill: var\(--fw\);\n    --stroke: var\(--paper\);\n  \}/); }
  assert.doesNotMatch(html,/1,?200|MMR|pts|<button|data-watch|In-game|Online<|Active/);
  for(const row of rows) assert.doesNotMatch(row.replace(/<svg[^]*?<\/svg>/g,'').replace(/aria-label="[^"]*"/,''),/>[^<]*(online|game|puzzle|ago)[^<]*</i);
  // no friends, or the Tutorial's table: no panel at all
  h.run('homeData.friends.friends=[]');assert.equal(h.run('boardFriendsHtml()'),'');
  h.run(`homeData.friends.friends=${JSON.stringify([friend('Cy','online')])};state.tutorial=true`);assert.equal(h.run('boardFriendsHtml()'),'');
  h.run('state.tutorial=false;homeData.friends=null');assert.equal(h.run('boardFriendsHtml()'),'');
  // however many there are, each has a row (the list scrolls inside the panel)
  h.run(`homeData.friends={signed_in:true,friends:${JSON.stringify(Array.from({length:14},(_,i)=>friend('F'+i,'online')))}}`);
  const many=h.run('boardFriendsHtml()');assert.equal(many.split('<div class="bf-row ').length-1,14);assert.doesNotMatch(many,/more/);
  // drawn into its place at the table, as tall as the action bar across from it (where that stands at the table's side);
  // taken down when there is nobody to show
  const holder={dataset:{},innerHTML:'',hidden:true,style:{}};
  h.context.holder=holder;h.context.bar={offsetHeight:452};
  h.run('globalThis.barAt="absolute";getComputedStyle=()=>({position:barAt});board.el={isConnected:true,querySelector:(selector)=>selector==="[data-board-friends]"?holder:selector==="[data-actionbar]"?bar:null};renderBoardFriends()');
  assert.equal(holder.hidden,false);assert.equal(holder.innerHTML,many);assert.equal(holder.style.height,'452px');
  h.context.bar.offsetHeight=510;h.run('sizeBoardFriends()');assert.equal(holder.style.height,'510px'); // (the bar grew: a move clock at its head)
  h.run('barAt="static";sizeBoardFriends()');assert.equal(holder.style.height,''); // (a narrow screen: the bar lies along the bottom, and there is no panel)
  h.run('barAt="absolute";homeData.friends.friends=[];renderBoardFriends()');assert.equal(holder.hidden,true);assert.equal(holder.innerHTML,'');
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(css,/\n\.board-friends \{\n  display: none;\n\}\n@media \(min-width: 900px\) and \(min-aspect-ratio: 1\/1\) \{\n  \.board-friends:not\(\[hidden\]\) \{\n[^}]*?display: flex;/);
  assert.equal(h.run('BOARD_FRIENDS_SCREEN'),'(min-width: 900px) and (min-aspect-ratio: 1/1)');
  // asked after only where it is on show: at a table, on such a screen, signed in
  const asked=()=>h.requests.filter((request)=>request.url==='/golf/api/friends').length;
  h.run('page="room";session.account={id:"42"};document.visibilityState="visible";refreshBoardFriends(true)');assert.equal(asked(),0); // (a small screen)
  h.run('boardFriendsScreen.matches=true;refreshBoardFriends(true)');assert.equal(asked(),1);
  h.run('refreshBoardFriends()');assert.equal(asked(),1); // (not again so soon)
  h.run('page="home";refreshBoardFriends(true)');assert.equal(asked(),1);
  h.run('page="room";session.account=null;refreshBoardFriends(true)');assert.equal(asked(),1);
});

test('a player\'s page is as wide as the home screen; Match History\'s "ago" is the size of the Friends box\'s',()=>{
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  const rule=(selector)=>css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')} \\{([^}]*)\\}`))?.[1]||'';
  assert.match(rule('.page'),/max-width: 48rem;/);assert.match(rule('.page.scroll.profile-page'),/max-width: 48rem;/);
  const size=(block)=>block.match(/font: 700 ([\d.]+rem)/)?.[1];
  assert.equal(size(rule('.mh-when')),'1.3rem');assert.equal(size(rule('.mh-when')),size(rule('.friend-status')));
});
// the welcome: a newcomer's first screen, before the home screen
test('someone new to Golf is welcomed first: Learn to Play! goes to the Tutorial, skip to the home screen, and it is not shown again',async()=>{
  const h=harness();
  assert.equal(h.run('NEW_HERE'),true); // (this harness keeps nothing: a device never played on)
  h.run('globalThis.stored={};localStorage.getItem=(key)=>stored[key]??null;localStorage.setItem=(key,value)=>{stored[key]=String(value);};session={username:"Player",avatar:"a",account:null,room_id:null};prefs.tutorial=0;location.search=""');
  // who it is for: a newcomer, not signed in, at no table, who has not started the Tutorial, with the site in reach
  assert.equal(h.run('welcomeDue()'),true);
  for(const [change,undo] of [['session.account={id:"1"}','session.account=null'],['session.room_id="t"','session.room_id=null'],['prefs.tutorial=20','prefs.tutorial=0'],['navigator.onLine=false','navigator.onLine=true']]){
    h.run(change);assert.equal(h.run('welcomeDue()'),false,change);h.run(undo);
  }
  assert.equal(h.run('welcomeDue()'),true);
  // (and only at the front door: a link to somewhere else in Golf is not interrupted)
  const source=fs.readFileSync(path.join(__dirname,'app.js'),'utf8');
  assert.match(source,/if \(path === "\/" && typeof welcomeDue === "function" && welcomeDue\(\)\) return welcomePage\(\);/);
  const css0=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  // the screen: "Welcome to" over the wordmark, a line about the game, and skip beside Learn to Play!
  const html=h.run('welcomeHtml()');
  assert.match(html,/^<div class="page welcome-page">\s*<div class="welcome-mid">\s*<h1 class="tab-title welcome-title" aria-label="Welcome to Golf"><span class="arc" aria-hidden="true">/);
  // (each letter of the title has its turn to come in: nine of them, the space apart)
  assert.deepEqual([...html.matchAll(/<span class="arc-ch" style="--n:(\d+);transform:/g)].map((m)=>Number(m[1])),[0,1,2,3,4,5,6,7,8]);
  assert.equal(html.match(/<span class="arc-ch space">/g).length,1);
  assert.match(html,/<div class="welcome-logo"><span class="logo" role="img" aria-label="Golf">(?:(?!<\/div>)[^])*<span class="lg club">/);assert.doesNotMatch(html,/<a class="logo|data-nav="home"/);
  assert.match(html,/<p class="tab-sub welcome-sub">A custom version of the classic card game, designed by <a href="https:\/\/spencersteadman\.com" target="_blank" rel="noopener">Spencer<svg class="[^"]*\bout-arrow\b[^"]*"[^]*?<\/svg><\/a> and <a href="https:\/\/sleptsov\.dev" target="_blank" rel="noopener">Alex<svg class="[^"]*\bout-arrow\b[^"]*"[^]*?<\/svg><\/a>\.<\/p>/);
  // (the same two links as the home screen's credit)
  assert.equal(h.run('madeBy("Spencer")').startsWith('<a href="https://spencersteadman.com" target="_blank" rel="noopener">Spencer<'),true);
  assert.match(css0,/\.welcome-sub a \{\n  color: inherit;\n  text-decoration: none;\n  white-space: nowrap;\n\}/);
  assert.match(html,/<div class="welcome-foot">\s*<button type="button" class="close-btn c-fw welcome-skip" data-welcome-skip aria-label="Skip the tutorial"><svg[^>]*>(?:(?!<\/svg>)[^])*<\/svg><span>Skip<\/span><\/button>\s*<button type="button" class="btn c-p3 grow welcome-learn" data-welcome-learn>[^]*?<span>Learn to Play!<\/span>[^]*?<\/button>/);
  // Learn to Play!: remembered, and into the Tutorial; skip: remembered, and to the home screen. Either way, once
  h.run('globalThis.went=[];page="welcome";reducedMotion={matches:true};root.querySelector=()=>null;startTutorial=async()=>{went.push("tutorial");};home=()=>{went.push("home");};toast=(text)=>went.push("toast:"+text)');
  await h.run('leaveWelcome(true)');
  assert.deepEqual([...h.run('went')],['tutorial']);assert.equal(h.run('stored["golf-welcomed"]'),'1');assert.equal(h.run('welcomeDue()'),false);
  await h.run('leaveWelcome(false)');assert.deepEqual([...h.run('went')],['tutorial']); // (already on its way)
  h.run('welcomeSeen=false;went.length=0;page="welcome"');await h.run('leaveWelcome(false)');assert.deepEqual([...h.run('went')],['home']);
  // (the Tutorial cannot be dealt: the home screen, with why)
  h.run('welcomeSeen=false;went.length=0;page="welcome";startTutorial=async()=>{throw new Error("The server has too many tables.");}');
  await h.run('leaveWelcome(true)');assert.deepEqual([...h.run('went')],['home','toast:The server has too many tables.']);
  // (taken somewhere else while it was leaving: left where they are)
  h.run('welcomeSeen=false;went.length=0;page="room"');await h.run('leaveWelcome(true)');assert.deepEqual([...h.run('went')],[]);
  // `?welcome` shows it to anyone, to look at (until it has been left)
  h.run('welcomeSeen=false;session.account={id:"1"};location.search="?welcome"');assert.equal(h.run('welcomeDue()'),true);
  // it comes in a piece at a time, waits lightly alive, and leaves the way it is headed; with motion reduced it is simply there
  const css=fs.readFileSync(path.join(__dirname,'style.css'),'utf8');
  assert.match(css,/\.welcome-title \.arc-ch \{\n  animation: welcome-pop 0\.6s var\(--spring\) calc\(var\(--n, 0\) \* 55ms \+ 200ms\) both;/);
  for(const name of ['welcome-pop','welcome-drop','welcome-rise','welcome-float']) assert.match(css,new RegExp(`@keyframes ${name} \\{`));
  assert.match(css,/\.welcome-page\.leaving\.to-table \.welcome-mid \{/);assert.match(css,/\.welcome-page\.leaving\.to-home \.welcome-mid \{/);
  assert.match(css,/:root\.reduce-motion \.welcome-page \* \{\n  animation: none !important;\n\}\n@media \(prefers-reduced-motion: reduce\) \{\n  \.welcome-page \* \{\n    animation: none !important;/);
  // (nothing moved by `transform`, which the stickers inside use for their tilts and drift)
  const block=css.slice(css.indexOf('/* ---------- the welcome'),css.indexOf('/* ---------- friends, beside the table'));
  assert.doesNotMatch(block.replace(/\/\*[^]*?\*\//g,'').replace(/transform-origin/g,''),/transform/);
  // the two buttons at the foot are not animated: no rule gives them, or anything in them, an animation, and leaving only fades them
  const rules=block.replace(/\/\*[^]*?\*\//g,'');
  for(const [,selector,body] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if(/welcome-(foot|skip|learn)/.test(selector)) assert.doesNotMatch(body,/animation|translate|scale|rotate/,selector.trim());
  for(const gone of ['welcome-up','welcome-breathe','welcome-swing','welcome-swing-back','welcome-nudge']) assert.doesNotMatch(css,new RegExp(`${gone}\\b`));
  assert.doesNotMatch(html.slice(html.indexOf('<div class="welcome-foot">')),/class="[^"]*\bidle\b/);
  // a debug server's Settings can show it again
  assert.match(source,/\$\{DEBUG \? `<p class="hint dark debug-label">Debug<\/p><div class="menu-list">[^`]*<button type="button" class="btn c-p1" data-welcome-demo>\$\{tilted\("figure\.golf", 26\)\} Show the welcome screen<\/button><\/div>` : ""\}/);
  assert.match(source,/if \("welcomeDemo" in data\) return welcomeAgain\(\);/);
  h.run('welcomeSeen=true;globalThis.shown=[];show=(name)=>shown.push(name)');h.run('welcomeAgain()');
  assert.deepEqual([...h.run('shown')],['welcome']);assert.equal(h.run('welcomeSeen'),false);
});

// Rule Draft: a limited-time mode, queued for as Quick Play is, with the rules drafted before each game
test('Rule Draft has a button of its own in Start a Game, locked until it is out, and a lavender queue pill',()=>{
  const h=harness();
  h.run('startOpen=true;presenceState.queue={status:"off"};presenceState.draft_queue_size=2');
  h.run('draftWindowTold({open:true,opens_in:0,closes_in:3*86400+5,days:7})');
  const html=h.run('startGameHtml()');
  assert.match(html,/class="btn c-s5 race-mode draft-mode start-mode" data-queue-toggle="draft">[^]*?Rule Draft<span class="sub" id="draft-sub">Draft your rules, then play<\/span>[^]*?data-draft-pill><span>4 days left<\/span>/);
  assert.equal(h.run('queueWaiting()'),2);
  // (before it is out: there, but locked, with the time to go)
  h.run('draftWindowTold({open:false,opens_in:3700,closes_in:3700+7*86400,days:7})');
  assert.match(h.run('startGameHtml()'),/race-mode draft-mode locked start-mode" data-queue-toggle="draft">[^]*?data-draft-pill><svg[^]*?<span>01:01:40<\/span>/);
  // (once it has gone, so has its button)
  h.run('draftWindowTold({open:false,opens_in:0,closes_in:0,days:7})');
  assert.doesNotMatch(h.run('startGameHtml()'),/data-queue-toggle="draft"/);
  // (not released yet: no sign of it, whatever the dates; only a debug server says it is)
  h.run('draftWindowTold({open:false,opens_in:0,closes_in:0,days:7,released:false})');
  assert.doesNotMatch(h.run('startGameHtml()'),/Rule Draft/);
  // its pill: Quick Play's, in lavender, naming the mode
  // (a limited-time mode's pill: Puzzle Rush's, in its dark blue; never the draft's own overlay class)
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"draft"})'),/^<div class="queue-pill race">[^]*<b>Rule Draft<\/b>/);
  assert.doesNotMatch(h.run('queuePillHtml({status:"waiting",mode:"draft"})'),/\bdraft\b"/);
  const offer=h.run('queuePillHtml({status:"offer",mode:"draft",opponent:"Bo",accepted:false,lobby:{best_of:null,series_mode:"points",house_rules:false}})');
  assert.match(offer,/aria-label="Rule Draft match found"/);assert.match(offer,/Casual games · rules drafted/);assert.match(offer,/class="btn c-s5 queue-accept"/);
});

test('the draft: two rules to keep one of, your picks under them, your opponent\'s over them, smaller',()=>{
  const h=harness();
  h.run(`catalog=[{key:"holdem",name:"Hold em",description:"Poker"},{key:"king_queen",name:"K-Q",description:"Column"},{key:"v10",name:"V10",description:"Vee"},{key:"beggars",name:"Beggars",description:"Guess"}]`);
  assert.match(h.run('draftRuleHtml("holdem",{pick:true})'),/^<button type="button" class="draft-card panel c-p1" data-draft-pick="holdem" aria-label="Keep Hold em: Poker">[^]*<strong class="draft-name">Hold em<\/strong><span class="draft-text">Poker<\/span><\/button>$/);
  // (a drafted rule, small: its name alone; then an empty place for each still to come)
  const row=h.run('draftRowHtml(["v10"],3,"c-s1")');
  assert.match(row,/^<span class="draft-card panel c-s1 small" role="img" aria-label="V10" title="Vee">[^]*<strong class="draft-name">V10<\/strong><\/span>/);
  assert.doesNotMatch(row,/draft-text/);
  assert.equal((row.match(/draft-card panel small empty/g)||[]).length,2);
});

test('notifications: a switch for new splits and limited-time modes, sent with the subscription',()=>{
  const h=harness();
  h.run('prefs.alerts=true');
  assert.match(h.run('alertsHtml()'),/New splits &amp; limited-time modes|New splits & limited-time modes/);
  assert.deepEqual({...h.run('alertsWanted({alerts:true,dropAlerts:true})')}.drops,true);
  assert.equal(h.run('alertsWanted({alerts:false,dropAlerts:true})').drops,false);
  assert.ok(h.run('DEVICE_PREFS').includes('dropAlerts'));
});

test('Rule Draft deals J-J and Q-Q as two rules; a table with one of them names and draws that pair alone',()=>{
  const h=harness();
  h.run(`catalog=[{key:"royal_pairs",name:"J-J / Q-Q: bonus swap",description:"A face-up pair..."}]`);
  assert.match(h.run('draftRuleHtml("royal_jacks",{pick:true})'),/data-draft-pick="royal_jacks" aria-label="Keep J-J: bonus swap: A face-up pair of Jacks[^]*<strong class="draft-name">J-J: bonus swap<\/strong>/);
  assert.match(h.run('draftRuleHtml("royal_queens",{small:true})'),/<strong class="draft-name">Q-Q: bonus swap<\/strong>/);
  // at a table that drafted Jacks alone: its name, its words and its one sticker
  const jacks=h.run('ruleAsPlayed(catalog[0],{royal_pairs:true,royal_only:"J"})');
  assert.equal(jacks.name,'J-J: bonus swap');assert.match(jacks.description,/pair of Jacks/);
  assert.equal(h.run('ruleAsPlayed(catalog[0],{royal_pairs:true,royal_only:""})').name,'J-J / Q-Q: bonus swap');
  h.run('state={rules:{royal_pairs:true,royal_only:"Q"}}');
  const stickers=h.run('variantsHtml("royal_pairs")');
  assert.match(stickers,/Queen pair/);assert.doesNotMatch(stickers,/Jack pair/);
  assert.equal(h.run('rulesSummary({royal_pairs:true,royal_only:"Q"})'),'Q-Q');
  assert.equal(h.run('rulesSummary({royal_pairs:true})'),'J-J/Q-Q');
});

test('Beggars: the guess card has no way to pass, and a switch to save the guess for the rest of the game',()=>{
  const h=harness();
  h.run(`var modalHolder={innerHTML:""};board.el={querySelector:()=>modalHolder};board.signatures={};board.guessSave=false;
    state={viewer:0,names:["Ada","Cy"],game:{legal:{guess:true},guess_target:4}}`);
  h.run('renderModal()');
  let html=h.run('modalHolder.innerHTML');
  assert.doesNotMatch(html,/data-guess="pass"|Pass on the guess/);
  assert.equal((html.match(/class="rank-sticker" data-guess="\d+"/g)||[]).length,13);
  assert.match(html,/class="btn c-p4 pref guess-save" role="switch" aria-checked="false" data-guess-save>[^]*Save choice and don't show again<\/span><b class="pref-value">Off<\/b>/);
  assert.match(html,/Just for this game\./);
  h.run('board.guessSave=true;renderModal()');
  html=h.run('modalHolder.innerHTML');
  assert.match(html,/aria-checked="true" data-guess-save>[^]*<b class="pref-value on">On<\/b>/);
  assert.match(html,/guessed for you for the rest of this game/);
});

test('Beggars: a saved guess made without asking is told, to the guesser too',()=>{
  const h=harness();
  h.run(`var told=[];toast=(text)=>told.push(text);board.guessSeen="";state={id:"t",round:1,viewer:0,names:["Ada","Cy"],game:{last_guess:{player:0,owner:1,rank:12,card:12,correct:true,saved:true,count:3}}}`);
  h.run('reportGuess()');
  assert.equal(h.run('told[0]'),"Beggars: your saved guess, Queen, was right for Cy's card!");
  h.run(`state={id:"t",round:1,viewer:1,names:["Ada","Cy"],game:{last_guess:{player:0,owner:1,rank:7,card:9,correct:false,saved:true,count:4}}};board.guessSeen=""`);
  h.run('reportGuess()');
  assert.equal(h.run('told[1]'),"Beggars: Ada guessed a 7 (their saved guess) for your card. It was a 9.");
  // (a guess of your own you made yourself is not told back to you)
  h.run(`state.viewer=0;state.game.last_guess={player:0,owner:1,rank:7,card:9,correct:false,saved:false,count:5};board.guessSeen=""`);
  h.run('reportGuess()');
  assert.equal(h.run('told.length'),2);
});

test('a rule puzzle\'s rules tag: the House rules always in, padlocked; the add-ons chosen with a checkbox, kept for the next puzzle',()=>{
  const h=harness();
  h.run(`catalog=[{key:"v10",name:"V10 engine",description:"Vee"},{key:"king_queen",name:"K-Q",description:"Column"},{key:"v3",name:"V3",description:"Three"},{key:"colorblind",name:"Colorblind",description:"Suits"}];
    state={spectator:false,puzzle:{kind:"move",rule:"v10",house:["v10","king_queen"],addons:["v3","colorblind"]}}; prefs.puzzleAddons="colorblind";`);
  const html=h.run('puzzleRulesHtml()');
  assert.match(html,/<h3>Puzzle rules<\/h3>/);
  // (House rules: a padlock, no checkbox)
  assert.match(html,/data-flip="puzzle:v10"[^]*?<span class="rule-check locked" role="img" aria-label="V10 engine: always in"/);
  assert.doesNotMatch(html,/data-puzzle-addon="v10"|data-puzzle-addon="king_queen"/);
  // (add-ons: a checkbox each, on as chosen)
  assert.match(html,/role="checkbox" aria-checked="false" data-puzzle-addon="v3" data-enable="true"/);
  assert.match(html,/role="checkbox" aria-checked="true" data-puzzle-addon="colorblind" data-enable="false"/);
  assert.deepEqual([...h.run('puzzleAddons()')],["colorblind"]);
  // (not in a Puzzle Rush, nor at any other table)
  h.run('state.puzzle.race={}');assert.equal(h.run('puzzleRulesHtml()'),'');
  h.run('state.puzzle={kind:"daily"}');assert.equal(h.run('puzzleRulesHtml()'),'');
});

test('Your Deck is kept with the settings: a device\'s deck from before moves into them, and the account\'s wins',()=>{
  const h=harness();
  h.run('globalThis.stored={};localStorage.getItem=(key)=>stored[key]??null;localStorage.setItem=(key,value)=>{stored[key]=String(value);}');
  // (a deck this device kept before: it goes into the settings, and so to the account)
  h.run('stored["golf-deck"]=JSON.stringify({AS:"hole-in-one"});prefs.deck="";loadDeck()');
  assert.deepEqual({...h.run('deckChoices')},{AS:"hole-in-one"});
  assert.deepEqual(JSON.parse(h.run('prefs.deck')),{AS:"hole-in-one"});
  // (the account's, once read, is the deck: this device keeps a copy)
  assert.equal(h.run('prefs.deck=JSON.stringify({QS:"goose-qs"});loadDeck()'),true);
  assert.deepEqual({...h.run('deckChoices')},{QS:"goose-qs"});
  assert.deepEqual(JSON.parse(h.run('stored["golf-deck"]')),{QS:"goose-qs"});
  // (a card worn or taken off is saved there too)
  h.run('equipSkin("5D","ripped-5d")');
  assert.deepEqual(JSON.parse(h.run('prefs.deck')),{QS:"goose-qs","5D":"ripped-5d"});
  // (nothing readable: no designs, not an error)
  h.run('prefs.deck="{oops";loadDeck()');assert.deepEqual({...h.run('deckChoices')},{});
});

test('Leaving a queue takes you and your count off its badges at once, and a presence update from before it does not bring them back',async()=>{
  const h=harness();
  h.run('followTournament=async()=>{};presenceBusy=false;session={username:"Ann",avatar:"frog"};renderSocial=()=>{}');
  h.run('presenceState={...presenceState,queue:{status:"waiting",mode:"quick"},queue_size:2,quick_queue_size:3,draft_queue_size:0,race_waiting:0,players:[],invitations:[],invited:[]}');
  // a presence update asked for while still in the queue, answered only after leaving
  let answer;const pending=new Promise((resolve)=>{answer=resolve;});
  h.context.fetch=async()=>pending;
  const poll=h.run('pollPresence()');
  // leaving: off, and one fewer in Quick Play, before the server has answered
  let left;const leaving=new Promise((resolve)=>{left=resolve;});
  h.context.fetch=async()=>leaving;
  const leave=h.run('leaveQueue()');
  assert.equal(h.run('presenceState.queue.status'),'off');
  assert.equal(h.run('presenceState.quick_queue_size'),2);
  // then the server's own counts
  left({ok:true,json:async()=>({status:'off',counts:{queue_size:1,quick_queue_size:2,draft_queue_size:0,race_waiting:0}})});await leave;
  assert.equal(h.run('presenceState.queue_size'),1);
  // the old update comes in: it still had them waiting, with the count as it was, and is not believed
  answer({ok:true,json:async()=>({queue:{status:'waiting',mode:'quick'},queue_size:2,quick_queue_size:3,draft_queue_size:0,race_waiting:0,players:[],invitations:[],invited:[]})});await poll;
  assert.equal(h.run('presenceState.queue.status'),'off');
  assert.deepEqual([h.run('presenceState.queue_size'),h.run('presenceState.quick_queue_size')],[1,2]);
  // (the next one is)
  h.context.fetch=async()=>({ok:true,json:async()=>({queue:{status:'off'},queue_size:4,quick_queue_size:2,draft_queue_size:1,race_waiting:0,players:[],invitations:[],invited:[]})});
  await h.run('pollPresence()');
  assert.equal(h.run('presenceState.queue_size'),4);
});

test('a card burning burns over the table, out of its slot: nothing the slot does next hides or cuts it short',()=>{
  const source=fs.readFileSync(path.join(__dirname,'board.js'),'utf8');
  const burn=source.slice(source.indexOf('function burnCard('),source.indexOf('function cssColor('));
  // (laid over the table as a card in flight is, not inside the slot, which the stylesheet hides
  // while a card flies into it or its pile is empty, and which a flip or a pop sets moving)
  assert.match(burn,/layer\.className = "flyer burn-layer"/);
  assert.match(burn,/layer\.append\(ghost\)/);
  assert.doesNotMatch(burn,/slot\.append\(ghost\)/);
  // (and the results wait for it)
  assert.match(burn,/tableBusy\(BURN_MS \+ 60\)/);
  // cut by a clip-path, not a mask picture: Safari showed the card as all cut away (gone) while
  // each frame's new mask was still being decoded
  assert.match(burn,/ghost\.style\.clipPath = ghost\.style\.webkitClipPath = /);
  assert.doesNotMatch(burn,/maskImage|toDataURL/);
});

// Rule Bonanza and Fog of War: limited-time modes queued for as Quick Play is (limited_modes.py)
test('Rule Bonanza and Fog of War each have a button in Start a Game, locked until out, gone when not released',()=>{
  const h=harness();
  h.run('startOpen=true;presenceState.queue={status:"off"};presenceState.ltm_queue_sizes={bonanza:2,fog:1}');
  const open={open:true,opens_in:0,closes_in:3*86400+5,days:7,released:true};
  h.run(`ltmWindowsTold(${JSON.stringify({bonanza:open,fog:open})})`);
  const html=h.run('startGameHtml()');
  assert.match(html,/class="btn c-s5 race-mode ltm-mode start-mode" data-queue-toggle="bonanza">[^]*?Rule Bonanza<span class="sub" id="bonanza-sub">Every rule, all at once<\/span>[^]*?data-ltm-pill="bonanza"><span>4 days left<\/span>/);
  assert.match(html,/data-queue-toggle="fog">[^]*?Fog of War<span class="sub" id="fog-sub">Their cards stay hidden<\/span>[^]*?data-ltm-pill="fog"><span>4 days left<\/span>/);
  assert.equal(h.run('queueWaiting()'),3);
  // (before it is out: there, but locked, with the time to go)
  h.run(`ltmWindowsTold(${JSON.stringify({bonanza:{open:false,opens_in:3700,closes_in:3700+7*86400,days:7,released:true},fog:open})})`);
  assert.match(h.run('startGameHtml()'),/race-mode ltm-mode locked start-mode" data-queue-toggle="bonanza">[^]*?data-ltm-pill="bonanza"><svg[^]*?<span>01:01:40<\/span>/);
  // (not released: no sign of either, as before anything is told)
  const closed={open:false,opens_in:0,closes_in:0,days:7,released:false};
  h.run(`ltmWindowsTold(${JSON.stringify({bonanza:closed,fog:closed})})`);
  assert.doesNotMatch(h.run('startGameHtml()'),/Rule Bonanza|Fog of War/);
  assert.doesNotMatch(harness().run('startOpen=true;presenceState.queue={status:"off"};startGameHtml()'),/Rule Bonanza|Fog of War/);
});

test('their queue pills, offers, intro sheets and labels',()=>{
  const h=harness();
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"bonanza"})'),/^<div class="queue-pill race">[^]*<b>Rule Bonanza<\/b>/);
  assert.match(h.run('queuePillHtml({status:"waiting",mode:"fog"})'),/^<div class="queue-pill race">[^]*<b>Fog of War<\/b>/);
  const offer=(mode,house)=>h.run(`queuePillHtml({status:"offer",mode:"${mode}",opponent:"Bo",accepted:false,lobby:{best_of:null,series_mode:"points",house_rules:${house}}})`);
  assert.match(offer('bonanza',false),/aria-label="Rule Bonanza match found"/);assert.match(offer('bonanza',false),/Casual games · every rule</);
  assert.match(offer('fog',true),/aria-label="Fog of War match found"/);assert.match(offer('fog',true),/Casual games · their cards hidden · House rules/);
  assert.match(offer('fog',true),/class="btn c-s5 queue-accept"/);
  // (what the page's own scripts return is compared as JSON: their arrays are another realm's)
  const json=(code)=>h.run(`JSON.stringify(${code})`);
  assert.equal(json('[modeIcon({quick:true,ltm:"bonanza"}),modeIcon({quick:true,ltm:"fog"}),modeIcon({quick:true})]'),
    JSON.stringify([['wand.and.stars','Rule Bonanza'],['questionmark.circle.fill','Fog of War'],['bolt.fill','Quick Play']]));
  assert.equal(json('[ltmIntroWanted("bonanza"),ltmIntroWanted("fog")]'),'[true,true]');
  assert.equal(json('[LTM_INTRO.bonanza.pref,LTM_INTRO.fog.pref,prefs.bonanzaIntroHidden,prefs.fogIntroHidden]'),'["bonanzaIntroHidden","fogIntroHidden",false,false]');
  assert.equal(h.run('LTM_INTRO.fog.lines[0]'),'Casual games against another player, on House rules, with one twist: you never see their cards.');
});

test('Fog of War: the other hand is six fogged places, their drawn card a card back, their score a question mark',()=>{
  const h=harness();
  const up={visible:true,card:{rank:7,label:"7",suit:"S",points:7}}, down={visible:false,card:null}, fog={visible:false,card:null,fog:true};
  h.run(`state={id:"r",round:1,viewer:0,names:["A","B"],avatars:[null,null],skins:[{},{}],ltm:"fog",quick:true,
    game:{fog:true,phase:"choose",current:1,turn_order:[0,1],players:[[${JSON.stringify(up)},${Array(5).fill(JSON.stringify(down)).join()}],[${Array(6).fill(JSON.stringify(fog)).join()}]],
      discard:{rank:3,label:"3",suit:"H",points:3},held:null,held_hidden:true,draw_count:30,scores:[7,null],effect_totals:[7,null]}}`);
  const view=h.run('boardView()');
  assert.deepEqual([0,1,2,3,4,5].map(i=>[view.table[`1:${i}`].key,view.table[`1:${i}`].fog]),Array(6).fill(['X',true]));
  // (your own face-down cards are card backs with no fog)
  assert.deepEqual([view.table['0:1'].key,view.table['0:1'].fog,view.table['0:0'].fog],['X',false,false]);
  assert.equal(view.table['held:'].key,'X');
  assert.equal(h.run('JSON.stringify([fogScore(null),fogScore(12),fogScore(0)])'),'["?",12,0]');
  // (no fog: the drawn card as it always was)
  h.run('state.game.fog=false;state.game.held_hidden=false;state.game.held={rank:9,label:"9",suit:"C",points:9}');
  assert.notEqual(h.run('boardView().table["held:"].key'),'X');
});

test('Fog of War: a fogged place says so, and the tags and rules sheet of a hidden hand show no numbers',()=>{
  const h=harness();
  const down={visible:false,card:null}, fog={visible:false,card:null,fog:true};
  h.run(`catalog=[{key:"angel_numbers",name:"Angel numbers",description:"Angels."}];
    state={id:"r",round:1,viewer:0,names:["A","Bo"],avatars:[null,null],skins:[{},{}],ltm:"fog",quick:true,house_rules:true,best_of:null,series_mode:"points",rules:{angel_numbers:true},history:[],wins:[0,0],points:[0,0],timeline:[],
    game:{fog:true,phase:"choose",current:1,turn_order:[0,1],players:[[${Array(6).fill(JSON.stringify(down)).join()}],[${Array(6).fill(JSON.stringify(fog)).join()}]],
      discard:null,held:null,held_hidden:true,draw_count:30,scores:[0,null],effect_totals:[0,null],base_scores:[0,null],effects:[[],[]],modifier_counts:[0,0],rule_previews:[{},{}],legal:{},last_move:"Bo swapped a card."}}`);
  const label=(ref,key)=>h.run(`(()=>{const slot=document.createElement("button"),find=slot.querySelector;slot.insertAdjacentHTML=()=>{};slot.querySelector=(key)=>key.startsWith(":scope")?null:find.call(slot,key);applySlot(slot,boardView().table["${key}"],${JSON.stringify(ref)});return slot.attributes["aria-label"];})()`);
  assert.equal(label([1,4],'1:4'),"Bo's hidden card, row 2, column 2");
  assert.equal(label([0,4],'0:4'),'Your face-down card, row 2, column 2');
  assert.equal(label(['held',null],'held:'),'Drawn card, hidden');
  // (their rules sheet: the rules being played, and no tally of what they are worth to a hand nobody sees)
  const sheet=h.run('rulesSheet(1)').replace(/<svg[^]*?<\/svg>/g,'');
  assert.match(sheet,/Angel numbers/);assert.match(sheet,/Hidden by the fog · House rules/);
  assert.doesNotMatch(sheet,/Active score|Face-up cards|rules in play|rule-state|null|NaN|undefined/);
  assert.match(h.run('rulesSheet(0)'),/0 rules in play · House rules[^]*Active score<\/span><b>0 pts/);
});

/** A Fog of War table whose cards' moves are written down, not played (motion.js is not in this harness):
 *  `go(change)` changes the game, brings the table up to date, and returns what moved, from where to where. */
function fogTable({reduced=false}={}){
  const h=harness(), {context}=h, moves=[], timers=[];
  const fake=(name,ref)=>{
    const classes=new Set();
    return {name,dataset:{ref:JSON.stringify(ref)},attributes:{},innerHTML:'',isConnected:true,remove(){this.isConnected=false;},
      classList:{add:(...c)=>c.forEach(one=>classes.add(one)),remove:(...c)=>c.forEach(one=>classes.delete(one)),contains:c=>classes.has(c),
        toggle:(c,on)=>{on?classes.add(c):classes.delete(c);}},
      setAttribute(key,value){this.attributes[key]=value;},insertAdjacentHTML(){},querySelector:key=>key===".card-flip"?{innerHTML:''}:null};
  };
  const hand=fake('hand',null), slots=new Map(), tags=context.document.createElement('div'); // (tags: the rest of the table)
  hand.insertAdjacentHTML=()=>{hand.lastElementChild=fake('middle',null);};
  for(const seat of [0,1]) for(let i=0;i<6;i++) slots.set(`${seat}:${i}`,fake(`${seat}:${i}`,[seat,i]));
  for(const pile of ['draw','under','held','discard']) slots.set(`${pile}:`,fake(pile,[pile,null]));
  Object.assign(context,{reducedMotion:{matches:reduced},cancelFlights(){},poseOf:slot=>slot.name,setTimeout:(fn,ms)=>timers.push({fn,ms}),
    flyCard:({from,to,faceFrom,faceTo,onLand})=>{moves.push(`${from}>${to.name} ${faceFrom?'up':'down'}>${faceTo?'up':'down'}`);onLand?.();},
    popSlot:slot=>moves.push(`pop ${slot.name}`),flipSlot:(slot,up,delay=0)=>moves.push(`flip ${slot.name} ${delay}`),
    motionFor:slot=>({values:{},reset(){},to({face}){moves.push(`hold ${slot.name} ${face}`);}}),
    testSlots:slots,testBoard:{isConnected:true,querySelectorAll:()=>[],
      querySelector:key=>key==="[data-hand='opp']"?hand:key==="[data-hand='opp'] .slot.dragging"?[...slots.values()].find(slot=>slot.name.startsWith('1:')&&slot.classList.contains('dragging'))||null:tags.querySelector(key)}});
  const card=(label,suit)=>({rank:5,label,suit,points:5});
  const hidden=(fog)=>Array.from({length:6},()=>({visible:false,card:null,...(fog?{fog:true}:{})}));
  context.testState={id:'r',round:1,viewer:0,names:['A','B'],avatars:[null,null],skins:[{},{}],ltm:'fog',quick:true,status:'playing',connected:[true,true],rules:{},
    game:{fog:true,phase:'choose',current:1,turns:4,scores:[0,null],effect_totals:[0,null],modifier_counts:[0,0],effects:[[],[]],legal:{},turn_order:[0,1],players:[hidden(false),hidden(true)],discard:card('3','H'),held:null,held_hidden:false,draw_count:30,last_move:''}};
  h.run('state=testState;board.el=testBoard;board.slots=testSlots;board.view=boardView();');
  const go=change=>{moves.length=0;change(context.testState.game);h.run('{const view=boardView();syncCards(board.view,view);board.view=view;}');return [...moves];};
  return {h,go,hand,slots,timers,card,tags};
}

test('Fog of War: a discard that changed without a swap is not said to have gone through their hand',()=>{
  // (a bonus swap of the two piles, theirs or yours; and lines that say nothing of a swap)
  for(const line of ['B used a bonus swap.','A used a bonus swap.','B took their turn.','A move was made.','B discarded 7S.']){
    const t=fogTable();
    assert.deepEqual(t.go(g=>{g.discard=t.card('7','S');g.last_move=line;}),['pop discard'],line);
    assert.equal(t.hand.lastElementChild,undefined,line);
  }
});

test('Fog of War: what they keep goes into the middle of their hand, what they throw away comes from where it was',()=>{
  const t=fogTable();
  assert.deepEqual(t.go(g=>{g.held_hidden=true;}),['draw>held down>down']);
  assert.deepEqual(t.go(g=>{g.held_hidden=false;g.discard=t.card('7','S');g.last_move='B swapped a card.';}),['held>middle down>down','middle>discard down>up']);
  // (it sinks into the smoke, then is gone)
  const middle=t.hand.lastElementChild;
  assert.ok(middle.classList.contains('sinking'));
  t.timers.forEach(({fn})=>fn());
  assert.equal(middle.isConnected,false);
  // (the drawn card thrown away, and one whose line is not known: neither goes near their hand)
  for(const line of ['B discarded 8S.','A move was made.']){
    const u=fogTable();
    u.go(g=>{g.held_hidden=true;});
    assert.deepEqual(u.go(g=>{g.held_hidden=false;g.discard=u.card('8','S');g.last_move=line;}),['held>discard down>up'],line);
  }
  // (the top discard taken: seen going in, face up)
  const v=fogTable();
  assert.deepEqual(v.go(g=>{g.discard=v.card('9','C');g.last_move='B swapped a card.';}),['discard>middle up>down','middle>discard down>up']);
  // (drawn and kept since this page last heard: the go-fish pile is a card down, or was made up again)
  for(const count of [29,41]){
    const w=fogTable();
    assert.deepEqual(w.go(g=>{g.discard=w.card('9','C');g.draw_count=count;g.last_move='B swapped a card.';}),['draw>middle down>down','middle>discard down>up'],String(count));
  }
});

test('Fog of War: your own bonus swap with one of their places goes to that place',()=>{
  // (staged, then confirmed: the place is still held over the pile)
  const t=fogTable();
  t.slots.get('1:4').classList.add('dragging');
  assert.deepEqual(t.go(g=>{g.discard=t.card('7','S');g.last_move='A used a bonus swap.';}),['discard>1:4 up>down','1:4>discard down>up']);
  // (dropped, with no Confirm: either way round)
  for(const [key,to] of [['1:2','discard:'],['discard:','1:2']]){
    const u=fogTable();
    u.h.run(`board.pendingDrop={key:"${key}",to:"${to}",pose:"dropped"}`);
    const [into,out]=u.go(g=>{g.discard=u.card('7','S');g.last_move='A used a bonus swap.';});
    assert.match(into,/>1:2 up>down$/);assert.match(out,/>discard down>up$/);
  }
});

test('Fog of War: the smoke clears at the reveal, once, and their cards then turn over',()=>{
  const reveal=t=>g=>{g.fog=false;g.phase='over';g.players[1]=['2','4','6','8','10','K'].map(label=>({visible:true,card:t.card(label,'C')}));};
  const t=fogTable();
  const moves=t.go(reveal(t));
  assert.ok(t.hand.classList.contains('fog-lifting'));
  assert.deepEqual(moves,[0,1,2,3,4,5].flatMap(i=>[`flip 1:${i} ${800+i*70}`,`hold 1:${i} 180`]));
  assert.deepEqual(t.timers.map(({ms})=>ms),[800]);
  t.timers[0].fn();
  assert.ok(!t.hand.classList.contains('fog-lifting'));
  // (the same table told again)
  assert.deepEqual(t.go(()=>{}),[]);
  assert.ok(!t.hand.classList.contains('fog-lifting'));assert.equal(t.timers.length,1);
  // (reduced motion: at once)
  const still=fogTable({reduced:true});
  assert.deepEqual(still.go(reveal(still)),[0,1,2,3,4,5].map(i=>`flip 1:${i} ${i*70}`));
  assert.ok(!still.hand.classList.contains('fog-lifting'));assert.equal(still.timers.length,0);
});

test('Fog of War: their score and rules tags stay hidden until the smoke has cleared, with their cards',()=>{
  const reveal=(t,fog=false)=>g=>{g.fog=fog;g.phase='over';g.scores=[9,16];g.effect_totals=[9,16];g.modifier_counts=[0,1];g.effects=[[],['Angel 666: -14']];
    g.players[1]=['2','4','6','8','10','K'].map(label=>({visible:true,card:t.card(label,'C')}));};
  const tags=t=>{t.h.run('renderTags()');return shown(t);};
  const shown=t=>{
    const at=key=>t.tags.querySelector(key), score=at("[data-score-for='opp']"), rules=at("[data-rules-for='opp']");
    return {score:/data-t="\?"/.test(score.firstElementChild.innerHTML)?'?':'told',rules:rules.querySelector('.txt').innerHTML,
      icons:rules.querySelector('.icons').innerHTML!=='',labels:[score,rules].map(tag=>/hidden by the fog/.test(tag.attributes['aria-label']))};
  };
  const fogged={score:'?',rules:'Rules<br>hidden',icons:false,labels:[true,true]};
  const told={score:'told',rules:'1 Rule in<br>play (-14pts)',icons:true,labels:[false,false]};
  const t=fogTable();
  assert.deepEqual(tags(t),fogged);
  t.go(reveal(t));
  assert.deepEqual(tags(t),fogged);
  // (your own are not held)
  assert.match(t.tags.querySelector("[data-score-for='me']").attributes['aria-label'],/^A: 9 points/);
  // the smoke gone, the tags are told by themselves, as the cards turn over
  t.timers[0].fn();
  assert.deepEqual(shown(t),told);
  // (a table left while the smoke cleared is left alone, and another one's tags are never held)
  const left=fogTable();
  tags(left);left.go(reveal(left));tags(left);
  left.h.run('board.el={...testBoard}');
  assert.deepEqual(tags(left),told);
  left.h.run('renderTags=()=>{throw Error("drawn again");}');
  left.timers[0].fn();
  // (reduced motion: at once)
  const still=fogTable({reduced:true});
  tags(still);still.go(reveal(still));
  assert.deepEqual(tags(still),told);
});

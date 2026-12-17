import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

class MockElement {
  constructor() { this.innerHTML=''; this.textContent=''; this.value=''; this.disabled=false; this.dataset={}; this.listeners={}; this.classes=new Set(); this.classList={add:(x)=>this.classes.add(x),remove:(x)=>this.classes.delete(x),toggle:(x)=>this.classes.has(x)?this.classes.delete(x):this.classes.add(x)}; }
  addEventListener(type,fn){(this.listeners[type] ||= []).push(fn);}
  async requestFullscreen(){document.fullscreenElement=this;for(const fn of (get('document').listeners['fullscreenchange']||[]))fn();}
  setAttribute(name,value){this.attributes ||= {};this.attributes[name]=value;}
}
const elements=new Map();
const get=(selector)=>{if(!elements.has(selector))elements.set(selector,new MockElement());return elements.get(selector);};
const document={
  querySelector:get,
  querySelectorAll:()=>[],
  addEventListener:(type,fn)=>(get('document').listeners[type] ||= []).push(fn),
  exitFullscreen:async()=>{document.fullscreenElement=null;for(const fn of (get('document').listeners['fullscreenchange']||[]))fn();},
  createElement:()=>new MockElement(),
  body:{append(){},classes:new Set(),classList:{add(x){document.body.classes.add(x)},remove(x){document.body.classes.delete(x)},toggle(x,on){if(on)document.body.classes.add(x);else document.body.classes.delete(x);}}}
};
const storage=new Map();
const localStorage={getItem:(key)=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:(key)=>storage.delete(key)};
const context={document,localStorage,console,Math,Date,Intl,JSON,Number,String,Array,Object,Set,Map,Promise,URLSearchParams,location:{search:'',protocol:'file:'},
  setTimeout:(fn)=>{context.pendingTimers.push(fn);return context.pendingTimers.length;},clearTimeout(){},confirm:()=>true,navigator:{clipboard:{writeText:async()=>{}}},
  pendingTimers:[],
};
vm.runInNewContext(fs.readFileSync(new URL('./standalone-check.js',import.meta.url),'utf8'),context,{filename:'ChessForge.js'});
assert.match(get('#view-root').innerHTML,/Think one move/,'dashboard renders');
function clickView(name){const target={closest(sel){if(sel==='[data-board]')return null;if(sel==='[data-view]')return{dataset:{view:name}};return null;}};get('#view-root').listeners.click[0]({target});}
for(const name of ['play','puzzles','practice','learn','openings','analysis','progress','account','coach','settings','online','home']){
  clickView(name);
  assert.ok(get('#view-root').innerHTML.length>100,`${name} page rendered`);
}
clickView('account');
await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
assert.match(get('#view-root').innerHTML,/Create account/,'account page exposes sign-up');
assert.match(get('#view-root').innerHTML,/Sign in/,'account page exposes sign-in');
const signupTab={closest(sel){if(sel==='[data-action]')return{dataset:{action:'account-mode-signup'}};return null;}};
get('#view-root').listeners.click[0]({target:signupTab});
assert.match(get('#view-root').innerHTML,/Check availability/,'account page exposes username availability checking');
assert.match(get('#view-root').innerHTML,/Confirm password/,'account creation confirms the password');
const recoverTab={closest(sel){if(sel==='[data-action]')return{dataset:{action:'account-mode-recover'}};return null;}};
get('#view-root').listeners.click[0]({target:recoverTab});
assert.match(get('#view-root').innerHTML,/Recovery code/,'account page exposes password recovery');
clickView('account');
// Sign-up/sign-in are public; account deletion is shown only after authentication.
const source = fs.readFileSync(new URL('./app.js',import.meta.url),'utf8');
assert.match(source,/account-mode-delete/,'account profile includes self-service deletion');
assert.match(source,/account-delete-password/,'account deletion requires password confirmation');
assert.match(source,/e\.target\.id==='account-delete-password'.*accountDelete\(\)/,'account deletion can be confirmed from the keyboard');
assert.match(source,/\/privacy\.html/,'account profile links to the privacy notice');

clickView('home');
assert.match(get('#view-root').innerHTML,/TODAY'S CHALLENGE/,'dashboard presents a daily challenge');
assert.match(get('#view-root').innerHTML,/Try today’s puzzle|Review today’s puzzle/,'daily challenge has a clear action');
clickAction('start-daily-puzzle');
assert.match(get('#view-root').innerHTML,/DAILY CHALLENGE/,'daily challenge opens a puzzle marked as daily');
// Play e4, allow the bot to reply, then undo the pair.
clickView('play');
function clickBoard(board,square){const target={closest(sel){if(sel==='[data-board]')return{dataset:{board,sq:square}};return null;}};get('#view-root').listeners.click[0]({target});}
clickBoard('play','e2');clickBoard('play','e4');
assert.match(get('#view-root').innerHTML,/THINKING|Opponent is thinking/,'bot responds after the human move');
const botTimer=context.pendingTimers.pop();assert.equal(typeof botTimer,'function');botTimer();
assert.match(get('#view-root').innerHTML,/2 HALF-MOVES/,'bot completes a reply');
function clickAction(action){const target={closest(sel){if(sel==='[data-board]'||sel==='[data-view]'||sel==='[data-lesson]'||sel==='[data-opening]'||sel==='[data-mode]'||sel==='[data-quiz-option]'||sel==='[data-promotion]')return null;if(sel==='[data-action]')return{dataset:{action}};return null;}};get('#view-root').listeners.click[0]({target});}
clickAction('undo');assert.match(get('#view-root').innerHTML,/0 MOVES/,'undo restores the previous position');
clickAction('fullscreen');await Promise.resolve();
assert.equal(document.fullscreenElement,get('#play-board-focus'),'regular Play fullscreen targets only the board');
assert.match(get('#view-root').innerHTML,/id="play-board-focus"/,'Play page wraps its board in a stable fullscreen target');
assert.match(get('#view-root').innerHTML,/data-board="play"/,'board-only Play fullscreen renders the complete chessboard');
clickAction('exit-board-fullscreen');await Promise.resolve();
assert.equal(document.fullscreenElement,null,'regular Play exits board-only fullscreen cleanly');
// Solve the mate-in-one puzzle through the same delegated board controls.
clickAction('start-puzzles');clickBoard('puzzle','g6');clickBoard('puzzle','g7');
assert.match(get('#view-root').innerHTML,/Puzzle solved/,'puzzle solution is accepted');
clickAction('puzzle-next');clickAction('puzzle-next');clickAction('puzzle-next');
assert.match(get('#view-root').innerHTML,/Queen mate on the edge/,'additional mate puzzle is available');
clickAction('puzzle-next');
assert.match(get('#view-root').innerHTML,/Take the rook with check/,'material-win puzzle is available');
// Check the expanded course and provider settings surfaces.
clickView('learn');
assert.match(get('#view-root').innerHTML,/Make safe moves/,'expanded beginner lessons render');
assert.match(get('#view-root').innerHTML,/Rook endgame basics/,'advanced lessons render');
assert.equal((get('#view-root').innerHTML.match(/lesson-card-new/g)||[]).length,16,'all sixteen learning lessons are available');
clickView('openings');
assert.match(get('#view-root').innerHTML,/Ruy López/,'expanded opening library renders');
clickView('settings');
assert.match(get('#view-root').innerHTML,/Auto-detect provider/,'AI provider auto-detect option renders');
assert.match(get('#view-root').innerHTML,/pref-move-animation/,'piece animation speed can be customized in settings');
assert.match(get('#view-root').innerHTML,/Normal · 0.26 seconds \(default\)/,'quick normal-speed move travel is the default animation option');
assert.match(source,/normal: 260/,'default chess piece animation lasts about a quarter second');
assert.match(get('#view-root').innerHTML,/Very slow · 0.7 seconds/,'the slowest move option is capped below one second');
assert.match(get('#view-root').innerHTML,/Remember this API key on this device/,'explicit key persistence setting renders');
assert.match(get('#view-root').innerHTML,/sent to the ChessForge server over HTTPS/,'AI key disclosure accurately describes the hosted proxy path');
clickView('online');
assert.match(get('#view-root').innerHTML,/Find a board/,'online multiplayer hub renders without a configured server');
assert.match(get('#view-root').innerHTML,/data-online-tab="create"/,'online hub has a distinct Create Room tab');
assert.match(get('#view-root').innerHTML,/data-online-tab="join"/,'online hub has a distinct Join Room tab');
assert.match(get('#view-root').innerHTML,/data-online-tab="public"/,'online hub has a Public Rooms tab');
assert.match(get('#view-root').innerHTML,/data-online-tab="live"/,'online hub has a Live Games tab');
assert.match(get('#view-root').innerHTML,/QUICK MATCH/,'online hub exposes quick matchmaking');
assert.match(get('#view-root').innerHTML,/widen their search as you wait/,'online matchmaking explains its rating-range behavior');
assert.match(get('#view-root').innerHTML,/Export profile/,'online profile can be transferred between devices');
assert.match(get('#view-root').innerHTML,/Swiss tournaments/,'online hub includes tournament hosting and registration');
const onlineTabTarget=name=>({closest(sel){if(sel==='[data-board]'||sel==='[data-view]')return null;if(sel==='[data-online-tab]')return{dataset:{onlineTab:name}};return null;}});
get('#view-root').listeners.click[0]({target:onlineTabTarget('create')});
assert.match(get('#view-root').innerHTML,/Room visibility/,'Create Room tab allows private or public visibility');
assert.match(get('#view-root').innerHTML,/Allow spectators to watch once the game starts/,'room creator can enable spectators');
get('#view-root').listeners.click[0]({target:onlineTabTarget('join')});
assert.match(get('#view-root').innerHTML,/Enter a room code/,'Join Room tab has a dedicated room-code form');
get('#view-root').listeners.click[0]({target:onlineTabTarget('public')});
assert.match(get('#view-root').innerHTML,/OPEN WAITING ROOMS/,'Public Rooms tab lists discoverable waiting rooms');
get('#view-root').listeners.click[0]({target:onlineTabTarget('live')});
assert.match(get('#view-root').innerHTML,/SPECTATOR GALLERY/,'Live Games tab is separate from open public rooms');
get('#view-root').listeners.click[0]({target:onlineTabTarget('quick')});
assert.match(get('#view-root').innerHTML,/QUICK MATCH/,'Quick Play tab remains available after switching lobby tabs');
const onlineSource=fs.readFileSync(new URL('./online-client.js',import.meta.url),'utf8');
const onlineServerSource=fs.readFileSync(new URL('./online-realtime.mjs',import.meta.url),'utf8');
assert.match(onlineServerSource,/Spectators cannot move pieces/,'online server rejects moves from read-only spectators');
assert.match(onlineSource,/viewerRole === 'spectator'/,'online client renders spectators in read-only mode');
assert.match(onlineSource,/Quick reactions/,'online game view includes moderated quick-reaction chat');
assert.match(onlineSource,/online-tournament-pairings/,'tournament round pairings and watch links render in event cards');
clickView('coach');
assert.match(get('#view-root').innerHTML,/Ask the chess tutor/,'AI tutor page renders');
assert.match(get('#view-root').innerHTML,/coach-profile-summary/,'AI tutor shows the player-specific game profile');
assert.match(get('#view-root').innerHTML,/coach-compose-hint/,'AI tutor explains Enter and Shift+Enter controls');
assert.match(get('#view-root').innerHTML,/Ask about a move, your games/,'AI tutor composer invites game-history questions');
const tutorSource=fs.readFileSync(new URL('./app.js',import.meta.url),'utf8');
assert.ok(tutorSource.includes("if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.target.matches('#coach-input'))"),'plain Enter sends a tutor message');
assert.match(tutorSource,/buildTutorPlayerContext/,'tutor prompt includes the player\'s saved game context');
assert.ok(tutorSource.includes('Recent practice-rating trail'),'tutor receives the practice-rating timeline');
assert.ok(tutorSource.includes('Older saved friend-battle results'),'tutor can use legacy friend-match summaries without inventing move lists');
assert.match(tutorSource,/personalizeTutor/,'game-history sharing can be disabled in settings');
// Enter a lesson through the delegated click handler.
const lessonTarget={closest(sel){if(sel==='[data-board]'||sel==='[data-view]')return null;if(sel==='[data-lesson]')return{dataset:{lesson:'pieces'}};return null;}};
get('#view-root').listeners.click[0]({target:lessonTarget});
assert.match(get('#modal-layer').innerHTML,/Meet the pieces/,'lesson modal renders');
assert.match(get('#modal-layer').innerHTML,/Ask about this lesson/,'lesson-specific AI tutor renders');
// Casual pass-and-play retains its optional rotating-board behavior.
clickView('play');
const localModeTarget={closest(sel){if(sel==='[data-board]'||sel==='[data-view]'||sel==='[data-lesson]'||sel==='[data-opening]')return null;if(sel==='[data-mode]')return{dataset:{mode:'local'}};return null;}};
get('#view-root').listeners.click[0]({target:localModeTarget});
assert.match(get('#view-root').innerHTML,/white-player-name/,'friend mode exposes a White player name');
assert.match(get('#view-root').innerHTML,/black-player-name/,'friend mode exposes a Black player name');
assert.match(get('#view-root').innerHTML,/auto-flip/,'friend mode exposes the automatic board flip setting');
clickAction('start-configured');
clickBoard('play','e2');clickBoard('play','e4');
assert.match(get('#view-root').innerHTML,/Player 2 to move/,'friend mode hands the turn to Player 2');
assert.match(get('#view-root').innerHTML,/data-bottom-color="black"/,'the board faces Black after White moves');
assert.match(get('#view-root').innerHTML,/Board facing Player 2\. Pass the laptop or tablet to them\./,'pass-and-play explains the device handoff');
assert.match(get('#view-root').innerHTML,/data-sq="h1"/,'the full board still renders all 64 squares');
assert.match(get('#view-root').innerHTML,/Board only/,'play screen offers board-only fullscreen');
assert.match(source,/id=\"play-board-focus\"/,'Play board has a stable fullscreen target');
assert.match(source,/settleMoveAnimationOnViewportChange/,'rotating or resizing a device safely completes an in-flight move');
assert.match(source,/syncHotSeatBoardOrientation/,'hot-seat board direction is synchronized to the active color');
console.log('App smoke tests passed: all pages, lessons, AI tutor, local play, battle and fullscreen, plus live spectator gallery, private room visibility control, tournament cards, pairings, and quick-reaction chat.');

// Friend battles are a separate, rated, no-hints mode with real Elo updates.
clickView('battles');
assert.match(get('#view-root').innerHTML,/Same board\. No shortcuts/,'dedicated battle lobby renders');
assert.match(get('#view-root').innerHTML,/Rotate the board for each player/,'battle lobby explains optional opposite-side board rotation');
assert.equal(get('#view-root').innerHTML.includes('id="battle-rotate" type="checkbox" checked'),true,'opposite-side rotation is enabled by default for hot-seat play');
assert.match(get('#view-root').innerHTML,/LOCAL LEADERBOARD/,'battle lobby includes a separate player leaderboard');
get('#battle-white-name').value='Alex';
get('#battle-black-name').value='Jordan';
get('#battle-rated').checked=true;
clickAction('start-battle');
assert.match(get('#view-root').innerHTML,/Alex/,'battle shows White player');
assert.match(get('#view-root').innerHTML,/Jordan/,'battle shows Black player');
assert.match(get('#view-root').innerHTML,/NO HINTS/,'battle is explicitly no-hints');
assert.match(get('#view-root').innerHTML,/NOW MOVING/,'battle prominently labels the active turn');
assert.match(get('#view-root').innerHTML,/data-bottom-color="white"/,'White starts with White at the bottom');
assert.match(get('#view-root').innerHTML,/Alex to move/,'White is clearly identified as the first player');
assert.match(get('#view-root').innerHTML,/Opening move · White moves first/,'battle explains who opens the game');
assert.match(get('#view-root').innerHTML,/data-board="battle"/,'battle has its own board interaction surface');
assert.doesNotMatch(get('#view-root').innerHTML,/data-action="hint"|data-action="undo"/,'battle does not expose hints or takebacks');
assert.match(get('#view-root').innerHTML,/data-action="battle-exit-fullscreen"/,'battle includes a visible dedicated fullscreen exit control');
assert.doesNotMatch(get('#view-root').innerHTML,/move-dot|capture-ring|hint-to|hint-from/,'rated battle hides move suggestion markers');
clickAction('battle-fullscreen');
await Promise.resolve();
const retainedFullscreenStage=document.fullscreenElement;
assert.equal(retainedFullscreenStage,get('#battle-board-focus'),'friend battle fullscreen targets the board itself');
assert.ok(document.body.classes.has('chess-battle-board-fullscreen'),'board-only fullscreen applies its responsive board class');
// A legal move re-renders the board. The Fullscreen element itself must stay mounted.
clickBoard('battle','e2');clickBoard('battle','e4');
assert.equal(document.fullscreenElement,retainedFullscreenStage,'playing a move does not eject the match from fullscreen');
assert.match(retainedFullscreenStage.innerHTML,/data-bottom-color="black"/,'fullscreen rotates the board toward Black after White moves');
assert.match(retainedFullscreenStage.innerHTML,/data-sq="h1"/,'fullscreen board re-renders the rotated square layout in place after a move');
assert.ok(retainedFullscreenStage.innerHTML.indexOf('data-sq="h1"') < retainedFullscreenStage.innerHTML.indexOf('data-sq="a8"'),'Black-bottom fullscreen orders the squares from Black’s side');
assert.match(retainedFullscreenStage.innerHTML,/board-focus-exit/,'fullscreen board retains its exit control after a move');
clickAction('exit-board-fullscreen');
await Promise.resolve();
assert.equal(document.fullscreenElement,null,'dedicated exit control leaves fullscreen');
assert.ok(!document.body.classes.has('chess-battle-board-fullscreen'),'leaving board fullscreen clears its responsive board class');
// Synchronize the mock DOM after exiting; in a browser the retained node remains in the view root.
clickAction('battle-toggle-rotation');clickAction('battle-toggle-rotation');
const boardFirstSquare=()=>get('#view-root').innerHTML.match(/data-board="battle" data-sq="([a-h][1-8])"/)?.[1];
assert.match(get('#view-root').innerHTML,/Pass to Jordan/,'battle hands the device and turn to Black');
assert.match(get('#view-root').innerHTML,/data-bottom-color="black"/,'Black is explicitly at the bottom after White moves');
assert.match(get('#view-root').innerHTML,/PASS DEVICE/,'battle shows a dedicated device handoff prompt');
assert.match(get('#view-root').innerHTML,/Pass to Jordan/,'battle identifies the next player by name');
assert.match(get('#view-root').innerHTML,/Hand over the laptop or tablet/,'battle explains what to do after the board rotates');
assert.match(get('#view-root').innerHTML,/Alex played e4/,'battle identifies who made the previous move');
assert.match(get('#view-root').innerHTML,/white-san[^>]*><small>W<\/small>e4/,'battle move history identifies White moves separately');
assert.equal(boardFirstSquare(),'h1','battle board rotates 180 degrees after White moves so Black sees their pieces at the bottom');
assert.ok(get('#view-root').innerHTML.indexOf('battle-player-white')<get('#view-root').innerHTML.indexOf('battle-player-black'),'player strips follow the rotated board so the active player is at the bottom');
assert.ok(get('#view-root').innerHTML.includes('Jordan</strong><small>BLACK'),'Black player is shown on the bottom side after White moves');
clickBoard('battle','e7');clickBoard('battle','e5');
assert.match(get('#view-root').innerHTML,/data-bottom-color="white"/,'the board faces White again after Black moves');
assert.match(get('#view-root').innerHTML,/Pass to Alex/,'the device handoff returns to White');
assert.equal(boardFirstSquare(),'a8','board rotates back after Black moves so White is at the bottom');
assert.ok(get('#view-root').innerHTML.indexOf('battle-player-black')<get('#view-root').innerHTML.indexOf('battle-player-white'),'player strips return to the White-bottom layout for White’s turn');
clickBoard('battle','g1');clickBoard('battle','f3');
assert.equal(boardFirstSquare(),'h1','board turns toward Black again after White’s next move');
clickAction('battle-resign');
assert.match(get('#view-root').innerHTML,/Alex wins/,'resignation ends the match with correct winner');
const savedBattleData=JSON.parse(storage.get('chessforge.friend-ratings.v1'));
const savedDailyActivity=JSON.parse(storage.get('chessforge.local.v1'));
assert.ok(Object.values(savedDailyActivity.dayCounts).some(count=>count>0),'finishing a local friend battle counts toward the daily activity streak');
assert.equal(savedDailyActivity.streak,1,'the first completed daily activity starts a one-day streak');
assert.equal(savedBattleData.players.alex.rating,1216,'White gets the standard K=32 Elo gain from an equal-rated win');
assert.equal(savedBattleData.players.jordan.rating,1184,'Black gets the equal and opposite Elo loss');
assert.equal(savedBattleData.players.alex.games,1,'rated result increments the player game count');
assert.equal(savedBattleData.matches[0].result,'1-0','rated battle result is stored in the match log');
clickAction('battle-back');
assert.match(get('#view-root').innerHTML,/LOCAL LEADERBOARD/,'finished battle returns to the dedicated lobby');
assert.match(get('#view-root').innerHTML,/Alex/,'leaderboard includes the player profile');
// A draw between unequal ratings moves both ratings toward each other.
get('#battle-white-name').value='Alex';get('#battle-black-name').value='Jordan';get('#battle-rated').checked=true;
clickAction('start-battle');clickAction('battle-agree-draw');
const afterDraw=JSON.parse(storage.get('chessforge.friend-ratings.v1'));
assert.equal(afterDraw.players.alex.rating,1215,'draw slightly lowers the higher-rated player');
assert.equal(afterDraw.players.jordan.rating,1185,'draw slightly raises the lower-rated player');
assert.equal(afterDraw.matches[0].result,'1/2-1/2','draw is recorded in the match history');
clickAction('battle-back');
// Casual friend games can use a fixed board; neither player's Elo is changed.
get('#battle-white-name').value='Alex';get('#battle-black-name').value='Jordan';get('#battle-rated').checked=false;get('#battle-rotate').checked=false;
clickAction('start-battle');
clickBoard('battle','e2');clickBoard('battle','e4');
assert.equal(get('#view-root').innerHTML.match(/data-board="battle" data-sq="([a-h][1-8])"/)?.[1],'a8','fixed-board battle keeps the same orientation after a move');
assert.ok(get('#view-root').innerHTML.indexOf('battle-player-black')<get('#view-root').innerHTML.indexOf('battle-player-white'),'fixed-board mode keeps Black at the top and White at the bottom');
clickAction('battle-resign');
const afterCasual=JSON.parse(storage.get('chessforge.friend-ratings.v1'));
assert.equal(afterCasual.players.alex.rating,1215,'casual match leaves White Elo unchanged');
assert.equal(afterCasual.players.jordan.rating,1185,'casual match leaves Black Elo unchanged');
assert.equal(afterCasual.matches[0].rated,false,'casual match is clearly tagged as unrated');
clickAction('battle-back');
get('#battle-white-name').value='Alex';get('#battle-black-name').value='Alex';
clickAction('start-battle');
assert.match(get('#view-root').innerHTML,/LOCAL LEADERBOARD/,'duplicate names cannot start a battle');
assert.match(get('#toast').textContent,/different player names/,'duplicate-name validation gives a useful message');
clickView('play');
assert.match(get('#view-root').innerHTML,/Play a bot/,'leaving the battle area resets the game mode instead of leaking battle mode into casual play');
assert.doesNotMatch(get('#view-root').innerHTML,/data-board="battle"/,'battle board is not shown in casual play');
console.log('Battle tests passed: separate lobby, no hints/undo, true match-element fullscreen and exit, optional two-sided rotation with correctly aligned player strips, turn handoff, resignation result, persistent player profiles, standard Elo K=32 updates, casual unrated games, duplicate-name validation, leaderboard and match history.');
const battleCss=fs.readFileSync(new URL('./styles.css',import.meta.url),'utf8');
assert.ok(battleCss.includes('#battle-stage:fullscreen,'),'fullscreen styles target the actual fullscreen battle stage');
assert.ok(battleCss.includes('.move-flight-piece'),'piece travel animation styles are present');
assert.ok(battleCss.includes('.game-turn-banner'),'standard games show an explicit current-turn banner');
assert.ok(battleCss.includes('.battle-move-pair'),'friend battles show White and Black moves as paired turns');
assert.match(battleCss,/grid-template-rows:minmax\(42px,auto\) minmax\(0,1fr\) minmax\(42px,auto\)/,'fullscreen layout allocates the center row to the entire chessboard');
assert.match(battleCss,/battle-controls,\s*body\.chess-battle-fullscreen #battle-stage \.battle-controls \{\s*display:flex !important/,'fullscreen retains visible match controls');
console.log('Fullscreen layout regression tests passed: full-viewport stage, large central board, both player panels, match controls and exit button.');

import assert from 'node:assert/strict';
import { initialState, generateLegalMoves, findLegalMove, applyMove, toFen, parseFen, getGameStatus, moveSan, chooseBotMove, inCheck } from './engine.js';
let s=initialState();
assert.equal(generateLegalMoves(s).length,20,'initial position has 20 legal moves');
for (const uci of ['e2e4','e7e5','g1f3','b8c6','f1c4','g8f6','e1g1']) {
  const m=findLegalMove(s,uci); assert.ok(m,`expected legal move ${uci}`); s=applyMove(s,m);
}
assert.equal(s.board[118],'K','white king castled to g1');
assert.equal(s.board[117],'R','white rook moved to f1');
assert.equal(toFen(parseFen(toFen(s))),toFen(s),'FEN round-trip');
let ep=parseFen('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
assert.ok(findLegalMove(ep,'e5d6'),'en passant is legal');
ep=applyMove(ep,findLegalMove(ep,'e5d6')); assert.equal(ep.board[51],'.','en passant removes captured pawn');
let promo=parseFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
assert.ok(findLegalMove(promo,'a7a8q'),'promotion generated');
const puzzle=parseFen('7k/8/5KQ1/8/8/8/8/8 w - - 0 1');
const mate=findLegalMove(puzzle,'g6g7'); assert.ok(mate,'mate move is legal');
const after=applyMove(puzzle,mate); assert.equal(getGameStatus([puzzle,after]).title,'Checkmate');
const fork=parseFen('3q3k/8/8/4N3/8/8/8/4K3 w - - 0 1');
assert.ok(findLegalMove(fork,'e5f7'),'knight fork move is legal');
const bot=chooseBotMove(initialState(),600); assert.ok(bot && generateLegalMoves(initialState()).some(m=>m.from===bot.from&&m.to===bot.to),'bot returns a legal move');
console.log('ChessForge engine tests passed: opening, castling, FEN, en passant, promotion, checkmate, fork, bot legality.');

// Fool's Mate validates alternating turns, SAN checkmate notation, and terminal state.
s=initialState();
for (const uci of ['f2f3','e7e5','g2g4','d8h4']) {
  const m=findLegalMove(s,uci); assert.ok(m,`Fool's Mate move ${uci} is legal`);
  const san=moveSan(s,m); s=applyMove(s,m);
  if(uci==='d8h4') assert.equal(san,'Qh4#');
}
assert.equal(getGameStatus([s]).title,'Checkmate');

// Stalemate is not checkmate.
const stale=parseFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');
assert.equal(getGameStatus([stale]).title,'Stalemate');

// A pinned rook may not move off the file and expose its king.
const pinned=parseFen('4r1k1/8/8/8/8/8/4R3/4K3 w - - 0 1');
assert.equal(findLegalMove(pinned,'e2d2'),null,'pinned rook cannot expose the king');
assert.ok(findLegalMove(pinned,'e2e3'),'pinned rook may stay on the pin line');

// Repeated random legal play should never remove either king or produce an illegal position.
for(let gameNo=0;gameNo<8;gameNo++){
  let p=initialState();
  for(let ply=0;ply<100;ply++){
    const choices=generateLegalMoves(p); if(!choices.length)break;
    const m=choices[Math.floor(Math.random()*choices.length)]; p=applyMove(p,m);
    assert.equal(p.board.filter(x=>x==='K').length,1);
    assert.equal(p.board.filter(x=>x==='k').length,1);
    assert.equal(inCheck(p,-p.turn),false,'the side that just moved cannot leave its king in check');
  }
}
console.log('Additional tests passed: Fool’s Mate, stalemate, pinned-piece legality, random legal playouts.');

const castleThroughCheck=parseFen('4k3/8/b7/8/8/8/8/4K2R w K - 0 1');
assert.equal(findLegalMove(castleThroughCheck,'e1g1'),null,'king may not castle through an attacked square');
console.log('Castling-through-check test passed.');


// Special-move regressions used by the friend-battle move flow.
const blackCastle=parseFen('4k2r/8/8/8/8/8/8/4K3 b k - 0 1');
const blackCastleMove=findLegalMove(blackCastle,'e8g8');
assert.ok(blackCastleMove,'Black kingside castling is legal when the path is clear');
const blackCastled=applyMove(blackCastle,blackCastleMove);
assert.equal(blackCastled.board[6],'k','Black king lands on g8 after castling');
assert.equal(blackCastled.board[5],'r','Black rook moves to f8 after castling');
assert.equal(moveSan(blackCastle,blackCastleMove),'O-O','Black castling notation is correct');

const pinnedEnPassant=parseFen('k7/8/8/K4Ppr/8/8/8/8 w - g6 0 1');
assert.equal(findLegalMove(pinnedEnPassant,'f5g6'),null,'en passant cannot expose the moving side king to a rook');

const underPromotion=parseFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
for (const suffix of ['q','r','b','n']) {
  assert.ok(findLegalMove(underPromotion,`a7a8${suffix}`),`promotion to ${suffix} remains selectable`);
}
const promotedKnight=applyMove(underPromotion,findLegalMove(underPromotion,'a7a8n'));
assert.equal(promotedKnight.board[0],'N','underpromotion replaces the pawn with the selected knight');
console.log('Friend-battle special-move regressions passed: Black castling, pinned en-passant safety, and all four promotions.');

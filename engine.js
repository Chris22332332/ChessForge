const FILES = 'abcdefgh';
const PIECE = { p: 100, n: 320, b: 335, r: 500, q: 900, k: 20000 };
const KNIGHT = [-33, -31, -18, -14, 14, 18, 31, 33];
const BISHOP = [-17, -15, 15, 17];
const ROOK = [-16, -1, 1, 16];
const KING = [-17, -16, -15, -1, 1, 15, 16, 17];
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const isOn = (i) => i >= 0 && i < 128 && !(i & 0x88);
export const colorOf = (p) => !p || p === '.' ? 0 : p === p.toUpperCase() ? 1 : -1;
export const squareToIndex = (sq) => (8 - Number(sq[1])) * 16 + FILES.indexOf(sq[0]);
export const indexToSquare = (i) => FILES[i & 7] + (8 - (i >> 4));
export const moveToUci = (m) => indexToSquare(m.from) + indexToSquare(m.to) + (m.promotion || '');
export const initialState = () => parseFen(START_FEN);

export function parseFen(fen) {
  const fields = String(fen).trim().split(/\s+/);
  if (fields.length < 4) throw new Error('FEN must contain at least four fields.');
  const [placement, turn, rights, ep, half = '0', full = '1'] = fields;
  const ranks = placement.split('/');
  if (ranks.length !== 8 || !/^[wb]$/.test(turn) || !/^(?:-|K?Q?k?q?)$/.test(rights) || !/^(?:-|[a-h][36])$/.test(ep)) throw new Error('Invalid FEN header.');
  const board = Array(128).fill('.');
  ranks.forEach((rank, row) => {
    let file = 0;
    for (const ch of rank) {
      if (/^[1-8]$/.test(ch)) file += Number(ch);
      else {
        if (!/^[prnbqkPRNBQK]$/.test(ch) || file >= 8) throw new Error('Invalid FEN piece placement.');
        board[row * 16 + file++] = ch;
      }
    }
    if (file !== 8) throw new Error('Every FEN rank must contain eight squares.');
  });
  if (board.filter(x => x === 'K').length !== 1 || board.filter(x => x === 'k').length !== 1) throw new Error('The position must contain one king of each color.');
  const castling = (rights.includes('K') ? 1 : 0) | (rights.includes('Q') ? 2 : 0) | (rights.includes('k') ? 4 : 0) | (rights.includes('q') ? 8 : 0);
  const state = { board, turn: turn === 'w' ? 1 : -1, castling, ep: ep === '-' ? -1 : squareToIndex(ep), halfmove: Number(half), fullmove: Number(full), lastMove: null };
  if (!Number.isInteger(state.halfmove) || !Number.isInteger(state.fullmove) || state.halfmove < 0 || state.fullmove < 1) throw new Error('Invalid FEN move counters.');
  return state;
}

export function toFen(s) {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    let row = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = s.board[r * 16 + f];
      if (p === '.') empty++;
      else { if (empty) row += empty; empty = 0; row += p; }
    }
    if (empty) row += empty;
    rows.push(row);
  }
  const rights = (s.castling & 1 ? 'K' : '') + (s.castling & 2 ? 'Q' : '') + (s.castling & 4 ? 'k' : '') + (s.castling & 8 ? 'q' : '');
  return `${rows.join('/')} ${s.turn === 1 ? 'w' : 'b'} ${rights || '-'} ${s.ep < 0 ? '-' : indexToSquare(s.ep)} ${s.halfmove} ${s.fullmove}`;
}

export function isSquareAttacked(s, target, byColor) {
  const b = s.board;
  for (let from = 0; from < 128; from++) {
    if (!isOn(from) || colorOf(b[from]) !== byColor) continue;
    const piece = b[from].toLowerCase();
    if (piece === 'p') {
      if (target === from - 16 * byColor - 1 || target === from - 16 * byColor + 1) return true;
      continue;
    }
    const dirs = piece === 'n' ? KNIGHT : piece === 'b' ? BISHOP : piece === 'r' ? ROOK : piece === 'q' ? KING.slice(0, 0).concat(BISHOP, ROOK) : KING;
    for (const d of dirs) {
      for (let to = from + d; isOn(to); to += d) {
        if (to === target) return true;
        if (b[to] !== '.' || piece === 'n' || piece === 'k') break;
      }
    }
  }
  return false;
}

export function inCheck(s, color = s.turn) {
  const king = s.board.indexOf(color === 1 ? 'K' : 'k');
  return king >= 0 && isSquareAttacked(s, king, -color);
}

function addMove(out, from, to, extra = {}) {
  out.push({ from, to, ...extra });
}

export function generatePseudoMoves(s) {
  const out = [], b = s.board, side = s.turn;
  for (let from = 0; from < 128; from++) {
    if (!isOn(from) || colorOf(b[from]) !== side) continue;
    const p = b[from].toLowerCase();
    if (p === 'p') {
      const to = from - 16 * side;
      if (isOn(to) && b[to] === '.') {
        if ((to >> 4) === 0 || (to >> 4) === 7) for (const promotion of ['q', 'r', 'b', 'n']) addMove(out, from, to, { promotion });
        else addMove(out, from, to);
        const two = to - 16 * side;
        if ((from >> 4) === (side === 1 ? 6 : 1) && b[two] === '.') addMove(out, from, two);
      }
      for (const d of [-1, 1]) {
        const target = to + d;
        if (!isOn(target)) continue;
        if (colorOf(b[target]) === -side) {
          if ((target >> 4) === 0 || (target >> 4) === 7) for (const promotion of ['q', 'r', 'b', 'n']) addMove(out, from, target, { promotion });
          else addMove(out, from, target);
        } else if (target === s.ep && b[target] === '.') addMove(out, from, target, { flag: 'ep' });
      }
      continue;
    }
    const dirs = p === 'n' ? KNIGHT : p === 'b' ? BISHOP : p === 'r' ? ROOK : p === 'q' ? [...BISHOP, ...ROOK] : KING;
    for (const d of dirs) {
      for (let to = from + d; isOn(to); to += d) {
        if (colorOf(b[to]) === side) break;
        if (b[to].toLowerCase() !== 'k') addMove(out, from, to);
        if (b[to] !== '.' || p === 'n' || p === 'k') break;
      }
    }
    if (p === 'k') {
      const home = side === 1 ? 116 : 4;
      const rook = side === 1 ? 'R' : 'r';
      const kingside = side === 1 ? 1 : 4;
      const queenside = side === 1 ? 2 : 8;
      if (from === home && !inCheck(s, side)) {
        if ((s.castling & kingside) && b[home + 3] === rook && b[home + 1] === '.' && b[home + 2] === '.' && !isSquareAttacked(s, home + 1, -side) && !isSquareAttacked(s, home + 2, -side)) addMove(out, from, home + 2, { flag: 'castle' });
        if ((s.castling & queenside) && b[home - 4] === rook && b[home - 1] === '.' && b[home - 2] === '.' && b[home - 3] === '.' && !isSquareAttacked(s, home - 1, -side) && !isSquareAttacked(s, home - 2, -side)) addMove(out, from, home - 2, { flag: 'castle' });
      }
    }
  }
  return out;
}

export function applyMove(s, move) {
  const b = s.board.slice(), piece = b[move.from], captured = b[move.to];
  let castling = s.castling;
  b[move.from] = '.';
  b[move.to] = move.promotion ? (s.turn === 1 ? move.promotion.toUpperCase() : move.promotion) : piece;
  if (move.flag === 'ep') b[move.to + 16 * s.turn] = '.';
  if (move.flag === 'castle') {
    const rookFrom = move.to > move.from ? move.from + 3 : move.from - 4;
    const rookTo = move.to > move.from ? move.from + 1 : move.from - 1;
    b[rookTo] = b[rookFrom]; b[rookFrom] = '.';
  }
  if (piece === 'K') castling &= ~3;
  if (piece === 'k') castling &= ~12;
  const rookRights = { 119: 1, 112: 2, 7: 4, 0: 8 };
  if (piece.toLowerCase() === 'r') castling &= ~(rookRights[move.from] || 0);
  if (captured.toLowerCase() === 'r') castling &= ~(rookRights[move.to] || 0);
  return {
    board: b, turn: -s.turn, castling,
    ep: piece.toLowerCase() === 'p' && Math.abs(move.to - move.from) === 32 ? (move.to + move.from) / 2 : -1,
    halfmove: piece.toLowerCase() === 'p' || captured !== '.' || move.flag === 'ep' ? 0 : s.halfmove + 1,
    fullmove: s.fullmove + (s.turn === -1 ? 1 : 0),
    lastMove: { from: move.from, to: move.to }
  };
}

export function generateLegalMoves(s) {
  const side = s.turn;
  return generatePseudoMoves(s).filter(move => !inCheck(applyMove(s, move), side));
}

export function findLegalMove(s, uci) {
  return generateLegalMoves(s).find(m => moveToUci(m) === uci) || null;
}

export function positionKey(s) {
  const hasEp = s.ep >= 0 && generateLegalMoves(s).some(m => m.flag === 'ep');
  return s.board.join('') + ':' + s.turn + ':' + s.castling + ':' + (hasEp ? s.ep : -1);
}

export function isInsufficientMaterial(s) {
  const minors = [];
  for (let i = 0; i < 128; i++) {
    if (!isOn(i) || s.board[i] === '.' || s.board[i].toLowerCase() === 'k') continue;
    const p = s.board[i].toLowerCase();
    if (p === 'p' || p === 'r' || p === 'q') return false;
    minors.push({ p, color: ((i >> 4) + (i & 7)) % 2 });
  }
  if (minors.length <= 1) return true;
  return minors.every(x => x.p === 'b') && new Set(minors.map(x => x.color)).size === 1;
}

export function getGameStatus(history) {
  const s = history[history.length - 1], legal = generateLegalMoves(s), check = inCheck(s);
  const key = positionKey(s), repetitions = history.filter(p => positionKey(p) === key).length;
  if (!legal.length) return { done: true, result: check ? (s.turn === 1 ? '0-1' : '1-0') : '1/2-1/2', title: check ? 'Checkmate' : 'Stalemate', detail: check ? `${s.turn === 1 ? 'Black' : 'White'} wins by checkmate.` : 'No legal moves, but the king is not in check.' };
  if (isInsufficientMaterial(s)) return { done: true, result: '1/2-1/2', title: 'Draw', detail: 'Insufficient material to force checkmate.' };
  if (s.halfmove >= 150) return { done: true, result: '1/2-1/2', title: 'Draw', detail: 'The 75-move rule.' };
  if (repetitions >= 5) return { done: true, result: '1/2-1/2', title: 'Draw', detail: 'Fivefold repetition.' };
  return { done: false, check, repetitions, canClaimThreefold: repetitions >= 3, canClaimFifty: s.halfmove >= 100, title: check ? 'Check' : (s.turn === 1 ? 'White to move' : 'Black to move'), detail: check ? 'The king is under attack.' : 'Game in progress.' };
}

export function moveSan(s, move) {
  const piece = s.board[move.from].toUpperCase();
  const capture = s.board[move.to] !== '.' || move.flag === 'ep';
  let san = '';
  if (move.flag === 'castle') san = move.to > move.from ? 'O-O' : 'O-O-O';
  else {
    if (piece !== 'P') {
      san = piece;
      const alternatives = generateLegalMoves(s).filter(m => m.from !== move.from && m.to === move.to && s.board[m.from] === s.board[move.from]);
      if (alternatives.length) {
        const sameFile = alternatives.some(m => (m.from & 7) === (move.from & 7));
        const sameRank = alternatives.some(m => (m.from >> 4) === (move.from >> 4));
        san += !sameFile ? FILES[move.from & 7] : !sameRank ? String(8 - (move.from >> 4)) : indexToSquare(move.from);
      }
    } else if (capture) san = FILES[move.from & 7];
    san += (capture ? 'x' : '') + indexToSquare(move.to) + (move.promotion ? '=' + move.promotion.toUpperCase() : '');
  }
  const next = applyMove(s, move);
  if (inCheck(next)) san += generateLegalMoves(next).length ? '+' : '#';
  return san;
}

export function algebraicLabel(s, move) {
  return `${s.fullmove}${s.turn === 1 ? '. ' : '... '}${moveSan(s, move)}`;
}

function centerBonus(i) {
  const f = i & 7, r = i >> 4;
  return (3.5 - Math.abs(3.5 - f)) + (3.5 - Math.abs(3.5 - r));
}

export function evaluateWhite(s) {
  let score = 0;
  const pawns = { 1: Array(8).fill(0), '-1': Array(8).fill(0) };
  for (let i = 0; i < 128; i++) {
    if (!isOn(i)) continue;
    const p = s.board[i]; if (p === '.') continue;
    const side = colorOf(p), type = p.toLowerCase(), f = i & 7, rank = 8 - (i >> 4);
    let bonus = 0;
    const center = centerBonus(i);
    if (type === 'p') { bonus += side === 1 ? (rank - 2) * 7 : (7 - rank) * 7; bonus += center * 2; pawns[side][f]++; }
    if (type === 'n') bonus += center * 9;
    if (type === 'b') bonus += center * 5;
    if (type === 'r') bonus += (rank === 7 && side === 1 || rank === 2 && side === -1) ? 18 : 0;
    if (type === 'q') bonus += center * 2;
    if (type === 'k' && s.fullmove < 15) bonus -= center * 5;
    score += side * (PIECE[type] + bonus);
  }
  for (const side of [1, -1]) for (let f = 0; f < 8; f++) if (pawns[side][f] > 1) score -= side * 12 * (pawns[side][f] - 1);
  return score;
}

const INF = 1000000, MATE = 90000;
function moveOrderScore(s, m) {
  const victim = m.flag === 'ep' ? 100 : (s.board[m.to] === '.' ? 0 : PIECE[s.board[m.to].toLowerCase()]);
  const attacker = PIECE[s.board[m.from].toLowerCase()] || 0;
  return victim * 10 - attacker + (m.promotion ? PIECE[m.promotion] : 0);
}
function orderedMoves(s, moves) { return moves.sort((a, b) => moveOrderScore(s, b) - moveOrderScore(s, a)); }
function quiescence(s, alpha, beta, ply, left = 5) {
  const check = inCheck(s);
  const legal = generateLegalMoves(s);
  if (!legal.length) return check ? -MATE + ply : 0;
  if (s.halfmove >= 100 || isInsufficientMaterial(s)) return 0;
  if (!check) {
    const stand = evaluateWhite(s) * s.turn;
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    if (left <= 0) return alpha;
  }
  const tactical = check ? legal : legal.filter(m => s.board[m.to] !== '.' || m.flag === 'ep' || m.promotion);
  for (const m of orderedMoves(s, tactical)) {
    const score = -quiescence(applyMove(s, m), -beta, -alpha, ply + 1, left - 1);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}
function negamax(s, depth, alpha, beta, ply) {
  const moves = generateLegalMoves(s);
  if (!moves.length) return inCheck(s) ? -MATE + ply : 0;
  if (s.halfmove >= 100 || isInsufficientMaterial(s)) return 0;
  if (depth <= 0) return quiescence(s, alpha, beta, ply);
  let best = -INF;
  for (const m of orderedMoves(s, moves)) {
    const score = -negamax(applyMove(s, m), depth - 1, -beta, -alpha, ply + 1);
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }
  return best;
}

export function getBestMoves(s, depth = 2, limit = 5) {
  const legal = orderedMoves(s, generateLegalMoves(s));
  let alpha = -INF;
  const scored = [];
  for (const move of legal) {
    const child = applyMove(s, move);
    const score = -negamax(child, Math.max(0, depth - 1), -INF, -alpha, 1);
    scored.push({ move, score });
    if (score > alpha) alpha = score;
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

export function chooseBotMove(s, elo = 800) {
  const depth = elo < 650 ? 1 : elo < 1250 ? 2 : elo < 1850 ? 3 : 4;
  const scored = getBestMoves(s, depth, 12);
  if (!scored.length) return null;
  const noise = elo < 600 ? 440 : elo < 900 ? 250 : elo < 1200 ? 155 : elo < 1500 ? 105 : elo < 1850 ? 65 : 36;
  const topCount = elo < 600 ? Math.min(8, scored.length) : elo < 900 ? Math.min(6, scored.length) : elo < 1300 ? Math.min(4, scored.length) : elo < 1700 ? Math.min(3, scored.length) : Math.min(2, scored.length);
  const candidates = scored.slice(0, topCount).map(item => ({ ...item, adjusted: item.score + (Math.random() * 2 - 1) * noise }));
  candidates.sort((a, b) => b.adjusted - a.adjusted);
  return candidates[0].move;
}

export const PIECE_GLYPHS = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

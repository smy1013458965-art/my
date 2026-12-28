import { countsFromTiles } from './hand.js';

export function chooseBotClaim(actions) {
  if (!Array.isArray(actions)) return 'pass';
  if (actions.includes('hu')) return 'hu';
  if (actions.includes('kong')) return 'kong';
  if (actions.includes('pong')) return 'pong';
  if (actions.includes('chi')) return 'chi';
  return 'pass';
}

function tileUtility(tile, counts) {
  const copies = counts[tile];
  let score = 0;
  if (copies >= 3) score += 12;
  else if (copies === 2) score += 7;

  if (tile >= 27) {
    if (copies >= 2) score += 5;
    return score;
  }

  const rank = tile % 9;
  if (rank === 0 || rank === 8) score += 0.2;
  if (rank > 0 && counts[tile - 1] > 0) score += 3;
  if (rank < 8 && counts[tile + 1] > 0) score += 3;
  if (rank > 1 && counts[tile - 2] > 0) score += 1.5;
  if (rank < 7 && counts[tile + 2] > 0) score += 1.5;
  if (rank >= 2 && rank <= 6) score += 0.8;
  return score;
}

export function chooseBotDiscard(hand) {
  if (!Array.isArray(hand) || hand.length === 0) throw new Error('没有可打出的牌');
  const counts = countsFromTiles(hand);
  let best = hand[0];
  let bestScore = Infinity;
  const seen = new Set();
  for (const tile of hand) {
    if (seen.has(tile)) continue;
    seen.add(tile);
    const score = tileUtility(tile, counts);
    if (score < bestScore) {
      bestScore = score;
      best = tile;
    }
  }
  return best;
}

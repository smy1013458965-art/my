import { TILE_KINDS, tileSuit, isHonor } from './tiles.js';

export function countsFromTiles(tiles) {
  const counts = new Array(TILE_KINDS).fill(0);
  for (const tile of tiles) counts[tile]++;
  return counts;
}

function sumCounts(counts) {
  let total = 0;
  for (let i = 0; i < TILE_KINDS; i++) total += counts[i];
  return total;
}

function canFormSets(counts, setsNeeded) {
  if (setsNeeded === 0) {
    for (let i = 0; i < TILE_KINDS; i++) if (counts[i] !== 0) return false;
    return true;
  }
  let first = -1;
  for (let i = 0; i < TILE_KINDS; i++) {
    if (counts[i] > 0) {
      first = i;
      break;
    }
  }
  if (first === -1) return false;

  if (counts[first] >= 3) {
    counts[first] -= 3;
    if (canFormSets(counts, setsNeeded - 1)) {
      counts[first] += 3;
      return true;
    }
    counts[first] += 3;
  }

  const rankIndex = first % 9;
  if (first < 27 && rankIndex <= 6 && counts[first + 1] > 0 && counts[first + 2] > 0) {
    counts[first]--;
    counts[first + 1]--;
    counts[first + 2]--;
    if (canFormSets(counts, setsNeeded - 1)) {
      counts[first]++;
      counts[first + 1]++;
      counts[first + 2]++;
      return true;
    }
    counts[first]++;
    counts[first + 1]++;
    counts[first + 2]++;
  }
  return false;
}

export function isSevenPairsCounts(counts) {
  let total = 0;
  let pairs = 0;
  for (let i = 0; i < TILE_KINDS; i++) {
    total += counts[i];
    if (counts[i] % 2 !== 0) return false;
    pairs += counts[i] / 2;
  }
  return total === 14 && pairs === 7;
}

export function isStandardWin(counts, meldCount) {
  const setsNeeded = 4 - meldCount;
  if (setsNeeded < 0) return false;
  if (sumCounts(counts) !== setsNeeded * 3 + 2) return false;
  for (let i = 0; i < TILE_KINDS; i++) {
    if (counts[i] < 2) continue;
    counts[i] -= 2;
    const ok = canFormSets(counts, setsNeeded);
    counts[i] += 2;
    if (ok) return true;
  }
  return false;
}

export function isWinningCounts(counts, meldCount) {
  if (meldCount === 0 && isSevenPairsCounts(counts)) return true;
  return isStandardWin(counts, meldCount);
}

export function canWin(hand, meldCount = 0) {
  return isWinningCounts(countsFromTiles(hand), meldCount);
}

export function tenpaiTiles(hand, meldCount = 0) {
  if (hand.length !== 13 - 3 * meldCount) return [];
  const counts = countsFromTiles(hand);
  const waits = [];
  for (let tile = 0; tile < TILE_KINDS; tile++) {
    if (counts[tile] >= 4) continue;
    counts[tile]++;
    const wins = isWinningCounts(counts, meldCount);
    counts[tile]--;
    if (wins) waits.push(tile);
  }
  return waits;
}

export function canDeclareTing(hand, meldCount = 0) {
  if (hand.length === 13 - 3 * meldCount) return tenpaiTiles(hand, meldCount).length > 0;
  if (hand.length === 14 - 3 * meldCount) {
    if (canWin(hand, meldCount)) return true;
    const seen = new Set();
    for (let index = 0; index < hand.length; index++) {
      const tile = hand[index];
      if (seen.has(tile)) continue;
      seen.add(tile);
      const rest = hand.slice();
      rest.splice(index, 1);
      if (tenpaiTiles(rest, meldCount).length > 0) return true;
    }
    return false;
  }
  return false;
}

export function canAllTriplets(counts, meldCount) {
  const setsNeeded = 4 - meldCount;
  if (setsNeeded < 0) return false;
  if (sumCounts(counts) !== setsNeeded * 3 + 2) return false;
  for (let i = 0; i < TILE_KINDS; i++) {
    if (counts[i] < 2) continue;
    counts[i] -= 2;
    let ok = true;
    for (let j = 0; j < TILE_KINDS; j++) {
      if (counts[j] % 3 !== 0) {
        ok = false;
        break;
      }
    }
    counts[i] += 2;
    if (ok) return true;
  }
  return false;
}

export function evaluateWin({
  hand,
  melds = [],
  selfDraw = false,
  afterKong = false,
  robKong = false,
  lastTile = false,
}) {
  const counts = countsFromTiles(hand);
  const meldCount = melds.length;
  if (!isWinningCounts(counts, meldCount)) {
    throw new Error('手牌不满足胡牌条件');
  }

  const sevenPairs = meldCount === 0 && isSevenPairsCounts(counts);
  const allTriplets = !sevenPairs && melds.every((meld) => meld.type !== 'chi') && canAllTriplets(counts, meldCount);

  const suits = new Set();
  let hasHonor = false;
  const meldContains = (meld, id) =>
    Array.isArray(meld.tiles) ? meld.tiles.includes(id) : meld.tile === id;
  for (let id = 0; id < TILE_KINDS; id++) {
    let present = counts[id] > 0;
    if (!present) {
      for (const meld of melds) {
        if (meldContains(meld, id)) {
          present = true;
          break;
        }
      }
    }
    if (!present) continue;
    if (isHonor(id)) hasHonor = true;
    else suits.add(tileSuit(id));
  }

  const fanList = [];
  if (sevenPairs) fanList.push({ name: '七对', fan: 2 });
  else if (allTriplets) fanList.push({ name: '碰碰胡', fan: 2 });
  else fanList.push({ name: '平胡', fan: 1 });

  if (hasHonor && suits.size === 0) fanList.push({ name: '字一色', fan: 6 });
  else if (hasHonor && suits.size === 1) fanList.push({ name: '混一色', fan: 2 });
  else if (!hasHonor && suits.size === 1) fanList.push({ name: '清一色', fan: 4 });

  if (selfDraw) fanList.push({ name: '自摸', fan: 1 });
  if (selfDraw && afterKong) fanList.push({ name: '杠上开花', fan: 1 });
  if (robKong) fanList.push({ name: '抢杠胡', fan: 1 });
  if (lastTile) fanList.push({ name: selfDraw ? '海底捞月' : '海底炮', fan: 1 });

  const fan = fanList.reduce((sum, item) => sum + item.fan, 0);
  const base = 2 ** Math.min(fan, 6);

  return {
    fan,
    base,
    capped: fan > 6,
    fanList,
    sevenPairs,
    allTriplets,
  };
}

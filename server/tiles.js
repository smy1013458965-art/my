import { createHash, randomInt } from 'node:crypto';

export const TILE_KINDS = 34;
export const TOTAL_TILES = 136;

export function tileSuit(id) {
  if (id < 9) return 'm';
  if (id < 18) return 'p';
  if (id < 27) return 's';
  return 'z';
}

export function tileRank(id) {
  return id < 27 ? (id % 9) + 1 : id - 26;
}

export function isHonor(id) {
  return id >= 27;
}

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONOR_NAMES = ['东', '南', '西', '北', '中', '发', '白'];
const SUIT_NAMES = { m: '万', p: '筒', s: '条' };

export function tileName(id) {
  if (isHonor(id)) return HONOR_NAMES[id - 27];
  return `${CN_NUM[(id % 9)]}${SUIT_NAMES[tileSuit(id)]}`;
}

export function createWall(rng = null) {
  const wall = [];
  for (let id = 0; id < TILE_KINDS; id++) {
    for (let k = 0; k < 4; k++) wall.push(id);
  }
  for (let i = wall.length - 1; i > 0; i--) {
    const j = rng
      ? Math.min(i, Math.floor(rng() * (i + 1)))
      : randomInt(0, i + 1);
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}

export function hashWall(wall) {
  return createHash('sha256').update(wall.join(',')).digest('hex');
}

export function sortTiles(tiles) {
  return tiles.slice().sort((a, b) => a - b);
}

export function countTile(tiles, tile) {
  let count = 0;
  for (const t of tiles) if (t === tile) count++;
  return count;
}

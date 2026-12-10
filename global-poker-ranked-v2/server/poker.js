const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

function makeDeck() {
  const deck = [];
  for (let r = 2; r <= 14; r++) {
    for (let s = 0; s < 4; s++) deck.push({ rank: r, suit: SUITS[s] });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function cardText(c) {
  return `${RANKS[c.rank - 2]}${c.suit}`;
}

function combinations(items, size) {
  const out = [];
  function walk(start, chosen) {
    if (chosen.length === size) { out.push(chosen); return; }
    for (let i = start; i <= items.length - (size - chosen.length); i++) {
      walk(i + 1, [...chosen, items[i]]);
    }
  }
  walk(0, []);
  return out;
}

// Score is lexicographic: category, then five kickers. Higher is better.
function scoreFive(cards) {
  const counts = new Map();
  cards.forEach(c => counts.set(c.rank, (counts.get(c.rank) || 0) + 1));
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const ranks = cards.map(c => c.rank).sort((a, b) => b - a);
  const flush = cards.every(c => c.suit === cards[0].suit);
  const unique = [...new Set(ranks)].sort((a, b) => b - a);
  let straightHigh = 0;
  if (unique.length === 5) {
    if (unique[0] - unique[4] === 4) straightHigh = unique[0];
    else if (unique.join(',') === '14,5,4,3,2') straightHigh = 5;
  }
  let cat, kickers;
  if (flush && straightHigh) { cat = 8; kickers = [straightHigh]; }
  else if (groups[0][1] === 4) { cat = 7; kickers = [groups[0][0], groups[1][0]]; }
  else if (groups[0][1] === 3 && groups[1][1] >= 2) { cat = 6; kickers = [groups[0][0], groups[1][0]]; }
  else if (flush) { cat = 5; kickers = ranks; }
  else if (straightHigh) { cat = 4; kickers = [straightHigh]; }
  else if (groups[0][1] === 3) { cat = 3; kickers = [groups[0][0], ...groups.slice(1).map(x => x[0]).sort((a,b)=>b-a)]; }
  else if (groups[0][1] === 2 && groups[1][1] === 2) {
    cat = 2; kickers = [Math.max(groups[0][0], groups[1][0]), Math.min(groups[0][0], groups[1][0]), groups[2][0]];
  } else if (groups[0][1] === 2) {
    cat = 1; kickers = [groups[0][0], ...groups.slice(1).map(x => x[0]).sort((a,b)=>b-a)];
  } else { cat = 0; kickers = ranks; }
  while (kickers.length < 5) kickers.push(0);
  return [cat, ...kickers.slice(0, 5)];
}

function compareScore(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

function evaluate(cards) {
  const all = combinations(cards, 5);
  return all.map(scoreFive).sort(compareScore).at(-1);
}

const HAND_NAMES = ['High card', 'One pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];

module.exports = { makeDeck, cardText, evaluate, compareScore, HAND_NAMES };

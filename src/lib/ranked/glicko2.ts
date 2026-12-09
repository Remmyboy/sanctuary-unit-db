// Glicko-2 (Glickman, "Example of the Glicko-2 system", 2013): the hidden
// ranked MMR. Each ranked game is its own rating period with one opponent,
// which is how most online ladders run it. Ratings are on the familiar
// Glicko scale (1500 / 350).

export interface Glicko {
  rating: number;
  rd: number;
  vol: number;
}

export const GLICKO_DEFAULT: Glicko = { rating: 1500, rd: 350, vol: 0.06 };

const SCALE = 173.7178;
const TAU = 0.5; // volatility constraint
const EPS = 0.000001;
export const RD_MIN = 30;
export const RD_MAX = 350;

const g = (phi: number) => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));

// Expected score of `a` against `b` (0..1), on the Glicko scale.
export function expectedScore(a: Glicko, b: Glicko): number {
  const mu = (a.rating - 1500) / SCALE;
  const muJ = (b.rating - 1500) / SCALE;
  return 1 / (1 + Math.exp(-g(b.rd / SCALE) * (mu - muJ)));
}

// One game: `score` is 1 for a win, 0 for a loss.
export function rateGame(me: Glicko, opp: Glicko, score: 0 | 1): Glicko {
  const mu = (me.rating - 1500) / SCALE;
  const phi = me.rd / SCALE;
  const muJ = (opp.rating - 1500) / SCALE;
  const phiJ = opp.rd / SCALE;

  const gJ = g(phiJ);
  const e = 1 / (1 + Math.exp(-gJ * (mu - muJ)));
  const v = 1 / (gJ * gJ * e * (1 - e));
  const delta = v * gJ * (score - e);

  // New volatility (step 5, Illinois algorithm).
  const a = Math.log(me.vol * me.vol);
  const f = (x: number) => {
    const ex = Math.exp(x);
    return (
      (ex * (delta * delta - phi * phi - v - ex)) / (2 * Math.pow(phi * phi + v + ex, 2)) -
      (x - a) / (TAU * TAU)
    );
  };
  let A = a;
  let B: number;
  if (delta * delta > phi * phi + v) {
    B = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * TAU) < 0) k++;
    B = a - k * TAU;
  }
  let fA = f(A);
  let fB = f(B);
  for (let i = 0; i < 100 && Math.abs(B - A) > EPS; i++) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA /= 2;
    }
    B = C;
    fB = fC;
  }
  const vol = Math.exp(A / 2);

  const phiStar = Math.sqrt(phi * phi + vol * vol);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * gJ * (score - e);

  return {
    rating: muNew * SCALE + 1500,
    rd: Math.min(RD_MAX, Math.max(RD_MIN, phiNew * SCALE)),
    vol,
  };
}

// The season soft reset: pull the rating `strength` (0..1) of the way back
// to the mean and widen the uncertainty so placements move it quickly.
export function softReset(prev: Glicko, strength: number, resetRd: number): Glicko {
  const s = Math.min(1, Math.max(0, strength));
  return {
    rating: GLICKO_DEFAULT.rating + (prev.rating - GLICKO_DEFAULT.rating) * (1 - s),
    rd: Math.min(RD_MAX, Math.max(prev.rd, resetRd)),
    vol: prev.vol,
  };
}

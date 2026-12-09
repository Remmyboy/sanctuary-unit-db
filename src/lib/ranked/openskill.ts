// The global rating: OpenSkill's Weng-Lin Bradley-Terry "full pairing"
// model (Weng & Lin, JMLR 2011), which rates any number of teams of any
// size, so 1v1s, team games and free-for-alls all feed one number.
//
// Players see a conservative estimate (mu − 3σ, scaled), which starts at
// 1000 and climbs as the system gets surer, so it is safe for balancing
// lobbies with new players in them.

export interface Skill {
  mu: number;
  sigma: number;
}

export const SKILL_DEFAULT: Skill = { mu: 25, sigma: 25 / 3 };

const BETA = 25 / 6;
const KAPPA = 0.0001;
const SIGMA_MIN = 0.5;

export interface RatedTeam {
  players: Skill[];
  place: number; // 1 = winner; ties share a place
}

// Returns each team's players' new skills, in the order given.
export function rateTeams(teams: RatedTeam[]): Skill[][] {
  const t = teams.map((team) => ({
    mu: team.players.reduce((s, p) => s + p.mu, 0),
    sigmaSq: team.players.reduce((s, p) => s + p.sigma * p.sigma, 0),
    place: team.place,
  }));

  return teams.map((team, i) => {
    let omega = 0;
    let delta = 0;
    for (let q = 0; q < t.length; q++) {
      if (q === i) continue;
      const c = Math.sqrt(t[i].sigmaSq + t[q].sigmaSq + 2 * BETA * BETA);
      const piq = 1 / (1 + Math.exp((t[q].mu - t[i].mu) / c));
      const s = t[q].place > t[i].place ? 1 : t[q].place === t[i].place ? 0.5 : 0;
      const gamma = Math.sqrt(t[i].sigmaSq) / c;
      omega += (t[i].sigmaSq / c) * (s - piq);
      delta += ((gamma * t[i].sigmaSq) / (c * c)) * piq * (1 - piq);
    }
    return team.players.map((p) => {
      const share = (p.sigma * p.sigma) / t[i].sigmaSq;
      return {
        mu: p.mu + share * omega,
        sigma: Math.max(SIGMA_MIN, p.sigma * Math.sqrt(Math.max(1 - share * delta, KAPPA))),
      };
    });
  });
}

// The number players see: 1000 for a brand-new player, about 2500 for the best.
export const displayRating = (s: Skill): number => Math.round(1000 + (s.mu - 3 * s.sigma) * 35);

export const PROVISIONAL_GAMES = 10;

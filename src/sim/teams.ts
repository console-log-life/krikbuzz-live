export interface TeamSeed {
  name: string;
  short: string;
  players: string[];
}

/** Fictional squads. Batting order first, the back six are the bowlers. */
export const HOME_TEAM: TeamSeed = {
  name: 'Gwalior Gladiators',
  short: 'GWG',
  players: [
    'R. Deshmukh',
    'A. Sethi',
    'M. Pillai',
    'K. Raghav',
    'S. Bhatt',
    'T. Narang',
    'V. Kulkarni',
    'J. Masih',
    'P. Chandran',
    'H. Qureshi',
    'N. Bisht',
  ],
};

export const AWAY_TEAM: TeamSeed = {
  name: 'Konkan Kings',
  short: 'KNK',
  players: [
    'D. Fernandes',
    'I. Shaikh',
    'L. Marathe',
    'G. Anand',
    'B. Thakur',
    'C. Nayak',
    'O. Rane',
    'Y. Prabhu',
    'E. Dcosta',
    'F. Salvi',
    'Z. Hegde',
  ],
};

/** The back six of a squad bowl. */
export function bowlersOf(team: TeamSeed): string[] {
  return team.players.slice(5);
}

// Game catalogue. id, English, Arabic, short label, colour, Liquipedia wiki, PandaScore slug, start.gg videogame id(s)
export const GAMES = [
  ['cs2', 'Counter-Strike 2', 'كاونتر سترايك 2', 'CS2', '#F2A900', 'counterstrike', 'cs-go'],
  ['valorant', 'VALORANT', 'فالورانت', 'VAL', '#FF4655', 'valorant', 'valorant'],
  ['dota2', 'Dota 2', 'دوتا 2', 'DOTA', '#C23C2A', 'dota2', 'dota-2'],
  ['lol', 'League of Legends', 'ليغ أوف ليجندز', 'LOL', '#C89B3C', 'leagueoflegends', 'league-of-legends'],
  ['r6', 'Rainbow Six Siege', 'رينبو سكس سيج', 'R6', '#4A90E2', 'rainbowsix', 'r6-siege'],
  ['ow2', 'Overwatch 2', 'أوفرواتش 2', 'OW2', '#F99E1A', 'overwatch', 'ow'],
  ['rl', 'Rocket League', 'روكيت ليغ', 'RL', '#0A8FE4', 'rocketleague', 'rl'],
  ['cod', 'Call of Duty', 'كول أوف ديوتي', 'COD', '#8BC34A', 'callofduty', 'cod-mw'],
  ['codm', 'Call of Duty: Mobile', 'كول أوف ديوتي موبايل', 'CODM', '#6E9F2F', 'callofduty', ''],
  ['pubg', 'PUBG: Battlegrounds', 'ببجي', 'PUBG', '#F2A23A', 'pubg', 'pubg'],
  ['pubgm', 'PUBG Mobile', 'ببجي موبايل', 'PUBGM', '#E8B23E', 'pubgmobile', ''],
  ['mlbb', 'Mobile Legends: Bang Bang', 'موبايل ليجندز', 'MLBB', '#3D7BF7', 'mobilelegends', 'mlbb'],
  ['hok', 'Honor of Kings', 'هونر أوف كينغز', 'HOK', '#D4A44C', 'honorofkings', 'kog'],
  ['eafc', 'EA SPORTS FC', 'إي إيه سبورتس إف سي', 'FC', '#13D16B', 'easportsfc', 'fifa'],
  ['efootball', 'eFootball', 'إي فوتبول', 'EFB', '#2756D8', 'easportsfc', ''],
  ['apex', 'Apex Legends', 'أبكس ليجندز', 'APEX', '#DA292A', 'apexlegends', ''],
  ['fortnite', 'Fortnite', 'فورتنايت', 'FN', '#9D4DFF', 'fortnite', ''],
  ['fighting', 'Fighting Games (SF6 · Tekken 8 · Fatal Fury)', 'ألعاب القتال', 'FGC', '#E0115F', 'fighters', ''],
  ['freefire', 'Free Fire', 'فري فاير', 'FF', '#FF7A00', 'freefire', ''],
  ['wildrift', 'Wild Rift', 'وايلد ريفت', 'WR', '#00A8E8', 'wildrift', 'lol-wild-rift'],
  ['sc2', 'StarCraft II', 'ستاركرافت 2', 'SC2', '#00B4FF', 'starcraft2', 'starcraft-2'],
  ['tft', 'Teamfight Tactics', 'تيم فايت تاكتكس', 'TFT', '#D9A441', 'tft', ''],
  ['marvelrivals', 'Marvel Rivals', 'مارفل رايفلز', 'MR', '#E62429', 'marvelrivals', ''],
  ['chess', 'Chess', 'الشطرنج', 'CHESS', '#9E9E9E', 'chess', ''],
  ['brawlstars', 'Brawl Stars', 'براول ستارز', 'BS', '#FFCE00', 'brawlstars', ''],
  ['clashroyale', 'Clash Royale', 'كلاش رويال', 'CR', '#2A7FE0', 'clashroyale', ''],
  ['crossfire', 'CrossFire', 'كروس فاير', 'CF', '#E54B2E', 'crossfire', ''],
  ['simracing', 'Sim Racing', 'سباقات المحاكاة', 'SIM', '#E10600', 'simracing', ''],
  ['deadlock', 'Deadlock', 'ديدلوك', 'DL', '#B08A5A', 'deadlock', ''],
  ['other', 'Other', 'أخرى', '—', '#6F00FF', '', ''],
].map(([id, name, ar, short, color, liquipedia, pandascore], i) => ({ id, name, ar, short, color, liquipedia, pandascore, sort: i }));

export const byPandaScore = slug => GAMES.find(g => g.pandascore && g.pandascore === slug)?.id || 'other';
export const byWiki = wiki => GAMES.find(g => g.liquipedia === wiki)?.id || 'other';
export const WIKIS = [...new Set(GAMES.map(g => g.liquipedia).filter(Boolean))];

// fuzzy mapping from a free-text game name (start.gg, FACEIT, feeds)
export function guessGame(text) {
  const s = String(text || '').toLowerCase();
  const rules = [
    [/counter|cs2|cs:?go/, 'cs2'], [/valorant/, 'valorant'], [/dota/, 'dota2'], [/league of legends|\blol\b/, 'lol'],
    [/rainbow|r6/, 'r6'], [/overwatch/, 'ow2'], [/rocket league/, 'rl'], [/call of duty.*mobile|codm/, 'codm'],
    [/call of duty|\bcod\b|warzone/, 'cod'], [/pubg mobile/, 'pubgm'], [/pubg/, 'pubg'], [/mobile legends|mlbb/, 'mlbb'],
    [/honor of kings/, 'hok'], [/ea sports fc|fifa|fc ?2\d|eafc/, 'eafc'], [/efootball/, 'efootball'], [/apex/, 'apex'],
    [/fortnite/, 'fortnite'], [/street fighter|tekken|fatal fury|guilty gear|king of fighters|mortal kombat|smash/, 'fighting'],
    [/free ?fire/, 'freefire'], [/wild rift/, 'wildrift'], [/starcraft/, 'sc2'], [/teamfight/, 'tft'], [/marvel rivals/, 'marvelrivals'],
    [/chess/, 'chess'], [/brawl stars/, 'brawlstars'], [/clash royale/, 'clashroyale'], [/crossfire/, 'crossfire'],
    [/racing|f1|gran turismo|iracing|assetto/, 'simracing'], [/deadlock/, 'deadlock'],
  ];
  return rules.find(([r]) => r.test(s))?.[1] || 'other';
}

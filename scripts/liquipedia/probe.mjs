// Prints the template names and a roster excerpt of a few team pages (debug aid).
const UA = 'SEF-Tracker/1.0 (Saudi Esports Federation x elv8 club tracker; probe)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const [wiki, title] of [['counterstrike', 'Team Falcons'], ['valorant', 'Twisted Minds'], ['rocketleague', 'Team Falcons'], ['dota2', 'Team Falcons']]) {
  const r = await fetch(`https://liquipedia.net/${wiki}/api.php?` + new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: title, redirects: '1', format: 'json', formatversion: '2' }), { headers: { 'user-agent': UA, 'accept-encoding': 'gzip' } });
  const j = await r.json();
  const text = j.query.pages[0].revisions?.[0]?.slots?.main?.content || '';
  const names = {}; for (const m of text.matchAll(/\{\{\s*([^|{}\n]+?)\s*[|}]/g)) names[m[1]] = (names[m[1]] || 0) + 1;
  console.log(`\n===== ${wiki}/${title} (${text.length} chars)`);
  console.log(JSON.stringify(names));
  const i = text.search(/squad|roster/i);
  console.log(text.slice(Math.max(0, i - 100), i + 1500));
  await sleep(2500);
}

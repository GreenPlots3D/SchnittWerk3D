// Direction choice for a part held at several places (pure function, no browser)
import { freeDirections } from '../src/explode-tree.js';
let bad = 0;
const check = (name, ok, info) => { console.log((ok ? 'ok   ' : 'FEHLER ') + name + (info ? '  ' + info : '')); if (!ok) bad++; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
// edge i -> j: part j leaves part i along n
const edge = (i, j, area, v) => ({ i, j, area, n: () => v.slice() });
// Part 0 stays, part 1 is held by an arm above (leave: down is blocked? the arm's face says "leave towards +z"), a base below
// (leave towards -z) and a jacket on the side (leave towards +x): only +x is free at all three
{
  const own = [null, [0, 0, 1]];
  const edges = [edge(0, 1, 50, [0.3, 0, 0.95]), edge(2, 1, 40, [0.3, 0, -0.4]), edge(3, 1, 30, [1, 0, 0])];
  freeDirections(4, edges, [-1, 0, -1, -1], own, [{}, {}, {}, {}], null);
  check('Teil an drei Stellen: Richtung seitlich weg von der Jacke', own[1][0] > 0.9, JSON.stringify(own[1].map((x) => +x.toFixed(2))));
}
// One neighbour: unchanged
{
  const own = [null, [0.3, 0.2, 0.93]]; const keep = own[1].slice();
  freeDirections(2, [edge(0, 1, 50, own[1])], [-1, 0], own, [{}, {}], null);
  check('Teil mit einer Naht bleibt unverändert', own[1].every((x, k) => x === keep[k]));
}
// Held at two places but already free in its own direction: unchanged
{
  const own = [null, [0, 0, 1]]; const keep = own[1].slice();
  freeDirections(3, [edge(0, 1, 50, [0, 0, 1]), edge(2, 1, 40, [0.3, 0, 0.95])], [-1, 0, -1], own, [{}, {}, {}], null);
  check('zwei Nachbarn, schon frei: unverändert', own[1].every((x, k) => x === keep[k]));
}
// Stub axis stays
{
  const v = [0, 0, 1]; v.plug = true; const own = [null, v];
  freeDirections(3, [edge(0, 1, 50, v), edge(2, 1, 40, [0, 0, -1])], [-1, 0, -1], own, [{}, {}, {}], null);
  check('Stummelachse bleibt', own[1] === v && v[2] === 1);
}
// A neighbour that hangs on the part itself does not limit it
{
  const own = [null, [0, 0, 1], [0, 0, -1]];
  freeDirections(3, [edge(0, 1, 50, [0, 0, 1]), edge(2, 1, 40, [0, 0, -1])], [-1, 0, 1], own, [{}, {}, {}], null);
  check('angehängtes Teil begrenzt nicht', own[1][2] === 1);
}
// Opposite requirements (a stub running through one part into the next): no clear direction, the part keeps its own
{
  const own = [null, [0, 0, 1]]; const keep = own[1].slice();
  freeDirections(3, [edge(0, 1, 50, [0, 0, 1]), edge(2, 1, 40, [0, 0, -1])], [-1, 0, -1], own, [{}, {}, {}], null);
  check('gegenläufige Flächen: Richtung bleibt, kein Kompromiss quer dazu', own[1].every((x, k) => x === keep[k]), JSON.stringify(own[1].map((x) => +x.toFixed(2))));
}
console.log(bad ? `${bad} Fehler` : 'alle ok'); process.exit(bad ? 1 : 0);

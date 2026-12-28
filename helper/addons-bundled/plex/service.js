// Plex as an add-on that ships with CleanYourTV: what it gives Continue watching (mod.watch) and Where to watch (mod.where), from the
// account linked with a code (account.js). Without a linked account it asks nothing.
const APPS = ['cdp-30', 'com.beb.plxnative'], // Plex, and PLX
  AVAILABILITY_OF = 4, // the first titles whose services are asked
  MIN_SCORE = 65; // a title that matches the words at least this well (titles.js)
const { norm, match } = require('../../titles');

function create(ctx) {
  const plex = require('./account').create(ctx);
  const linked = () => !!plex.status().linked;

  // titles for the words: Plex's catalogue with the services each is on in this TV's country, and the linked server's own library
  // (only with Plex or PLX on the TV: without them it could not be opened)
  async function search(words, tv) {
    if (!linked()) return [];
    const none = () => [],
      q = norm(words),
      cc = await tv.country();
    const [found, lib] = await Promise.all([
      plex.discover(words).catch(none),
      APPS.some(tv.installed) ? plex.library(words).catch(none) : [],
    ]);
    const top = found.filter(t => match(t.title, q) >= MIN_SCORE).slice(0, AVAILABILITY_OF);
    const on = await Promise.all(top.map(t => plex.availability(t.id, cc).catch(none)));
    return top
      .map((t, i) => ({
        title: t.title,
        year: t.year,
        kind: t.kind,
        main: true,
        // the title's page in Plex (plex://show/<id>, plex://movie/<id>: what Plex's own code reads)
        open: { params: { contentTarget: 'plex://' + (t.kind === 'series' ? 'show' : 'movie') + '/' + t.id } },
        offers: on[i].map(v => ({
          provider: v.platform,
          name: v.name,
          offer: v.offer,
          price: v.price,
          currency: v.currency,
          link: v.link,
        })),
      }))
      .concat(
        /** @type {any[]} */ (
          lib.map(t => ({
            title: t.title,
            year: t.year,
            kind: t.kind,
            offers: [{ provider: 'plex-library', name: 'Plex', offer: 'library', apps: APPS }],
          }))
        )
      );
  }

  return {
    watch: {
      items: () => plex.items(url => url), // the pictures' addresses (with the server's key) go to watch.js, never to a page
      now: () => plex.now(),
      link: plex.link,
      unlink: plex.unlink,
      status: plex.status,
    },
    // key: an account linked or not, and an app to open its library with, change the answers kept for the same words
    where: { search, key: installed => (linked() ? 'linked' : '') + (APPS.some(installed) ? '+' : '') },
    stop: plex.stop,
  };
}

module.exports = { create };

// Continue watching (watch.js): the cards of the add-ons that have some (stand-ins here), checked before Home gets them, with their
// pictures by an id, never by address; one that is slow, fails or is switched off leaves the others. Then LG's rows of the other apps.
const { ok, call, req, run, memoryConfig, addonsFor, serve } = require('./lib');

run(async () => {
  // ---- the add-ons' cards ----
  const APP = 'com.example.shows',
    jpg = Buffer.from('ffd8ffe000104a464946', 'hex');
  let picAsked = 0;
  const pics = await serve((q, r) => {
    picAsked++;
    r.writeHead(200, { 'content-type': 'image/jpeg' });
    r.end(jpg);
  });
  const port = +pics.url.split(':')[2];
  const card = (n, more) =>
    Object.assign(
      { key: 'c' + n, group: 'shows:' + n, title: 'Show ' + n, sub: 'S1 E' + n, img: '', launch: { id: APP, params: { n } } },
      more
    );
  let cards = [
    card(1, { progress: 0.25, img: pics.url + '/1.jpg', whole: true, secret: 'not for the page' }),
    card(2, { next: true, progress: null, img: 'https://images.example/2.jpg' }),
    card(3, { progress: 7, img: 'http://192.0.2.9/3.jpg' }),
    card(4, { launch: { id: 'com.webos.app.browser', params: { target: 'https://evil.example' } } }),
    card(5, { title: '' }),
    card(6, { group: 'app:' }),
    card(7, { img: 'http://127.0.0.1:' + (port + 1) + '/7.jpg', launch: { id: APP } }),
    null,
    'nope',
  ];
  let asked = 0,
    broken = '';
  const shows = {
    id: 'shows',
    title: 'My Shows',
    apps: [APP],
    tint: '10,20,30',
    local: [port],
    watch: {
      items: async () => {
        asked++;
        if (broken === 'throws') throw new Error('down');
        if (broken === 'silent') return new Promise(() => {});
        return cards;
      },
    },
  };
  const other = {
    id: 'other',
    title: 'Other',
    apps: ['com.example.other'],
    watch: { items: () => [{ key: 'other-x', group: 'other:x', title: 'X', launch: { id: 'com.example.other', params: {} } }] },
  };
  const config = memoryConfig({});
  const quiet = async () => ({ returnValue: true });
  const W = req('watch');
  const make = list => {
    const features = {},
      ctx = { config, luna: quiet, feature: n => features[n] || null, sourceMs: 300 };
    features.addons = addonsFor(ctx, [], list);
    return W.create(ctx);
  };
  const w = make([shows, other]);
  const all = (await call(w, '/api/watch/rows')).j,
    items = all.items,
    by = t => items.filter(i => i.title === t)[0] || {};
  ok(
    items.map(i => i.key).join() === 'shows-c1,shows-c3,shows-c7,other-x,shows-c2',
    'what is started first, then what plays next; a card without a title or a group, or that opens another app, is left out (' +
      items.map(i => i.key).join() +
      ')'
  );
  ok(
    JSON.stringify(all.sources) ===
      '[{"name":"shows","title":"My Shows","apps":["com.example.shows"],"tint":"10,20,30","account":false},' +
        '{"name":"other","title":"Other","apps":["com.example.other"],"tint":"","account":false}]',
    'Home gets the names, apps and colours of the sources: ' + JSON.stringify(all.sources)
  );
  ok(
    by('Show 1').source === 'shows' &&
      by('Show 1').whole === true &&
      by('Show 1').secret === undefined &&
      by('Show 3').progress === 1 &&
      by('Show 2').next === true &&
      by('Show 2').progress === null &&
      JSON.stringify(by('Show 7').launch) === '{"id":"com.example.shows","params":{}}',
    'a card has only the fields Home knows, the progress at most all of it'
  );
  ok(
    /^\/api\/watch\/img\/[0-9a-f]{16}$/.test(by('Show 1').img) &&
      /^\/api\/watch\/img\//.test(by('Show 2').img) &&
      by('Show 3').img === '' &&
      by('Show 7').img === '' &&
      JSON.stringify(all).indexOf('127.0.0.1') < 0 &&
      JSON.stringify(all).indexOf('images.example') < 0,
    "pictures by an id, no address reaches the page; an installed add-on's come over HTTPS or from the program its manifest lists, nowhere else"
  );
  const img = await call(w, by('Show 1').img);
  ok(img.code === 200 && picAsked === 1, 'the picture is fetched by the service when it is shown');
  ok((await call(w, '/api/watch/img/0000000000000000')).code === 404, 'an unknown picture id is not fetched');
  asked = 0;
  await call(w, '/api/watch/rows');
  ok(asked === 0, 'read again within 20 s: from memory');
  w.changed();
  await call(w, '/api/watch/rows');
  ok(asked === 1, 'an add-on with news is read again at the next look');
  // switched off (Customize > Continue watching): not asked, still listed so that it can be switched on again
  config.update('test', cf => {
    cf.watch = { on: true, off: ['shows'] };
  });
  asked = 0;
  const without = (await call(make([shows, other]), '/api/watch/rows')).j;
  ok(
    asked === 0 && without.items.map(i => i.key).join() === 'other-x' && without.sources.map(s => s.name).join() === 'shows,other',
    'an add-on switched off is not asked, and stays in the list of sources'
  );
  config.update('test', cf => {
    cf.watch = { on: true };
  });
  broken = 'throws';
  ok(
    (await call(make([shows, other]), '/api/watch/rows')).j.items.map(i => i.key).join() === 'other-x',
    'one that fails leaves the others'
  );
  broken = 'silent';
  const t0 = Date.now(),
    late = (await call(make([shows, other]), '/api/watch/rows')).j.items;
  ok(late.length === 1 && Date.now() - t0 < 3000, 'one that never answers leaves the others');
  broken = '';
  cards = new Array(50).fill(0).map((_, i) => card(i));
  ok((await call(make([shows]), '/api/watch/rows')).j.items.length === 20, 'at most 20 cards of one add-on');
  ok((await call(make([]), '/api/watch/rows')).j.items.length === 0, 'without add-ons (and nothing linked) there are no cards');
  pics.server.close();

  // LG's rows of the other apps (lgrows.js): read from LG's content miner as that service, without the row's title entry or anything
  // promoted, opened the way LG's Home does (contentTarget), pictures by id: the app's own over HTTPS, else LG's copy
  let query = null;
  const content = (id, title, extra) =>
    Object.assign(
      {
        _id: id,
        type: 'content',
        titleText: title,
        category: '',
        promotionId: '',
        onClick: { contentId: 'v=' + id, launchParam: null, targetAppId: 'youtube.leanback.v4' },
        image: { url: 'https://i.ytimg.com/vi/' + id + '/hq.jpg' },
        image_4k: { url: 'http://aic.imagesvc.lgtvcommon.com/homeprv/' + id + '.jpg' },
      },
      extra || {}
    );
  const minerLuna = async (uri, payload, opts) => {
    if (/db\/find$/.test(uri) && opts && opts.as === 'com.webos.service.contentminer') {
      query = payload;
      return {
        returnValue: true,
        results: [
          {
            appId: 'youtube.leanback.v4',
            contents: [
              { _id: 't', type: 'title', titleText: '', onClick: { targetAppId: 'youtube.leanback.v4' } },
              content('a1', 'First video'),
              content('a2', 'Sponsored thing', { promotionId: 'p9' }),
              content('a3', 'An ad', { category: 'Sponsored' }),
              content('a4', 'No HTTPS picture', { image: { url: 'http://evil.example/x.jpg' } }),
              content('a5', 'Nothing to show', {
                image: { url: 'http://evil.example/x.jpg' },
                image_4k: { url: 'http://evil.example/y.jpg' },
              }),
            ],
          },
          {
            appId: 'com.disney.disneyplus-prod',
            contents: [content('d1', 'A Film', { onClick: { contentId: 'page=play&id=d1', targetAppId: 'com.disney.disneyplus-prod' } })],
          },
        ],
      };
    }
    return { returnValue: true };
  };
  const lgw = W.create({ config, luna: minerLuna, feature: () => null });
  const lgItems = (await call(lgw, '/api/watch/rows')).j.items.filter(i => i.source === 'lg');
  ok(
    query &&
      query.query.from === 'com.webos.service.contentminer.contents:1' &&
      lgItems.map(i => i.title).join() === 'First video,No HTTPS picture,Nothing to show,A Film',
    "LG's rows are read as its content miner, without the title entry, promoted items or ads (" + lgItems.map(i => i.title).join() + ')'
  );
  const yt = lgItems[0],
    dis = lgItems[3];
  ok(
    yt.app === 'youtube.leanback.v4' &&
      yt.launch.id === 'youtube.leanback.v4' &&
      yt.launch.params.contentTarget === 'v=a1' &&
      dis.app === 'com.disney.disneyplus-prod' &&
      dis.launch.params.contentTarget === 'page=play&id=d1',
    "each belongs to its app and opens the way LG's Home opens it (contentTarget)"
  );
  ok(
    /^\/api\/watch\/img\/[0-9a-f]{16}$/.test(yt.img) &&
      /^\/api\/watch\/img\//.test(lgItems[1].img) &&
      lgItems[2].img === '' &&
      JSON.stringify(lgItems).indexOf('ytimg') < 0,
    "pictures by id: the app's own over HTTPS, else LG's copy from its image servers, else none"
  );
  config.update('test', c => {
    c.watch = { on: true, lg: false };
  });
  ok(
    (await call(W.create({ config, luna: minerLuna, feature: () => null }), '/api/watch/rows')).j.items.every(i => i.source !== 'lg'),
    "with LG's rows switched off they are not read"
  );
  ok(
    / -a "\$3" /.test(req('luna').script(5000, 'com.webos.service.contentminer')) && req('luna').script(5000, '').indexOf('-a') < 0,
    'luna-send gets -a only when a call is sent as another service, the name as an argument'
  );
  ok(
    (await req('luna')('luna://x/y', {}, { as: 'bad name; rm -rf /' })).errorText === 'bad service name',
    'a service name that is not one is refused before anything runs'
  );

  // for an app the miner has nothing of, the app manager's copy of its row (getAllContents, read only, not as another service): the
  // rows apps write themselves (Netflix, Prime Video), an app's Continue watching first
  config.update('test', c => {
    c.watch = { on: true };
  });
  let samAs = 'unasked',
    nfLink = 'expireAt=100&iid=1&m=2&source_type=27';
  const amazon = (id, title, category, extra) =>
    Object.assign(
      {
        type: 'content',
        titleText: title,
        category,
        contentId: 'lp-' + id,
        onClick: { contentId: 'detail?gti=' + id, targetAppId: 'amazon', launchParam: '' },
        image: { url: 'https://images-na.ssl-images-amazon.com/images/' + id + '.jpg', width: 480, height: 270 },
        onShow: { method: 'invoke', service: 'amazon.service', contentId: 'detail?gti=' + id },
      },
      extra || {}
    );
  const samLuna = async (uri, payload, opts) => {
    if (/applicationManager\/getAllContents$/.test(uri)) {
      samAs = (opts && opts.as) || '';
      return {
        returnValue: true,
        allContents: [
          {
            launchPointId: 'amazon_default',
            contents: [
              { type: 'title', titleText: '', onClick: { targetAppId: 'amazon' } },
              amazon('m1', 'A Suggestion', 'You might like', { catalog: { release_year: 2026, rating: '7+' } }),
              amazon('m2', 'A Series - Season 2', 'Continue watching', {
                catalog: { title: 'A Series', season_number: 2, episode_number: 1 },
                watch_state: { episodeNumber: 1, watchNextType: 'NEW', totalTimeSeconds: 1689 },
              }),
              amazon('m3', 'Another - Season 5', 'Must watch', { catalog: { title: 'Another', season_number: 5 } }),
            ],
          },
          {
            launchPointId: 'netflix_default',
            contents: [
              amazon('n1', 'Popular', "Everyone's Watching", { onClick: { contentId: 'm=1&source_type=27', targetAppId: 'netflix' } }),
              amazon('n2', 'Half Seen', 'Continue Watching for Kids', {
                onClick: { contentId: nfLink, targetAppId: 'netflix' },
              }),
            ],
          },
          { launchPointId: 'youtube.leanback.v4_default', contents: [content('y1', 'From the app manager')] },
          { launchPointId: 'youtube.leanback.v4_pinned1', contents: [content('y2', 'A pinned copy')] },
          {
            launchPointId: 'com.webos.app.browser_default',
            contents: [{ type: 'bookmark', titleText: 'A site', category: 'Recommended Sites', onClick: { targetAppId: 'x' } }],
          },
        ],
      };
    }
    return minerLuna(uri, payload, opts);
  };
  const samItems = (await call(W.create({ config, luna: samLuna, feature: () => null }), '/api/watch/rows')).j.items.filter(
    i => i.source === 'lg'
  );
  const of = app => samItems.filter(i => i.app === app).map(i => i.title + (i.sub ? ' / ' + i.sub : ''));
  ok(samAs === '', "the app manager's rows are read as ourselves, not as another service");
  ok(
    of('amazon').join('|') === 'A Series / S2 E1|A Suggestion / You might like|Another - Season 5 / Must watch',
    "Prime Video's own row: its Continue watching first, the series and its episode apart (" + of('amazon').join('|') + ')'
  );
  ok(
    of('netflix').join('|') === "Half Seen / Continue Watching for Kids|Popular / Everyone's Watching",
    "Netflix's own row, its Continue watching first (" + of('netflix').join('|') + ')'
  );
  ok(
    of('youtube.leanback.v4').join('|') === 'First video|No HTTPS picture|Nothing to show' &&
      of('com.disney.disneyplus-prod').join('|') === 'A Film',
    "an app the miner has keeps the miner's row, once; the app manager's copy only for an app the miner has nothing of"
  );
  ok(
    of('com.webos.app.browser').length === 0 && samItems.filter(i => /pinned/.test(i.title)).length === 0,
    "no bookmarks, and only an app's own row (not a pinned copy's)"
  );
  const pv = samItems.filter(i => i.app === 'amazon')[0];
  ok(
    pv.launch.id === 'amazon' &&
      pv.launch.params.contentTarget === 'detail?gti=m2' &&
      Object.keys(pv.launch.params).join() === 'contentTarget' &&
      /^\/api\/watch\/img\/[0-9a-f]{16}$/.test(pv.img) &&
      JSON.stringify(samItems).indexOf('amazon.service') < 0,
    "opened the way LG's Home opens it (contentTarget), the picture by id, the app's own shown-call never passed on"
  );
  // Netflix writes its row again with a new expiry and impression id: the same card (Remove from this row keeps it removed)
  const nfKey = samItems.filter(i => i.app === 'netflix')[0].group;
  nfLink = 'expireAt=200&iid=9&m=2&source_type=27';
  const again = (await call(W.create({ config, luna: samLuna, feature: () => null }), '/api/watch/rows')).j.items.filter(
    i => i.app === 'netflix'
  )[0];
  ok(again.group === nfKey && again.launch.params.contentTarget === nfLink, 'a row written again keeps its cards, with the new link');
  const samDown = async (uri, payload, opts) =>
    /getAllContents$/.test(uri) ? { returnValue: false, errorText: 'Unknown method' } : minerLuna(uri, payload, opts);
  ok(
    (await call(W.create({ config, luna: samDown, feature: () => null }), '/api/watch/rows')).j.items.filter(i => i.source === 'lg')
      .length === 4,
    "a TV whose app manager has no getAllContents keeps the miner's rows"
  );

  // LG's picks and the apps' own rows: an app whose launch point names a local source for the miner (Netflix, Prime Video) wrote its
  // row itself; every other row is what LG's servers chose. With LG's picks off the miner is not read and only the apps' own rows stay.
  const LR = req('lgrows');
  ok(
    LR.ownRow({ previewMetadata: { sourceEndpoint: '@PREVIEW.ENDPOINT.SOURCE_LOCAL' } }) &&
      LR.ownRow({ previewMetadata: { sourceEndpoint: '@PREVIEW.ENDPOINT.SOURCE_LOCAL_STOREAPP' } }) &&
      !LR.ownRow({ previewMetadata: { sourceEndpoint: '@PREVIEW.ENDPOINT.SOURCE_DEFAULT' } }) &&
      !LR.ownRow({ previewMetadata: 'x' }) &&
      !LR.ownRow({}) &&
      !LR.ownRow(null),
    "a row is the app's own only when its launch point names a local source"
  );
  let minerAsked = 0;
  const lpLuna = async (uri, payload, opts) => {
    if (/listLaunchPoints$/.test(uri))
      return {
        returnValue: true,
        launchPoints: [
          {
            id: 'netflix',
            previewMetadata: { sourceEndpoint: '@PREVIEW.ENDPOINT.SOURCE_LOCAL', targetEndpoint: '@PREVIEW.ENDPOINT.TARGET_LOCAL' },
          },
          {
            id: 'amazon',
            previewMetadata: { sourceEndpoint: '@PREVIEW.ENDPOINT.SOURCE_LOCAL_STOREAPP', targetEndpoint: 'luna://amazon.service/invoke' },
          },
          { id: 'youtube.leanback.v4' },
          null,
        ],
      };
    if (/db\/find$/.test(uri)) minerAsked++;
    return samLuna(uri, payload, opts);
  };
  const withPicks = (await call(W.create({ config, luna: lpLuna, feature: () => null }), '/api/watch/rows')).j.items.filter(
    i => i.source === 'lg'
  );
  const pickOf = app => withPicks.filter(i => i.app === app).map(i => i.pick);
  ok(
    minerAsked === 1 &&
      pickOf('youtube.leanback.v4').every(p => p === true) &&
      pickOf('com.disney.disneyplus-prod').join() === 'true' &&
      pickOf('netflix').every(p => p === false) &&
      pickOf('amazon').every(p => p === false) &&
      pickOf('amazon').length === 3,
    "with LG's picks on: the miner's rows are LG's picks, Netflix's and Prime Video's own rows are not (" +
      withPicks.map(i => i.app + ':' + i.pick).join(' ') +
      ')'
  );
  config.update('test', c => {
    c.watch = { on: true, lgPicks: false };
  });
  minerAsked = 0;
  const ownOnly = (await call(W.create({ config, luna: lpLuna, feature: () => null }), '/api/watch/rows')).j.items.filter(
    i => i.source === 'lg'
  );
  ok(
    minerAsked === 0 &&
      ownOnly.length === 5 &&
      ownOnly.every(i => (i.app === 'netflix' || i.app === 'amazon') && i.pick === false) &&
      ownOnly[0].title === 'A Series' &&
      ownOnly.filter(i => i.app === 'netflix')[0].title === 'Half Seen',
    "with LG's picks off: the miner is not read, only the apps' own rows, their Continue watching first (" +
      ownOnly.map(i => i.app + ':' + i.title).join(' | ') +
      ')'
  );
  const lpDown = async (uri, payload, opts) => (/listLaunchPoints$/.test(uri) ? { returnValue: false } : lpLuna(uri, payload, opts));
  ok(
    (await call(W.create({ config, luna: lpDown, feature: () => null }), '/api/watch/rows')).j.items.filter(i => i.source === 'lg')
      .length === 0,
    "with LG's picks off and the launch points unreadable, nothing from LG is shown (a row of unknown kind counts as LG's pick)"
  );
  config.update('test', c => {
    c.watch = { on: true };
  });
});

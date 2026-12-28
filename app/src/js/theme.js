/* ---------- theme: the service resolves the chosen theme (manager > Theme) into CSS variables and a few numbers ---------- */
var TH0 = {
    cols: 10,
    tileH: 151,
    gapY: 26,
    gt: 350,
    viewH: 780,
    dockN: 4,
    dockMax: 4,
    overlay: false,
    push: null,
    overlayH: 510,
    glow: '',
    slots: [],
    glass: false,
    label: false,
    motion: '',
    ampm: false,
    hdr: false,
    wide: false,
    capH: 0,
    shelfDock: null,
  },
  TH = TH0,
  themeKeys = [],
  themeAttrs = [
    'data-bar',
    'data-labels',
    'data-clock',
    'data-grid',
    'data-galign',
    'data-datecaps',
    'data-divider',
    'data-ampm',
    'data-shelfm',
    'data-label',
    'data-hdr',
    'data-focus',
    'data-glow',
    'data-dockpanel',
    'data-dateabove',
    'data-bigclock',
  ];
/* how many dock tiles of this theme fit side by side, with its margin (or 40 px) kept on both sides; never fewer than the theme shows */
function dockMax(t) {
  var px = function (k, d) {
      var n = parseFloat(t.vars[k]);
      return isNaN(n) ? d : n;
    },
    gap = px('--dock-gap', 32),
    side = /px$/.test(t.vars['--dock-l']) ? px('--dock-l', 40) : /px$/.test(t.vars['--dock-r']) ? px('--dock-r', 40) : 40,
    room = 1920 - 2 * Math.max(40, side) - 2 * px('--dock-pad', 0) + gap;
  return Math.max(t.dockN || 4, Math.min(8, Math.floor(room / (px('--dock-w', 408) + gap))));
}
function applyTheme(t) {
  var st = document.documentElement.style,
    b = document.body,
    k;
  for (k = 0; k < themeKeys.length; k++) st.removeProperty(themeKeys[k]);
  themeKeys = [];
  for (k = 0; k < themeAttrs.length; k++) b.removeAttribute(themeAttrs[k]);
  b.classList.remove('grid-open');
  b.classList.remove('ing');
  if (!t || !t.vars) {
    TH = TH0;
    FRAME.set(null);
    FRAME.fg(null);
    decoTheme();
    return;
  }
  for (k in t.vars) {
    st.setProperty(k, t.vars[k]);
    themeKeys.push(k);
  }
  /* a centred box is placed from the right in a right-to-left language (rtl.css), so it moves the other way to its centre */
  ['clock', 'bar', 'dock'].forEach(function (n) {
    if (t.vars['--' + n + '-tx'] === 'translateX(-50%)') {
      st.setProperty('--' + n + '-txr', 'translateX(50%)');
      themeKeys.push('--' + n + '-txr');
    }
  });
  /* a theme's own typeface, served from its folder; the family name is in --font */
  var fs = $('tfont'),
    f = t.font,
    css = f ? '@font-face{font-family:"CYTV Theme Font";src:url("' + API + '/api/theme/font/' + f.id + '/' + f.file + '")}' : '';
  if (!fs) {
    fs = document.createElement('style');
    fs.id = 'tfont';
    document.head.appendChild(fs);
  }
  if (fs.textContent !== css) fs.textContent = css;
  var w = t.wallpaper;
  if (w) {
    var d = 'rgba(' + t.nightRgb + ',' + w.dim + ')';
    st.setProperty('--wall', 'linear-gradient(' + d + ',' + d + '),url("' + API + '/api/theme/wallpaper/' + w.id + '/' + w.file + '")');
    themeKeys.push('--wall');
  }
  for (k in t.attrs) b.setAttribute('data-' + k, t.attrs[k]);
  /* a time as large as a lock screen's (Dawn, also under a holiday theme): over your own photos it moves aside (frame.css) */
  if (parseFloat(t.vars['--clock-s']) >= 2.5) b.setAttribute('data-bigclock', '');
  FRAME.set(t.frame); /* a holiday theme's still frame (frame.js) */
  FRAME.fg(t.fg); /* the front of the theme's wallpaper, over the clock (frame.js) */
  var at = t.attrs || {},
    tw = parseFloat(t.vars['--tile-w']) || 151;
  TH = {
    cols: t.cols || 10,
    tileH: t.tileH || 151,
    gapY: t.gapY || 26,
    gt: t.gt || 350,
    viewH: t.viewH || 780,
    dockN: t.dockN || 4,
    dockMax: dockMax(t),
    overlay: !!t.overlay,
    push: t.push || null,
    overlayH: t.overlayH || 510,
    glow: t.glowRgb || '',
    slots: t.slots || [],
    /* the settings that only themes using them send (theme.json: tile.focus, grid.label, shelf.motion, clock.ampm, grid.header) */
    glass: at.focus === 'glass',
    label: at.label === 'focus',
    motion: at.shelfm || '',
    ampm: at.ampm === 'small',
    hdr: at.hdr === 'fade',
    /* tiles half again as wide as tall or more (a grid of cards: Glass is 1.77, Bloom 1.29) keep a padded icon at its size, as the
       dock does, instead of stretching it over the tile */
    wide: tw / (t.tileH || 151) > 1.5,
    /* room kept under the lowest row for the name under the focused tile */
    capH: at.label === 'focus' ? 44 : 0,
    shelfDock: t.shelf || null,
    /* a dock along the bottom with the apps over it or under it (Dawn): a dock app's Continue watching cards stand in a strip just
       above the dock (layout.js), Up goes into them, and the grid stays shut for them */
    strip: t.strip || 0,
  };
  decoTheme();
  /* the name follows the dock (shelf.dockAlign) only while that is on; otherwise it keeps the theme's own margin (--name-x) */
  var sh = $('shelf');
  sh.style.paddingLeft = '';
  sh.style.paddingRight = '';
}

/* line the app name up with the left edge of the dock (shelf.dockAlign). The dock is centred on a width that depends on how many apps
   are shown, so its left edge is not known until rebuild: work it out from the tile count (n), the tile width, the gap and the panel
   padding, with no layout read, and set the name's leading padding to match. Exact for a centred dock in either text direction. */
function placeShelf(n) {
  var sh = $('shelf'),
    s = TH.shelfDock;
  sh.style.paddingLeft = '';
  sh.style.paddingRight = '';
  if (!s || !s.dock || n < 1) return;
  var W = n * s.w + (n - 1) * s.gap + 2 * s.pad,
    left;
  if (s.align === 'left') left = s.x;
  else if (s.align === 'right') left = 1920 - s.x - W;
  else left = Math.round((1920 - W) / 2);
  left = Math.max(0, left);
  if (document.documentElement.getAttribute('dir') === 'rtl') sh.style.paddingRight = Math.max(0, 1920 - left - W) + 'px';
  else sh.style.paddingLeft = left + 'px';
}

/* the row of Continue watching cards that stands in the strip above the dock (TH.strip), or -1 */
function stripAt() {
  return TH.strip && rows[2] && rows[2][0] && rows[2][0]._a && rows[2][0]._a.watch ? 2 : -1;
}
function stripRow(i) {
  return i >= 0 && i === stripAt();
}
/* the strip's window: the screen's safe area (96 px each side), with room above and below for the focused card's scale and ring */
var STRIP_W = 1728,
  STRIP_PAD = 18;
/* the cards centred when they fit; otherwise the track slides so the focused card stands in the middle (not past either end), the
   edges fading where more cards wait. Only transform moves. */
function stripScroll() {
  var strip = $('wstrip'),
    track = strip && strip.firstChild;
  if (!track || !track.children.length) return;
  var cards = track.children,
    last = cards[cards.length - 1],
    tw = last.offsetLeft + last.offsetWidth,
    x = 0;
  if (tw <= STRIP_W) x = Math.round((STRIP_W - tw) / 2);
  else {
    var f = stripRow(r) ? rows[r][c] : null,
      mid = f ? f.offsetLeft + f.offsetWidth / 2 : 0;
    x = -Math.max(0, Math.min(tw - STRIP_W, Math.round(mid - STRIP_W / 2)));
  }
  if (track._x !== x) {
    track._x = x;
    track.style.transform = 'translateX(' + x + 'px)';
    rowXs = null; /* the cards moved: read their centres again for Up and Down */
  }
  strip.classList.toggle('ml', x < 0);
  strip.classList.toggle('mr', tw + x > STRIP_W);
}
function setFocus(nr, nc, first) {
  var old = rows[r] && rows[r][c];
  if (old) old.classList.remove('f');
  r = nr;
  c = Math.min(nc, rows[r].length - 1);
  var e = rows[r][c];
  e.classList.add('f');
  if (TH.strip) stripScroll();
  var a = e._a,
    nm = a ? a.title : e._o ? barLabel(e._o) : '';
  showName(nm);
  WATCH.focused(e);
  decorate(e, first);
  /* a dock app's Continue watching row (watch.js) is the grid's first row: while it is open the view goes as far as it would for
     that row, so it shows (in a theme that keeps the grid under the dock, it would stay out of sight) */
  var peek = !TH.strip && r === 1 && rows[2] && rows[2][0] && rows[2][0]._a && rows[2][0]._a.watch,
    rr = peek ? 2 : TH.strip && stripRow(r) ? 1 : r;
  if (TH.hdr) document.body.classList.toggle('ing', rr >= 2);
  if (first) glowNow(e);
  else glowSoon(e);
  var sh = 0;
  if (TH.push) {
    /* the grid sits under the dock: focusing it scrolls everything up (the dock stops at its 'up' position) and the grid fades in */
    document.body.classList.toggle('grid-open', rr >= 2);
    var ps = 0;
    if (rr >= 2) {
      var bot = TH.push.gridTop - TH.push.up + (rr - 2) * (TH.tileH + TH.gapY) + TH.tileH + TH.capH,
        ex = Math.max(0, bot - (1080 - 60));
      ps = -(TH.push.up + ex);
    }
    $('scroll').style.transform = ps ? 'translateY(' + ps + 'px)' : '';
    $('grid').style.transform = '';
    return;
  }
  if (TH.overlay) {
    /* the grid is an overlay above the dock: it opens when the focus goes down into it and scrolls on its own */
    document.body.classList.toggle('grid-open', rr >= 2);
    var gs = 0;
    if (rr >= 2) gs = Math.min(0, TH.overlayH - ((rr - 2) * (TH.tileH + TH.gapY) + TH.tileH + TH.capH + 24));
    $('grid').style.transform = gs ? 'translateY(' + gs + 'px)' : '';
    $('scroll').style.transform = '';
    return;
  }
  $('grid').style.transform = '';
  if (rr >= 2) {
    var gr = rows.length - 2,
      gt = TH.gt;
    sh = Math.min(
      0,
      Math.max(50 - (gt + (rr - 2) * (TH.tileH + TH.gapY)), TH.viewH - 54 - TH.capH - (gt + gr * TH.tileH + (gr - 1) * TH.gapY))
    );
  } /* row height + gap from the theme: no layout reads */
  $('scroll').style.transform = sh ? 'translateY(' + sh + 'px)' : '';
}
function mapCol(from, to, col) {
  return from > 1 ? Math.round((col * (to - 1)) / (from - 1)) : 0;
}
function posOf(e) {
  for (var i = 0; i < rows.length; i++) {
    var j = rows[i].indexOf(e);
    if (j >= 0) return [i, j];
  }
  return null;
}

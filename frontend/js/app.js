/* GES et agriculture - Côte d'Ivoire 2000-2024
   Navigateur : interface, calculs légers (N2O, CH4 selon scénario, agrégats) et affichage.
   Les calculs Earth Engine sont faits par main.py (adresses /api/...). */
(function () {
'use strict';

var CFG = null;
var MAXPAR = 2;                                   // calculs serveur simultanés
var COL = {ch4: '#f97316', n2o: '#2563eb', co2: '#7e22ce'};
var $ = function (id) { return document.getElementById(id); };

// ---------------------------------------------------------------- outils
function num(v, n) { return Number(v).toFixed(n).replace('.', ','); }
function fmt(v) {
  if (v === null || v === undefined || isNaN(v)) { return 'N/D'; }
  return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
}
function fmt1(v) { return (v === null || v === undefined || isNaN(v)) ? 'N/D' : num(v, 1); }
function pct(v) { return num(v * 100, 1) + ' %'; }
function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]; }); }
function P(txt, cls) { return '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + txt + '</p>'; }
function B(txt) { return '<b>' + txt + '</b>'; }

function linfit(xs, ys) {
  var n = xs.length, sx = 0, sy = 0, sxx = 0, sxy = 0, i;
  for (i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; }
  var den = n * sxx - sx * sx, b = den !== 0 ? (n * sxy - sx * sy) / den : 0, a = (sy - b * sx) / n;
  return {a: a, b: b};
}

// ---------------------------------------------------------------- état
var S = {region: 'national', dept: '', sp: '', level: 0, name: '', isNat: true};
var D = {}, cache = {}, cacheZ = {}, fitObj = null, IRR_OK = true;
var jobs = [], running = 0, doneCount = 0, failed = [], queued = {}, queuedNat = {}, gen = 0;
var retries = {}, pendingRetry = 0;
var rankingExportRows = [];
var contextDataRequested = false;

var VIEW_LABELS = {
  overview: "Vue d'ensemble",
  map: "Émissions des GES",
  vulnerability: "Indicateurs agroclimatiques",
  analysis: "Analyses & classement",
  methods: "Méthodologie",
  about: "À propos & sources"
};
function switchView(name) {
  if (!VIEW_LABELS[name]) { return; }
  Object.keys(VIEW_LABELS).forEach(function (key) {
    var view = $('view-' + key), link = document.querySelector('[data-view-link="' + key + '"].nav-link');
    view.hidden = key !== name;
    view.classList.toggle('active', key === name);
    if (link) {
      link.classList.toggle('active', key === name);
      if (key === name) { link.setAttribute('aria-current', 'page'); }
      else { link.removeAttribute('aria-current'); }
    }
  });
  $('pageCrumb').textContent = VIEW_LABELS[name];
  $('sidebar').classList.remove('open');
  $('btnPanel').setAttribute('aria-expanded', 'false');
  $('btnPanel').setAttribute('aria-label', 'Ouvrir le menu');
  if (name === 'map') {
    window.setTimeout(function () {
      if (map) {
        map.invalidateSize({pan: false});
        if (limiteLayer) { map.fitBounds(limiteLayer.getBounds(), {padding: [18, 18], maxZoom: 16}); }
      }
    }, 80);
  }
  if (name === 'vulnerability' && vulnMap) {
    window.setTimeout(function () { vulnMap.invalidateSize({pan: false}); }, 80);
  }
  if (name === 'vulnerability') { loadContextData(); }
}

function csvCell(value) {
  var s = value === null || value === undefined ? '' : String(value);
  return '"' + s.replace(/"/g, '""') + '"';
}
function downloadCSV(filename, rows) {
  var content = '\ufeff' + rows.map(function (row) { return row.map(csvCell).join(';'); }).join('\r\n');
  var blob = new Blob([content], {type: 'text/csv;charset=utf-8'});
  var url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename; document.body.appendChild(link);
  link.click(); link.remove(); URL.revokeObjectURL(url);
}
function exportSummary() {
  var period = getPeriod();
  if (!period.ok) { return; }
  var rows = [['Territoire', 'Année', 'CH4 (t)', 'N2O (t)', 'CO2 (t)', 'Total (t CO2e)', 'Statut']];
  var y, ch4, n2o, co2, total, status, d;
  for (y = period.a; y <= period.b; y++) {
    ch4 = ch4Of(y); n2o = n2oResult(y); d = D[y];
    co2 = d.co2 === null ? 0 : d.co2;
    total = ch4.total * CFG.GWP_CH4 + (n2o ? n2o.co2e : 0) + co2;
    status = (ch4.rizMiss || ch4.feuxMiss || !n2o || d.co2 === null) ? 'Partiel ou en cours' : 'Estimé';
    rows.push([S.name, y, ch4.total, n2o ? n2o.total : '', co2, total, status]);
  }
  downloadCSV('indicateurs-climat-agriculture-' + period.a + '-' + period.b + '.csv', rows);
}
function exportRanking() {
  if (!rankingExportRows.length) { return; }
  var rows = [['Rang', 'Unité administrative', 'CH4 riz (t CO2e)', 'CH4 feux (t CO2e)', 'N2O (t CO2e)', 'CO2 (t CO2e)', 'Total (t CO2e)', 'Intensité (t CO2e/km²)']];
  rankingExportRows.forEach(function (r, index) {
    rows.push([index + 1, r.nom, r.e.riz, r.e.feux, r.e.n2o, r.e.co2, r.total, r.intens]);
  });
  downloadCSV('classement-climatique-' + $('selFin').value + '.csv', rows);
}

function initD() {
  for (var y = CFG.Y0; y <= CFG.Y1; y++) {
    D[y] = {co2: null, defHa: null, bio: null, carb: null, rizBase: null, rizHa: null, savHa: null, crpHa: null, ppb: null};
  }
}

// ---------------------------------------------------------------- API
function api(path, params) {
  var qs = new URLSearchParams(params || {}).toString();
  return fetch('/api/' + path + '?' + qs).then(function (r) {
    return r.json().catch(function () { return null; }).then(function (j) {
      if (!r.ok) {
        var d = j && j.detail;
        var e = new Error(d ? (typeof d === 'string' ? d : JSON.stringify(d)) : 'Erreur ' + r.status);
        e.status = r.status;
        throw e;
      }
      return j;
    });
  });
}
function zp(extra) {
  var o = {region: S.region, dept: S.dept, sp: S.sp};
  for (var k in extra) { o[k] = extra[k]; }
  return o;
}
function setStatut(t) { $('statut').textContent = t; }

// ---------------------------------------------------------------- N2O et CH4 (calculs légers)
function irrReady() {
  if (!IRR_OK) { return true; }
  for (var y = CFG.IRR_Y0; y <= CFG.IRR_Y1; y++) {
    if (cache[y] === undefined || cache[y].crop_wet === undefined) { return false; }
  }
  return true;
}
function deltaObs(c) { return (c.crop > 0 && c.crop_wet !== undefined) ? (c.crop_wet - c.crop_rain) / c.crop : 0; }
function ensureFit() {
  if (fitObj !== null || !IRR_OK || !irrReady()) { return; }
  var xs = [], ds = [];
  for (var y = CFG.IRR_Y0; y <= CFG.IRR_Y1; y++) { xs.push(y); ds.push(deltaObs(cache[y])); }
  fitObj = linfit(xs, ds);
}
function n2oOf(N, fracWet) {
  var direct = N * CFG.EF1 * CFG.TO_N2O;
  var volat = N * CFG.FRAC_GASF * CFG.EF4 * CFG.TO_N2O;
  var leach = N * fracWet * CFG.FRAC_LEACH * CFG.EF5 * CFG.TO_N2O;
  return {direct: direct, volat: volat, leach: leach, total: direct + volat + leach};
}
function n2oResult(y, forceNat) {
  var cn = cache[y];
  if (cn === undefined) { return null; }
  var c = cn, share = 1;
  if (!S.isNat && !forceNat) {
    c = cacheZ[y];
    if (c === undefined) { return null; }
    share = cn.crop > 0 ? c.crop / cn.crop : 0;
  }
  ensureFit();
  var fracRain = c.crop > 0 ? c.crop_rain / c.crop : 0, delta, status;
  if (!IRR_OK) { delta = 0; status = 'non prise en compte'; }
  else if (y >= CFG.IRR_Y0 && y <= CFG.IRR_Y1) { delta = deltaObs(c); status = 'observée'; }
  else if (fitObj !== null) { delta = Math.max(0, fitObj.a + fitObj.b * y); status = 'projetée'; }
  else { delta = 0; status = 'provisoire (tendance en cours de calcul)'; }
  var fracWet = Math.min(1, fracRain + delta);
  var N = CFG.N_FAO[y] * share;
  var base = n2oOf(N, fracWet), noIrr = n2oOf(N, fracRain);
  return {annee: y, N: N, crop: c.crop, fracRain: fracRain, delta: delta, fracWet: fracWet, status: status,
    direct: base.direct, volat: base.volat, leach: base.leach, total: base.total,
    co2e: base.total * CFG.GWP_N2O, effetIrr: base.total - noIrr.total};
}
function ch4Of(y) {
  var scen = $('selScen').value, elevT = 0;
  if (S.isNat) {
    var el = CFG.ELEVAGE[y];
    elevT = scen === 'T2prov' ? (el.ent_T2 + el.fum_T2) : (el.ent_T1 + el.fum_T1);
  }
  var d = D[y];
  var rizMiss = (y < CFG.RIZ_Y0 || d.rizBase === null);
  var rizT = rizMiss ? 0 : d.rizBase * CFG.SCEN[scen].EFC;
  var feuxMiss = (y < CFG.FIRE_Y0 || d.savHa === null), F = CFG.FEUX;
  var feuxT = feuxMiss ? 0 :
    d.savHa * F.savane.MB * F.savane.Cf * F.savane.EF_CH4 / 1000 + d.crpHa * F.cultures.MB * F.cultures.Cf * F.cultures.EF_CH4 / 1000;
  var feuxOn = $('chkFeux').checked, feux = feuxOn ? feuxT : 0;
  return {elev: elevT, riz: rizT, feux: feux, total: elevT + rizT + feux,
    rizMiss: rizMiss, feuxMiss: feuxOn && feuxMiss, elevMiss: !S.isNat};
}

// ---------------------------------------------------------------- file d'attente des calculs serveur
function remaining() { return jobs.length + running + pendingRetry; }
function retryJob(mk, y, err, label, g) {
  var key = label + y;
  retries[key] = (retries[key] || 0) + 1;
  if (err.status !== 429 || retries[key] > 5) { return false; }
  var delay = 10 * retries[key];
  pendingRetry++;
  setStatut('Limite de requêtes Earth Engine atteinte : nouvelle tentative (' + label + ' ' + y + ') dans ' + delay + ' s.');
  setTimeout(function () {
    pendingRetry--;
    if (g === undefined || g === gen) { jobs.push(mk(y)); }
    pump();
  }, delay * 1000);
  return true;
}
function add(job) {
  var Q = job.t === 'crop' ? queuedNat : queued, key = job.t + job.y;
  if (!Q[key]) { Q[key] = true; jobs.push(job); }
}
function prioritize(y) {
  var front = jobs.filter(function (j) { return j.y === y; }), rest = jobs.filter(function (j) { return j.y !== y; });
  jobs = front.concat(rest);
}
function pump() {
  while (running < MAXPAR && (mapJobs.length > 0 || jobs.length > 0)) {
    if (mapJobs.length > 0) {
      var mapJob = mapJobs.shift();
      if (!mapJob.isCurrent()) { continue; }
      running++;
      (function (job) {
        job.run(function () { running--; pump(); });
      })(mapJob);
    } else {
      running++;
      (function (job) {
        job.run(function () { running--; doneCount++; onJobDone(job); pump(); });
      })(jobs.shift());
    }
  }
}
function mkJob(t, endpoint, label, onOk, nat) {
  function mk(y) {
    var g = gen, params = nat ? {annee: y, region: 'national'} : zp({annee: y});
    return {t: t, y: y, g: nat ? undefined : g, run: function (done) {
      api(endpoint, params).then(function (r) {
        if (!nat && g !== gen) { return; }
        onOk(y, r);
      }).catch(function (err) {
        if (!nat && g !== gen) { return; }
        if (!retryJob(mk, y, err, label, nat ? undefined : g)) { failed.push(label + ' ' + y + ' (' + err.message + ')'); }
      }).then(done);
    }};
  }
  return mk;
}
var jobCrop = mkJob('crop', 'cultures', 'N2O/cultures', function (y, r) {
  if (!r.irr_ok && IRR_OK) { IRR_OK = false; setStatut("Carte d'irrigation inaccessible : calcul N2O poursuivi sans irrigation."); }
  cache[y] = r.valeurs;
}, true);
var jobCropZ = mkJob('cropz', 'cultures', 'N2O/cultures zone', function (y, r) { cacheZ[y] = r.valeurs; }, false);
var jobCO2 = mkJob('co2', 'co2', 'CO2', function (y, r) {
  var v = r.valeurs; D[y].co2 = v.co2; D[y].defHa = v.ha; D[y].bio = v.bio; D[y].carb = v.carb;
}, false);
var jobRiz = mkJob('riz', 'riz', 'riz', function (y, r) { D[y].rizHa = r.valeurs.riz_ha; D[y].rizBase = r.valeurs.riz_t; }, false);
var jobFeux = mkJob('feux', 'feux', 'feux', function (y, r) { D[y].savHa = r.valeurs.sav_ha; D[y].crpHa = r.valeurs.crp_ha; }, false);
var jobAtmo = mkJob('atmo', 'atmo', 'atmo', function (y, r) {
  var v = r.valeurs && r.valeurs.ch4_atmo_ppb;
  if (v !== null && v !== undefined) { D[y].ppb = Number(v); }
}, false);

function addYear(y) {
  add(jobCrop(y));
  if (!S.isNat) { add(jobCropZ(y)); }
  if (y >= 2001) { add(jobCO2(y)); }
  if (y >= CFG.RIZ_Y0) { add(jobRiz(y)); }
  if (y >= CFG.FIRE_Y0) { add(jobFeux(y)); }
  if (y >= CFG.S5P_Y0) { add(jobAtmo(y)); }
}
function enqueueAll() {
  var k;
  addYear(CFG.Y1);
  for (k = CFG.IRR_Y1; k >= CFG.IRR_Y0; k--) { add(jobCrop(k)); }
  add(jobCrop(CFG.Y0));
  for (k = CFG.Y1 - 1; k >= CFG.Y0; k--) { addYear(k); }
}
function resetCompute() {
  gen++;
  jobs = jobs.filter(function (j) { return j.t === 'crop'; });
  queued = {}; failed = []; cacheZ = {}; doneCount = 0;
  initD();
}
function onJobDone(job) {
  if (job.g !== undefined && job.g !== gen) { return; }
  var p = getPeriod(), hadFit = fitObj !== null;
  ensureFit();
  var rest = remaining();
  setStatut(rest > 0 ? S.name + ' : calcul en cours, ' + rest + ' tâche(s) restante(s). Les valeurs se complètent au fur et à mesure.'
    : (failed.length ? 'Terminé avec erreurs : ' + failed.join(' ; ') : 'Calculs terminés : ' + S.name + '.'));
  $('btnRank').disabled = false;
  updateStats(p);
  if (doneCount % 6 === 0 || rest === 0) { updateCharts(p); }
  var cropJob = job.t === 'crop' || job.t === 'cropz';
  if (p.ok && ((cropJob && job.y === p.b) || (!hadFit && fitObj !== null))) { updateMap(p); }
}

// ---------------------------------------------------------------- période et agrégats
function getPeriod() {
  var mode = $('selMode').value, fin = parseInt($('selFin').value, 10), deb = parseInt($('selDeb').value, 10);
  if (mode === 'single') { return {a: fin, b: fin, mode: mode, ok: true}; }
  return {a: deb, b: fin, mode: mode, ok: deb <= fin};
}
function agg(a, b) {
  var A = {n: 0, ch4t: 0, elev: 0, riz: 0, feux: 0, n2ot: 0, direct: 0, volat: 0, leach: 0, irrEff: 0,
    co2t: 0, defHa: 0, bio: 0, carb: 0, rizMiss: 0, feuxMiss: 0, elevMiss: 0, n2oMiss: 0, n2oProv: 0, co2Miss: 0};
  for (var y = a; y <= b; y++) {
    var c = ch4Of(y), n = n2oResult(y), d = D[y];
    A.n++; A.ch4t += c.total; A.elev += c.elev; A.riz += c.riz; A.feux += c.feux;
    if (c.rizMiss) { A.rizMiss++; } if (c.feuxMiss) { A.feuxMiss++; } if (c.elevMiss) { A.elevMiss++; }
    if (n === null) { A.n2oMiss++; }
    else {
      A.n2ot += n.total; A.direct += n.direct; A.volat += n.volat; A.leach += n.leach; A.irrEff += n.effetIrr;
      if (n.status.indexOf('provisoire') === 0) { A.n2oProv++; }
    }
    if (d.co2 === null) { A.co2Miss++; } else { A.co2t += d.co2; A.defHa += d.defHa; A.bio += d.bio; A.carb += d.carb; }
  }
  A.ch4e = A.ch4t * CFG.GWP_CH4; A.n2oe = A.n2ot * CFG.GWP_N2O; A.totalE = A.ch4e + A.n2oe + A.co2t;
  return A;
}

// ---------------------------------------------------------------- statistiques
function statut(manques) {
  return P('Statut : ' + (manques.length ? 'PARTIEL (' + manques.join(' ; ') + ')' : 'COMPLET'), manques.length ? 'part' : 'ok');
}
function updateStats(p) {
  var bCH4 = $('boxCH4'), bN2O = $('boxN2O'), bCO2 = $('boxCO2'), bTot = $('boxTot');
  if (!p.ok) {
    bCH4.innerHTML = P('La date de début doit être inférieure ou égale à la date de fin.', 'err');
    bN2O.innerHTML = bCO2.innerHTML = bTot.innerHTML = ''; $('boxDiag').innerHTML = '';
    $('detailCH4').innerHTML = $('detailN2O').innerHTML = $('detailCO2').innerHTML = '';
    return;
  }
  var A = agg(p.a, p.b), yb = p.b, d = D[yb];
  var titre = esc(S.name) + ' | ' + (p.mode === 'single' ? 'Année ' + yb : 'Cumul ' + p.a + ' → ' + yb + ' (' + A.n + ' années)');
  var h = '<h3 style="color:' + COL.ch4 + '">CH4 : méthane</h3>' + P(B(titre));
  h += P(B('Total : ' + fmt(A.ch4t) + ' t CH4 = ' + fmt(A.ch4e) + ' t CO2e'));
  h += P('• Élevage (' + $('selScen').value + ') : ' + (S.isNat ? fmt(A.elev) + ' t CH4' : 'non ventilé par zone (disponible au niveau national)'));
  h += P('• Riz inondé 10 m : ' + fmt(A.riz) + ' t CH4' + (d.rizHa !== null ? ' (' + fmt(d.rizHa) + ' ha en ' + yb + ')' : ''));
  h += P('• Feux 10 m (' + ($('chkFeux').checked ? 'comptés' : 'exclus') + ') : ' + fmt(A.feux) + ' t CH4' +
    (d.savHa !== null ? ' (savane ' + fmt(d.savHa) + ' ha, cultures ' + fmt(d.crpHa) + ' ha en ' + yb + ')' : ''));
  if (d.ppb !== null && d.ppb > 0) {
    var an = d.ppb - CFG.FOND_ATMO_REF_PPB;
    h += P('• Atmosphère Sentinel-5P ' + yb + ' : ' + num(d.ppb, 1) + ' ppb (' + (an >= 0 ? '+' : '') + num(an, 1) + ' ppb vs fond ' + CFG.FOND_ATMO_REF_PPB + ')');
  } else { h += P('• Atmosphère Sentinel-5P ' + yb + ' : indisponible (disponible dès ' + CFG.S5P_Y0 + ')'); }
  var m = [];
  if (A.rizMiss > 0) { m.push('riz manquant pour ' + A.rizMiss + ' année(s)'); }
  if (A.elevMiss > 0) { m.push('élevage non ventilé par zone'); }
  if (A.feuxMiss > 0) { m.push('feux manquants pour ' + A.feuxMiss + ' année(s)'); }
  $('detailCH4').innerHTML = h + statut(m);
  bCH4.innerHTML = '<div class="kpi-value">' + fmt(A.ch4t) + '</div><div class="kpi-unit">t CH4</div>' +
    P(fmt(A.ch4e) + ' t CO2e', 'metric-secondary') + statut(m);

  h = '<h3 style="color:' + COL.n2o + '">N2O : protoxyde d\'azote</h3>' + P(B(titre));
  h += P(B('Total : ' + fmt(A.n2ot) + ' t N2O = ' + fmt(A.n2oe) + ' t CO2e'));
  h += P('Direct ' + fmt(A.direct) + ' t | Volatilisation ' + fmt(A.volat) + ' t | Lessivage ' + fmt(A.leach) + ' t');
  h += P('Effet de l\'irrigation : +' + fmt1(A.irrEff) + ' t N2O');
  var o = n2oResult(yb);
  if (o !== null) {
    h += P('Intensité moyenne ' + yb + ' : ' + num(o.total * 1000 / o.crop, 3) + ' kg N2O/ha cultivé');
    h += P('Part des cultures lessivables : ' + pct(o.fracWet) + ' (pluie seule : ' + pct(o.fracRain) + ')');
    h += P('Irrigation : ' + o.status + (IRR_OK ? ' (+' + pct(o.delta) + ' hors zone pluvieuse)' : ''));
    h += P('Surface cultivée MODIS : ' + fmt(o.crop) + ' ha | Donnée FAOSTAT : ' + CFG.FLAG[yb], 'aide');
  }
  m = [];
  if (A.n2oMiss > 0) { m.push('calcul en cours pour ' + A.n2oMiss + ' année(s)'); }
  if (A.n2oProv > 0) { m.push('irrigation provisoire'); }
  if (!S.isNat) { m.push('estimé au prorata des surfaces cultivées de la zone'); }
  $('detailN2O').innerHTML = h + statut(m);
  bN2O.innerHTML = '<div class="kpi-value">' + fmt(A.n2ot) + '</div><div class="kpi-unit">t N2O</div>' +
    P(fmt(A.n2oe) + ' t CO2e', 'metric-secondary') + statut(m);

  h = '<h3 style="color:' + COL.co2 + '">CO2 : dioxyde de carbone (déforestation)</h3>' + P(B(titre));
  h += P(B('CO2 potentiel : ' + fmt(A.co2t) + ' t CO2'));
  h += P('Surface déforestée : ' + fmt(A.defHa) + ' ha');
  h += P('Biomasse perdue : ' + fmt(A.bio) + ' t | Carbone perdu : ' + fmt(A.carb) + ' t');
  m = [];
  if (A.co2Miss > 0) { m.push('CO2 indisponible pour ' + A.co2Miss + ' année(s) (Hansen dès 2001)'); }
  $('detailCO2').innerHTML = h + statut(m);
  bCO2.innerHTML = '<div class="kpi-value">' + fmt(A.co2t) + '</div><div class="kpi-unit">t CO2</div>' +
    P(fmt(A.defHa) + ' ha déforestés', 'metric-secondary') + statut(m);

  h = '<h3>Bilan comparé des trois gaz</h3>' + P(B('Total : ' + fmt(A.totalE) + ' t CO2e'));
  if (A.totalE > 0) { h += P('Parts : CH4 ' + pct(A.ch4e / A.totalE) + ' | N2O ' + pct(A.n2oe / A.totalE) + ' | CO2 ' + pct(A.co2t / A.totalE)); }
  bTot.innerHTML = '<div class="kpi-value">' + fmt(A.totalE) + '</div><div class="kpi-unit">t CO2e</div>' +
    (A.totalE > 0 ? P('CH4 ' + pct(A.ch4e / A.totalE) + ' · N2O ' + pct(A.n2oe / A.totalE) + ' · CO2 ' + pct(A.co2t / A.totalE), 'metric-secondary') : '');
  updateDiagnostic(A, p);
}

// ---------------------------------------------------------------- graphiques (Chart.js)
var charts = [];
function clearCharts() { charts.forEach(function (c) { c.destroy(); }); charts = []; $('charts').innerHTML = ''; }
function range(p) { return p.mode === 'cumul' ? {from: p.a, to: p.b} : {from: CFG.Y0, to: CFG.Y1}; }
function selectYear(y) { $('selMode').value = 'single'; $('selFin').value = String(y); refreshAll(); }

/** type : 'bar' | 'line' ; series : [{label, data, color, type?, dash?}] */
function mkChart(titre, labels, series, o) {
  o = o || {};
  var wrap = document.createElement('div');
  wrap.className = 'graphe' + (o.haut ? ' haut' : '');
  var cv = document.createElement('canvas');
  wrap.appendChild(cv); $('charts').appendChild(wrap);
  var line = o.type === 'line';
  var ds = series.map(function (s) {
    var isLine = (s.type || o.type) === 'line';
    return {label: s.label, data: s.data, type: s.type, borderColor: s.color, backgroundColor: s.color,
      borderWidth: isLine ? 1.5 : 0, pointRadius: isLine ? 2 : 0, tension: 0, spanGaps: true,
      borderDash: s.dash || [], fill: false};
  });
  var fmtTick = function (v) { return Number(v).toLocaleString('fr-FR'); };
  var opts = {
    responsive: true, maintainAspectRatio: false, indexAxis: o.horizontal ? 'y' : 'x',
    plugins: {
      title: {display: true, text: titre, font: {size: 14}},
      legend: {display: series.length > 1, position: 'bottom'},
      tooltip: {callbacks: {label: function (c) {
        var v = o.horizontal ? c.parsed.x : c.parsed.y;
        return c.dataset.label + ' : ' + (v === null || v === undefined ? 'N/D' : Number(v).toLocaleString('fr-FR', {maximumFractionDigits: 2}));
      }}}
    },
    scales: {
      x: {stacked: !!o.stacked, title: {display: !!o.xTitle, text: o.xTitle || ''},
        ticks: o.horizontal ? {callback: fmtTick} : {maxRotation: 60}},
      y: {stacked: !!o.stacked, type: o.log ? 'logarithmic' : 'linear', beginAtZero: !o.log,
        title: {display: !!o.yTitle, text: o.yTitle || ''}, ticks: o.horizontal ? {} : {callback: fmtTick}}
    }
  };
  if (o.clickable) {
    opts.onClick = function (e, els) { if (els.length) { selectYear(parseInt(labels[els[0].index], 10)); } };
  }
  charts.push(new Chart(cv, {type: line ? 'line' : 'bar', data: {labels: labels, datasets: ds}, options: opts}));
}
function yearsOf(r) { var L = []; for (var y = r.from; y <= r.to; y++) { L.push(String(y)); } return L; }

function chartsCH4(p) {
  var r = range(p), L = yearsOf(r), el = [], riz = [], feux = [], cum = [], at = [], atL = [], cu = 0, y;
  for (y = r.from; y <= r.to; y++) {
    var c = ch4Of(y);
    el.push(c.elev); riz.push(c.riz); feux.push(c.feux); cu += c.total; cum.push(cu);
    if (y >= CFG.S5P_Y0) { at.push(D[y].ppb); atL.push(String(y)); }
  }
  var S3 = [{label: 'Élevage', data: el, color: '#14532d'}, {label: 'Riz inondé', data: riz, color: '#1b9e77'}, {label: 'Feux', data: feux, color: '#d97706'}];
  mkChart('CH4 annuel par source, en bandes (t CH4)', L, S3, {stacked: true, clickable: true, yTitle: 't CH4'});
  mkChart('CH4 annuel par source, en courbes (t CH4)', L, S3, {type: 'line', yTitle: 't CH4'});
  mkChart('CH4 cumulé depuis ' + r.from + ' (t CH4)', L, [{label: 'CH4 cumulé (t)', data: cum, color: COL.ch4}], {type: 'line', yTitle: 't CH4 cumulées'});
  if (at.length) { mkChart('Colonne atmosphérique CH4 Sentinel-5P (ppb)', atL, [{label: 'ppb', data: at, color: '#7e22ce'}], {type: 'line', yTitle: 'ppb'}); }
}
function chartsN2O(p) {
  var r = range(p), L = yearsOf(r), dir = [], vol = [], lea = [], tot = [], cum = [], cu = 0, y, o;
  for (y = r.from; y <= r.to; y++) {
    o = n2oResult(y);
    dir.push(o ? o.direct : null); vol.push(o ? o.volat : null); lea.push(o ? o.leach : null); tot.push(o ? o.total : null);
    if (o) { cu += o.total; } cum.push(cu);
  }
  mkChart('N2O annuel par voie, en bandes (t N2O)', L, [{label: 'Direct', data: dir, color: '#800026'}, {label: 'Volatilisation', data: vol, color: '#fd8d3c'}, {label: 'Lessivage', data: lea, color: '#fed976'}], {stacked: true, clickable: true, yTitle: 't N2O'});
  mkChart('N2O total annuel, en courbe (t N2O)', L, [{label: 'N2O total (t)', data: tot, color: COL.n2o}], {type: 'line', yTitle: 't N2O'});
  mkChart('N2O cumulé depuis ' + r.from + ' (t N2O)', L, [{label: 'N2O cumulé (t)', data: cum, color: '#800026'}], {type: 'line', yTitle: 't N2O cumulées'});
  var ready = true;
  for (y = CFG.Y0; y <= CFG.Y1; y++) { if (n2oResult(y) === null) { ready = false; } }
  if (ready && (!IRR_OK || fitObj !== null)) {
    var L5 = [], s5 = [], c5 = [], run = 0;
    for (var q = CFG.Y0; q <= CFG.Y1; q += 5) {
      var pe = Math.min(q + 4, CFG.Y1), sm = 0;
      for (var yk = q; yk <= pe; yk++) { sm += n2oResult(yk).total; }
      run += sm; L5.push(q + '-' + pe); s5.push(sm); c5.push(run);
    }
    mkChart('N2O par période de 5 ans et cumul (t N2O)', L5, [{label: 'N2O de la période', data: s5, color: '#fd8d3c'}, {label: 'N2O cumulé', data: c5, color: '#800026', type: 'line'}], {yTitle: 't N2O'});
    var LA = yearsOf({from: CFG.Y0, to: CFG.Y1}), obs = [], pro = [];
    for (y = CFG.Y0; y <= CFG.Y1; y++) {
      o = n2oResult(y);
      obs.push(o.status === 'observée' ? o.delta * 100 : null); pro.push(o.status === 'projetée' ? o.delta * 100 : null);
    }
    mkChart('Cultures irriguées hors zone pluvieuse (% des cultures)', LA, [{label: 'Observée (carte 2001-2015)', data: obs, color: '#2c7fb8'}, {label: 'Projetée (tendance)', data: pro, color: '#f4a259'}], {stacked: true, yTitle: '% des cultures'});
  }
}
function chartsCO2(p) {
  var r = range(p), L = yearsOf(r), dh = [], dc = [], cum = [], cu = 0;
  for (var y = r.from; y <= r.to; y++) {
    var d = D[y]; dh.push(d.defHa); dc.push(d.co2); if (d.co2 !== null) { cu += d.co2; } cum.push(cu);
  }
  mkChart('Déforestation annuelle, en bandes (ha)', L, [{label: 'Surface déforestée (ha)', data: dh, color: '#800080'}], {clickable: true, yTitle: 'Hectares'});
  mkChart('Émissions potentielles de CO2, en courbe (t CO2)', L, [{label: 'CO2 potentiel (t)', data: dc, color: COL.co2}], {type: 'line', yTitle: 't CO2'});
  mkChart('CO2 cumulé depuis ' + r.from + ' (t CO2)', L, [{label: 'CO2 cumulé (t)', data: cum, color: '#800026'}], {type: 'line', yTitle: 't CO2 cumulées'});
}
function chartsTous(p) {
  var r = range(p), L = yearsOf(r), a = [], b = [], c = [], ca = [], cb = [], cc = [], cu = {ch4: 0, n2o: 0, co2: 0};
  for (var y = r.from; y <= r.to; y++) {
    var ch = ch4Of(y), n = n2oResult(y), d = D[y];
    var ch4e = ch.total * CFG.GWP_CH4, n2oe = n ? n.total * CFG.GWP_N2O : null;
    a.push(ch4e / 1000); b.push(n2oe === null ? null : n2oe / 1000); c.push(d.co2 === null ? null : d.co2 / 1000);
    cu.ch4 += ch4e; cu.n2o += n2oe === null ? 0 : n2oe; cu.co2 += d.co2 === null ? 0 : d.co2;
    ca.push(cu.ch4 / 1000); cb.push(cu.n2o / 1000); cc.push(cu.co2 / 1000);
  }
  var S3 = function (x, y, z) { return [{label: 'CH4', data: x, color: COL.ch4}, {label: 'N2O', data: y, color: COL.n2o}, {label: 'CO2', data: z, color: COL.co2}]; };
  mkChart('Émissions annuelles par gaz, en bandes (kt CO2e)', L, S3(a, b, c), {stacked: true, clickable: true, yTitle: 'kt CO2e'});
  mkChart('Émissions annuelles par gaz, en courbes (kt CO2e, échelle log)', L, S3(a, b, c), {type: 'line', log: true, yTitle: 'kt CO2e (log)'});
  mkChart('Accumulation depuis ' + r.from + ' (kt CO2e)', L, S3(ca, cb, cc), {type: 'line', yTitle: 'kt CO2e cumulés'});
}
function updateCharts(p) {
  clearCharts();
  if (!p.ok) { return; }
  var g = $('selGaz').value;
  if (g === 'tous') { chartsTous(p); } else if (g === 'ch4') { chartsCH4(p); } else if (g === 'n2o') { chartsN2O(p); } else { chartsCO2(p); }
}

// ---------------------------------------------------------------- carte (Leaflet)
var map, ctrl, legendCtl, limiteLayer = null, locCircle = null, records = [], mapToken = 0, limiteToken = 0,
  mapJobs = [], shownSharp = false, pendingCalls = 0;
var vulnMap = null, vulnLayer = null, vulnToken = 0;

function initMap() {
  map = L.map('carte', {center: [7.54, -5.55], zoom: 7});
  var osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© OpenStreetMap'});
  var sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {maxZoom: 19, attribution: 'Esri, Maxar, Earthstar Geographics'});
  sat.addTo(map);
  ctrl = L.control.layers({'Satellite (Esri)': sat, 'Plan (OpenStreetMap)': osm}, {}, {collapsed: window.innerWidth < 760}).addTo(map);
  legendCtl = L.control({position: 'bottomleft'});
  legendCtl.onAdd = function () { var d = L.DomUtil.create('div', 'legende'); L.DomEvent.disableClickPropagation(d); return d; };
  legendCtl.addTo(map);
  var ind = document.createElement('div'); ind.className = 'calcul'; ind.id = 'calcul'; ind.textContent = 'Calcul en cours...';
  $('carteZone').appendChild(ind);
  map.on('overlayadd overlayremove', updateLegend);
  map.on('click', function (e) {
    var g = $('selGaz').value;
    if (g === 'ch4' || g === 'tous') { pointCH4(e.latlng.lng, e.latlng.lat); }
    if (g === 'n2o' || g === 'tous') { analyseLocal(e.latlng.lng, e.latlng.lat); }
  });
  map.on('zoomend', function () {
    var g = $('selGaz').value;
    if ((g === 'n2o' || g === 'tous') && sharpNow() !== shownSharp) { swapN2O(); }
  });
}
function sharpNow() { return $('chkSharp').checked && map.getZoom() >= CFG.ZOOM_10M; }
function busy(delta) {
  pendingCalls += delta;
  $('calcul').style.display = pendingCalls > 0 ? 'block' : 'none';
}
function hex2rgb(h) { return [parseInt(h.substr(0, 2), 16), parseInt(h.substr(2, 2), 16), parseInt(h.substr(4, 2), 16)]; }
function interp(pal, t) {
  var n = pal.length - 1, x = Math.min(n, Math.max(0, t * n)), i = Math.min(n - 1, Math.floor(x)), f = x - i;
  var a = hex2rgb(pal[i]), b = hex2rgb(pal[i + 1]);
  return 'rgb(' + [0, 1, 2].map(function (k) { return Math.round(a[k] + (b[k] - a[k]) * f); }).join(',') + ')';
}
function nombreLeg(v, unite) { return unite === 'année' ? String(Math.round(v)) : (Math.abs(v) >= 100 ? fmt(v) : num(v, Math.abs(v) < 10 && v % 1 ? 1 : 0)); }
function updateLegend() {
  var el = legendCtl.getContainer(), seen = {}, h = '';
  records.forEach(function (r) {
    if (!map.hasLayer(r.layer) || !r.def.legende) { return; }
    var lg = r.def.legende, key = lg.titre;
    if (seen[key]) { return; }
    seen[key] = 1;
    h += '<b>' + esc(lg.titre) + (lg.unite ? ' (' + esc(lg.unite) + ')' : '') + '</b>';
    if (lg.classes) {
      lg.classes.forEach(function (c) { h += '<div class="ligne"><span class="sw" style="background:#' + c.color + '"></span>' + esc(c.label) + '</div>'; });
    } else {
      var n = 5, step = (lg.max - lg.min) / n;
      for (var i = 0; i < n; i++) {
        var lo = lg.min + step * i, hi = lg.min + step * (i + 1);
        h += '<div class="ligne"><span class="sw" style="background:' + interp(lg.palette, (i + 0.5) / n) + '"></span>' +
          nombreLeg(lo, lg.unite) + ' – ' + nombreLeg(hi, lg.unite) + (i === n - 1 && lg.unite !== 'année' ? ' ou plus' : '') + '</div>';
      }
    }
  });
  el.innerHTML = h;
  el.style.display = h ? 'block' : 'none';
}
function clearRecords() {
  records.forEach(function (r) { ctrl.removeLayer(r.layer); if (map.hasLayer(r.layer)) { map.removeLayer(r.layer); } });
  records = [];
}
function addRecord(def, forceHidden) {
  var layer = L.tileLayer(def.url, {opacity: def.opacite, maxZoom: 19});
  var rec = {def: def, layer: layer, gaz: def.gaz};
  records.push(rec);
  ctrl.addOverlay(layer, def.nom);
  if (def.visible && !forceHidden) { layer.addTo(map); }
  if (limiteLayer) { limiteLayer.bringToFront(); }
  return rec;
}
var n2oRecs = {};
function swapN2O() {
  var sharp = sharpNow();
  if (!n2oRecs['500'] || !n2oRecs['10']) { return; }
  var from = n2oRecs[sharp ? '500' : '10'], to = n2oRecs[sharp ? '10' : '500'];
  var was = map.hasLayer(from.layer);
  if (was) { map.removeLayer(from.layer); }
  if (to.layer && was) { to.layer.addTo(map); }
  ctrl.removeLayer(from.layer); ctrl.addOverlay(to.layer, to.def.nom);
  records = records.filter(function (r) { return r !== from; });
  records.push(to);
  shownSharp = sharp;
  if (limiteLayer) { limiteLayer.bringToFront(); }
  updateLegend();
}
function couchesGaz(gaz, p, hide) {
  var q = {gaz: gaz, a: p.a, b: p.b, scen: $('selScen').value, feux: $('chkFeux').checked, atmo: $('chkAtmo').checked,
    feux_carte: $('chkFeuxMap').checked};
  if (gaz === 'n2o') {
    var o = n2oResult(p.b);
    if (o === null) {
      setStatut('Couche N₂O en attente des données agricoles de ' + p.b + '.');
      return Promise.resolve();
    }
    if (!(o.crop > 0)) {
      setStatut('Couche N₂O non affichée : aucune surface agricole MODIS détectée dans cette zone.');
      return Promise.resolve();
    }
    q.kgn = o.N * 1000 / o.crop;
  }
  var token = mapToken;
  mapJobs.push({
    mapToken: token,
    isCurrent: function () { return token === mapToken; },
    run: function (done) {
      busy(1);
      api('couches', zp(q)).then(function (r) {
        if (token !== mapToken) { return; }
        if (gaz === 'n2o') {
          shownSharp = sharpNow(); n2oRecs = {};
          r.couches.forEach(function (d) {
            d.gaz = gaz;
            var isSharp = d.echelle === '10', show = isSharp === shownSharp;
            var layer = L.tileLayer(d.url, {opacity: d.opacite, maxZoom: 19});
            var rec = {def: d, layer: layer, gaz: gaz};
            n2oRecs[d.echelle] = rec;
            if (show) { records.push(rec); ctrl.addOverlay(layer, d.nom); if (!hide) { layer.addTo(map); } }
          });
        } else {
          r.couches.forEach(function (d) { d.gaz = gaz; addRecord(d, hide); });
        }
        updateLegend();
      }).catch(function (err) {
        if (token === mapToken) { setStatut('Carte ' + gaz.toUpperCase() + ' : ' + err.message); }
      }).then(function () {
        busy(-1);
        done();
      });
    }
  });
  pump();
}
function updateMap(p) {
  if (!p.ok || !map) { return; }
  mapToken++;
  mapJobs = mapJobs.filter(function (job) { return !job.mapToken || job.mapToken === mapToken; });
  clearRecords(); n2oRecs = {};
  if (locCircle) { map.removeLayer(locCircle); locCircle = null; }
  var g = $('selGaz').value, eco = (g === 'tous' && $('chkEco').checked);
  if (g === 'co2' || g === 'tous') { couchesGaz('co2', p, false); }
  if (g === 'n2o' || g === 'tous') { couchesGaz('n2o', p, eco); }
  if (g === 'ch4' || g === 'tous') { couchesGaz('ch4', p, eco); }
  updateLegend();
}
function drawLimite() {
  var token = ++limiteToken;
  mapJobs.push({
    isCurrent: function () { return token === limiteToken; },
    run: function (done) {
      api('limite', zp({})).then(function (r) {
        if (token !== limiteToken) { return; }
        if (limiteLayer) { map.removeLayer(limiteLayer); }
        limiteLayer = L.geoJSON(r.geometry, {style: {color: '#facc15', weight: 2, fill: false}}).addTo(map);
        var bounds = limiteLayer.getBounds();
        if (bounds.isValid()) { map.fitBounds(bounds, {padding: [18, 18], maxZoom: 16}); }
      }).catch(function (err) {
        if (token === limiteToken) { setStatut('Contour de la zone : ' + err.message); }
      }).then(done);
    }
  });
  pump();
}

var VULN_COLORS = ['#368b68', '#9cba69', '#e5c34b', '#e88a42', '#bd493d'];
var VULN_CLASS_NAMES = ['Très faible', 'Faible', 'Modérée', 'Élevée', 'Très élevée'];
var VULN_REFERENCE_YEAR = 2024;
var GAS_METRICS = {
  ch4: {label: 'CH₄ (méthane)', massUnit: 't CH₄', intensityUnit: 't CH₄/km²',
    note: 'Riz et feux selon l’option « Inclure les feux »; élevage non ventilé.'},
  n2o: {label: 'N₂O (protoxyde d’azote)', massUnit: 't N₂O', intensityUnit: 't N₂O/km²',
    note: 'Estimation répartie entre les unités au prorata des surfaces cultivées MODIS.'},
  co2: {label: 'CO₂ (déforestation)', massUnit: 't CO₂', intensityUnit: 't CO₂/km²',
    note: 'Émissions brutes potentielles estimées à partir des pertes de couvert forestier.'},
  total: {label: 'Total des gaz à effet de serre', massUnit: 't CO₂e', intensityUnit: 't CO₂e/km²',
    note: 'Total estimé hors CH₄ d’élevage, qui n’est pas ventilé par territoire.'}
};
var VULN_PROXY_METRICS = {
  chaleur: {label: 'Chaleur de surface', unit: '% des composites valides',
    note: 'Part des composites MODIS de 8 jours avec température de surface diurne >35 °C; ce n’est pas une température de l’air. L’année 2000 est partielle.'},
  vegetation: {label: 'Stress végétal (anomalie NDVI)', unit: '% de baisse relative',
    note: 'Baisse du NDVI moyen sur les cultures par rapport à 2001–2020; signal de végétation, pas mesure de rendement ou de pertes.'},
  eau: {label: 'Récurrence historique de l’eau', unit: '% de récurrence moyenne',
    note: 'Récurrence JRC 1984–2021 sur les pixels agricoles; exposition historique, pas détection d’une crue annuelle ni de dommages.'}
};
var VULN_PRECAUTIONS = {
  stress: {label: 'Stress pluviométrique agricole', type: 'Adaptation agricole',
    measures: [
      'Adapter les dates de semis au calendrier local et aux prévisions saisonnières, plutôt qu’à une seule carte annuelle.',
      'Garder le sol couvert (paillage, résidus ou couverts végétaux) pour limiter l’évaporation et l’érosion.',
      'Choisir avec les services agricoles des variétés et des cycles adaptés aux pluies locales.',
      'Réserver l’eau disponible aux stades sensibles des cultures et améliorer son stockage lorsque c’est possible.'
    ],
    limit: 'Le score combine un déficit pluviométrique et la part de surface agricole; il ne mesure pas les pertes de récolte.'},
  chaleur: {label: 'Chaleur de surface', type: 'Adaptation agricole',
    measures: [
      'Vérifier la situation au champ et les prévisions météo avant de modifier les pratiques : la température cartographiée est celle de la surface, pas celle de l’air.',
      'Planifier les semis et les travaux en tenant compte des périodes chaudes et des stades sensibles de la culture.',
      'Maintenir une couverture du sol et développer, si elle convient à la parcelle, l’agroforesterie ou des brise-vent.',
      'Utiliser l’eau de façon économe et la réserver aux stades critiques; demander un conseil local pour les variétés tolérantes à la chaleur.'
    ],
    limit: 'Le seuil de 35 °C porte sur des composites de température de surface de 8 jours; ce n’est pas un seuil agronomique validé pour chaque culture.'},
  vegetation: {label: 'Stress végétal (anomalie du NDVI)', type: 'Adaptation agricole',
    measures: [
      'Faire une visite de terrain avant toute intervention : une baisse du NDVI peut aussi venir de la saison, de la récolte, des ravageurs ou d’autres causes.',
      'Vérifier l’humidité du sol, l’état des plants, les ravageurs et les maladies avec un agent agricole.',
      'Protéger la fertilité et l’humidité du sol par la couverture végétale, la rotation et des apports organiques adaptés.',
      'Ne pas appliquer d’engrais ou de pesticide uniquement sur la base de cette carte; confirmer le besoin au champ.'
    ],
    limit: 'Le NDVI est un signal de végétation par rapport à la moyenne 2001–2020; il ne mesure ni rendement ni pertes agricoles.'},
  eau: {label: 'Récurrence historique de l’eau', type: 'Préparation et gestion de l’eau',
    measures: [
      'Vérifier localement les zones basses et les traces d’eau pendant la saison des pluies avant de choisir une parcelle ou d’y installer des équipements.',
      'Éviter de bloquer les écoulements naturels; entretenir prudemment les drains existants et protéger les zones humides.',
      'Si un risque d’inondation est confirmé localement, protéger les semences et le matériel, prévoir des itinéraires d’évacuation et suivre les alertes officielles.',
      'Choisir le calendrier et les variétés avec les services agricoles selon l’exposition réellement observée.'
    ],
    limit: 'La récurrence JRC est historique (1984–2021); elle ne prédit pas une crue et ne décrit pas ses dommages.'},
  ch4: {label: 'Émissions de CH₄', type: 'Réduction des émissions',
    measures: [
      'Dans les rizières où l’eau peut être maîtrisée, demander un appui technique pour alterner les périodes d’irrigation et d’assèchement.',
      'Éviter le brûlage des résidus et prévenir les feux de brousse; valoriser les résidus selon les pratiques locales.',
      'Suivre séparément les pratiques rizicoles et les feux afin de cibler les actions.'
    ],
    limit: 'Cette couche estime le CH₄ du riz et des feux; elle ne ventile pas le CH₄ de l’élevage.'},
  n2o: {label: 'Émissions de N₂O', type: 'Réduction des émissions',
    measures: [
      'Doser l’azote selon les besoins de la culture et, si possible, les analyses de sol; fractionner les apports.',
      'Éviter les apports juste avant de fortes pluies et respecter les périodes recommandées localement.',
      'Utiliser rotations, légumineuses et couverture du sol lorsque cela convient à la culture.',
      'Ne pas réduire les apports nécessaires sans diagnostic ou conseil d’un technicien agricole.'
    ],
    limit: 'Les émissions sont estimées à partir de données nationales puis réparties entre territoires selon les surfaces cultivées; ce ne sont pas des mesures locales directes.'},
  co2: {label: 'Émissions de CO₂ liées aux pertes forestières', type: 'Préservation des forêts',
    measures: [
      'Éviter l’ouverture de nouvelles parcelles dans les forêts et respecter les limites et règles foncières applicables.',
      'Préserver les forêts restantes, les berges et les zones tampons autour des cours d’eau.',
      'Développer l’agroforesterie et restaurer les parcelles dégradées avec des espèces adaptées au territoire.',
      'Vérifier les pertes cartographiées sur le terrain avant de décider d’une intervention.'
    ],
    limit: 'Le CO₂ est une estimation potentielle liée aux pertes de couvert forestier, pas une mesure de vulnérabilité agricole.'},
  total: {label: 'Total estimé de gaz à effet de serre', type: 'Réduction des émissions',
    measures: [
      'Commencer par identifier la source qui contribue le plus dans le territoire : forêt, riz et feux, ou fertilisation azotée.',
      'Protéger les forêts et développer l’agroforesterie lorsque les pertes forestières dominent.',
      'Améliorer la gestion de l’eau des rizières et prévenir les feux lorsque le CH₄ est important.',
      'Mieux ajuster les apports d’azote aux besoins des cultures lorsque le N₂O est important.'
    ],
    limit: 'Le total est un indicateur d’émissions, pas de vulnérabilité; il exclut le CH₄ de l’élevage non ventilé.'}
};
var lastVulnerabilityReport = null;
function initVulnerabilityMap() {
  vulnMap = L.map('vulnerabilityMap', {center: [7.54, -5.55], zoom: 6});
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    {maxZoom: 18, attribution: '© OpenStreetMap'}).addTo(vulnMap);
  L.control.scale({position: 'bottomleft', imperial: false, metric: true, maxWidth: 120}).addTo(vulnMap);
}
function contextMetricCell(metric) {
  if (!metric) { return '<span class="context-missing">N/D</span>'; }
  return '<span>' + fmt1(metric.valeur_pct) + ' %</span><small>n=' + fmt(metric.n_non_pondere) + '</small>';
}
function contextImpactSummary(event) {
  var impacts = [];
  if (event.affectes > 0) { impacts.push(fmt(event.affectes) + ' personnes affectées'); }
  if (event.morts > 0) { impacts.push(fmt(event.morts) + ' décès'); }
  if (event.blesses > 0) { impacts.push(fmt(event.blesses) + ' blessés'); }
  if (event.sans_abri > 0) { impacts.push(fmt(event.sans_abri) + ' sans-abri'); }
  return impacts.length ? impacts.join(' · ') :
    'Aucun total positif renseigné dans les champs d’impact.';
}
function renderContextData(data) {
  if (!data || !data.nd_gain || !data.dhs || !data.glide ||
      !Array.isArray(data.dhs.regions) || !Array.isArray(data.glide.evenements)) {
    throw new Error('Réponse incomplète des sources complémentaires.');
  }
  var latest = data.nd_gain;
  $('ndGainContext').innerHTML =
    '<div class="context-score">' + num(latest.derniere_valeur, 4) + '</div>' +
    '<p>Score normalisé (0–1) · ' + esc(latest.derniere_annee) + '</p>' +
    '<small>Indicateur national, pas une mesure par région. ND-GAIN définit cette composante comme la disponibilité de ressources sociales pour l’adaptation sectorielle. Source : ND-GAIN Country Index (2026), University of Notre Dame. ' +
    '<a href="https://gain.nd.edu/our-work/country-index/methodology/" target="_blank" rel="noopener noreferrer">Méthodologie et source</a>.</small>';

  var rows = data.dhs.regions.map(function (region) {
    return '<tr><th scope="row">' + esc(region.nom) + '</th>' +
      '<td>' + contextMetricCell(region.electricity_households_pct) + '</td>' +
      '<td>' + contextMetricCell(region.improved_water_households_pct) + '</td>' +
      '<td>' + contextMetricCell(region.women_secondary_education_pct) + '</td></tr>';
  }).join('');
  $('dhsContextTable').innerHTML =
    '<div class="context-table-scroll"><table class="context-dhs-table">' +
    '<thead><tr><th scope="col">Région d’enquête</th>' +
    '<th scope="col">Ménages avec électricité</th>' +
    '<th scope="col">Ménages utilisant une source d’eau améliorée</th>' +
    '<th scope="col">Femmes avec secondaire ou plus</th></tr></thead><tbody>' + rows +
    '</tbody></table></div>' +
    '<p class="context-source">The DHS Program Indicator Data API, The Demographic and Health Surveys (DHS) Program. ICF. Originally funded by the United States Agency for International Development (USAID). Available from ' +
    '<a href="https://api.dhsprogram.com/" target="_blank" rel="noopener noreferrer">api.dhsprogram.com</a>. [Accessed 11-28-2026]. Enquête 2021; fichiers agrégés distribués par ' +
    '<a href="https://data.humdata.org/dataset/dhs-subnational-data-for-cote-d-ivoire" target="_blank" rel="noopener noreferrer">Fiche et fichiers HDX</a>.</p>';

  var events = data.glide.evenements.map(function (event) {
    var narrative = event.recit || 'Aucun récit descriptif fourni.';
    if (narrative.length > 420) { narrative = narrative.slice(0, 417) + '…'; }
    return '<li class="context-event"><div class="context-event-heading"><b>' +
      esc(event.type) + '</b><span>' + esc(event.date) + '</span></div>' +
      '<p><b>Lieu :</b> ' + esc(event.lieu) + '</p>' +
      '<p><b>Impacts rapportés :</b> ' + esc(contextImpactSummary(event)) + '</p>' +
      '<p>' + esc(narrative) + '</p><small>' + esc(event.source || 'Source non indiquée') +
      ' · ' + esc(event.id) + '</small></li>';
  }).join('');
  $('glideEventList').innerHTML = '<ul class="context-event-list">' + events + '</ul>' +
    '<p class="context-source">Source : <a href="https://data.humdata.org/dataset/04e84d44-eafe-4ec4-83c2-ed67d7a0213f" target="_blank" rel="noopener noreferrer">GLIDE · Côte d’Ivoire</a>.</p>';
  $('contextDataContent').hidden = false;
  $('contextDataStatus').hidden = true;
}
function loadContextData() {
  if (contextDataRequested) { return; }
  contextDataRequested = true;
  $('contextDataStatus').hidden = false;
  $('contextDataStatus').textContent = 'Chargement des sources complémentaires…';
  api('donnees_contexte').then(renderContextData).catch(function (error) {
    contextDataRequested = false;
    $('contextDataStatus').textContent =
      'Impossible de charger les sources complémentaires : ' + error.message +
      '. Réessayez en quittant puis en rouvrant cette page.';
  });
}
function vulnerabilityStyle(feature) {
  var c = feature.properties.riskClass;
  return {color: '#fff', weight: 1, opacity: 0.9,
    fillColor: c ? VULN_COLORS[c - 1] : '#a9b2ad', fillOpacity: c ? 0.72 : 0.25};
}
function vulnerabilityLegend(metric, cuts, reference) {
  var fixed = !!reference;
  var unit = metric === 'stress' ? 'score proxy /100' :
    (GAS_METRICS[metric] ? GAS_METRICS[metric].intensityUnit : VULN_PROXY_METRICS[metric].unit);
  var h = '<b>' + (fixed ? 'Catégories nationales · ' : 'Quintiles relatifs · ') + esc(unit) + '</b>';
  h += fixed ?
    '<div>Référence ADM3 ' + esc(reference.annee_reference) + ' · ' +
      esc(reference.unites_valides) + ' unités valides. Seuils statistiques, non officiels.</div>' :
    '<div>Bornes calculées sur les unités affichées.</div>';
  var ranges = [];
  if (cuts && cuts.length === 4) {
    var threshold = function (value) {
      var decimals = fixed ? (Math.abs(value) < 1 ? 4 : 3) :
        (metric === 'stress' ? 1 : (GAS_METRICS[metric] ? (Math.abs(value) < 1 ? 3 : 2) : 1));
      return num(value, decimals);
    };
    ranges = [
      '≤ ' + threshold(cuts[0]),
      '> ' + threshold(cuts[0]) + ' à ≤ ' + threshold(cuts[1]),
      '> ' + threshold(cuts[1]) + ' à ≤ ' + threshold(cuts[2]),
      '> ' + threshold(cuts[2]) + ' à ≤ ' + threshold(cuts[3]),
      '> ' + threshold(cuts[3])
    ];
  }
  for (var i = 0; i < 5; i++) {
    var low = metric === 'stress' ? 'score le plus faible' :
      (GAS_METRICS[metric] ? 'émissions les plus faibles' : 'valeur la plus faible');
    var high = metric === 'stress' ? 'score le plus élevé' :
      (GAS_METRICS[metric] ? 'émissions les plus fortes' : 'valeur la plus élevée');
    var label = fixed ? VULN_CLASS_NAMES[i] :
      ('Quintile ' + (i + 1) + (i === 0 ? ' · ' + low : (i === 4 ? ' · ' + high : '')));
    if (ranges.length) { label += ' · ' + ranges[i]; }
    h += '<div class="ligne"><span class="sw" style="background:' + VULN_COLORS[i] + '"></span>' + esc(label) + '</div>';
  }
  $('vulnLegend').innerHTML = h;
}
function vulnerabilityDescription(metric, year) {
  if (metric === 'stress') {
    $('vulnDescription').textContent = 'Score exploratoire ' + year +
      ' : moyenne du déficit de pluie (par rapport à la normale 2001–2020) et de la part de surface agricole MODIS. Pondération 50/50; catégories selon les seuils nationaux fixes de référence ADM3 ' +
      VULN_REFERENCE_YEAR + '.';
  } else if (GAS_METRICS[metric]) {
    $('vulnDescription').textContent = GAS_METRICS[metric].label + ', ' + year + ' : intensité estimée en ' +
      GAS_METRICS[metric].intensityUnit + ', classée en quintiles relatifs aux unités affichées. Cette couche décrit les émissions, pas la vulnérabilité.';
  } else {
    var note = VULN_PROXY_METRICS[metric].note;
    if (metric === 'chaleur' && year !== 2000) { note = note.replace(' L’année 2000 est partielle.', ''); }
    $('vulnDescription').textContent = VULN_PROXY_METRICS[metric].label + ', ' + year + ' : ' +
      note + ' Catégories selon les seuils nationaux fixes de référence ADM3 ' + VULN_REFERENCE_YEAR + '.';
  }
}
function emissionAmount(row, metric) {
  if (metric === 'ch4') { return (row.q.riz_t || 0) + row.fireT; }
  if (metric === 'n2o') { return row.n2oT; }
  if (metric === 'co2') { return row.q.co2_t || 0; }
  return row.total;
}
function vulnerabilityValueText(metric, properties) {
  if (metric === 'stress') { return num(properties.score, 2) + '/100'; }
  if (GAS_METRICS[metric]) { return num(properties.pressure, 2) + ' ' + GAS_METRICS[metric].intensityUnit; }
  if (metric === 'chaleur') { return num(properties.heatPercent, 2) + ' % de composites chauds'; }
  if (metric === 'vegetation') { return num(properties.vegetationStress, 2) + ' % de baisse NDVI'; }
  return num(properties.waterRecurrence, 2) + ' % de récurrence';
}
function vulnerabilityReportDescription(metric, year) {
  if (metric === 'stress') {
    return 'Score exploratoire combinant le déficit de pluie et la part de surface agricole.';
  }
  if (GAS_METRICS[metric]) {
    return GAS_METRICS[metric].note + ' Il s’agit d’un indicateur d’émissions, pas d’un score de vulnérabilité.';
  }
  var note = VULN_PROXY_METRICS[metric].note;
  if (metric === 'chaleur' && year !== 2000) { note = note.replace(' L’année 2000 est partielle.', ''); }
  return note;
}
function vulnerabilityCategoryText(metric, riskClass) {
  if (GAS_METRICS[metric]) { return 'quintile relatif ' + riskClass + '/5'; }
  return VULN_CLASS_NAMES[riskClass - 1] + ' (catégorie ' + riskClass + '/5)';
}
function vulnerabilityThresholdNote(metric, reference) {
  if (metric === 'stress' || VULN_PROXY_METRICS[metric]) {
    var year = reference ? reference.annee_reference : VULN_REFERENCE_YEAR;
    var count = reference ? reference.unites_valides + ' ADM3 valides' : 'les ADM3 nationales valides';
    return 'Les catégories utilisent les seuils statistiques fixes de la référence nationale ADM3 ' + year +
      ' (' + count + '); ce ne sont pas des seuils officiels de danger.';
  }
  return 'Les quintiles des émissions sont relatifs aux unités affichées et ne constituent pas des classes de vulnérabilité.';
}
function buildVulnerabilityReport(metric, year, level, ranked, calculated, reference) {
  var guidance = VULN_PRECAUTIONS[metric];
  var levelLabels = {adm1: 'Régions', adm2: 'Départements', adm3: 'Sous-préfectures'};
  var top = ranked.slice(0, 5);
  var topLines = top.map(function (feature, index) {
    var p = feature.properties;
    return (index + 1) + '. ' + p.unit_name + ' : ' + vulnerabilityValueText(metric, p) +
      ' (' + vulnerabilityCategoryText(metric, p.riskClass) + ').';
  });
  var lines = [
    'RAPPORT DE PRÉCAUTION — ' + guidance.label,
    'Année : ' + year,
    'Zone : ' + S.name + ' · échelle : ' + levelLabels[level] + '.',
    'Type de mesures : ' + guidance.type + '.',
    '',
    'LECTURE DE L’INDICATEUR',
    vulnerabilityReportDescription(metric, year),
    '',
    'MESURES SIMPLES À ENVISAGER'
  ].concat(guidance.measures.map(function (measure, index) {
    return (index + 1) + '. ' + measure;
  }), [
    '',
    'LIMITES ET PRÉCAUTIONS D’INTERPRÉTATION',
    guidance.limit,
    vulnerabilityThresholdNote(metric, reference) + ' Confirmer les constats sur le terrain avec les services agricoles et les autorités locales.',
    '',
    'UNITÉS AUX VALEURS LES PLUS ÉLEVÉES DANS LA SÉLECTION'
  ], calculated ? (topLines.length ? topLines : ['Aucune unité avec une valeur exploitable.']) :
    ['À compléter après le calcul de la carte.']);
  var html = '<p><b>' + esc(guidance.label) + '</b> · ' + esc(year) + ' · ' +
    esc(S.name) + ' · ' + esc(levelLabels[level]) + '</p>';
  html += '<p><b>Type :</b> ' + esc(guidance.type) + '.</p>';
  html += '<p><b>Lecture :</b> ' + esc(vulnerabilityReportDescription(metric, year)) + '</p>';
  html += '<h3>Mesures simples à envisager</h3><ul>' +
    guidance.measures.map(function (measure) { return '<li>' + esc(measure) + '</li>'; }).join('') + '</ul>';
  html += '<p class="vulnerability-report-note"><b>Limites :</b> ' + esc(guidance.limit) +
    ' ' + esc(vulnerabilityThresholdNote(metric, reference)) +
    ' Confirmer les constats sur le terrain avec les services agricoles et les autorités locales.</p>';
  html += '<h3>Unités aux valeurs les plus élevées dans la sélection</h3>';
  if (!calculated) {
    html += '<p class="vulnerability-report-placeholder">Elles apparaîtront après le calcul de la carte.</p>';
  } else {
    html += '<ol>' + (top.length ? top.map(function (feature) {
      var p = feature.properties;
      return '<li>' + esc(p.unit_name) + ' : ' + esc(vulnerabilityValueText(metric, p)) +
        ' (' + esc(vulnerabilityCategoryText(metric, p.riskClass)) + ')</li>';
    }).join('') : '<li>Aucune unité avec une valeur exploitable.</li>') + '</ol>';
  }
  return {text: lines.join('\n'), html: html, fileName: 'rapport-vulnerabilite-' + metric + '-' + year + '.txt'};
}
function clearVulnerabilityReport(message) {
  lastVulnerabilityReport = null;
  $('btnVulnReportDownload').disabled = true;
  $('vulnReportContent').textContent = message || 'Calculez une carte pour obtenir un rapport adapté à l’indicateur, à l’année et à l’échelle choisis.';
}
function renderVulnerabilityReport(metric, year, level, ranked, calculated, reference) {
  lastVulnerabilityReport = buildVulnerabilityReport(metric, year, level, ranked, calculated, reference);
  $('vulnReportContent').innerHTML = lastVulnerabilityReport.html;
  $('btnVulnReportDownload').disabled = false;
}
function downloadVulnerabilityReport() {
  if (!lastVulnerabilityReport) { return; }
  var blob = new Blob(['\ufeff' + lastVulnerabilityReport.text], {type: 'text/plain;charset=utf-8'});
  var url = window.URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url;
  link.download = lastVulnerabilityReport.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(function () { window.URL.revokeObjectURL(url); }, 1000);
}
function clearVulnerabilityMap() {
  vulnToken++;
  if (vulnLayer && vulnMap) { vulnMap.removeLayer(vulnLayer); vulnLayer = null; }
  $('vulnLegend').textContent = 'Calculez une carte pour afficher les classes.';
  $('boxVuln').textContent = 'Les filtres ont changé. Recalculez la carte.';
  $('btnVulnCalculate').disabled = false;
  var period = getPeriod();
  if (period.ok && S.name && VULN_PRECAUTIONS[$('selVulnMetric').value]) {
    vulnerabilityDescription($('selVulnMetric').value, period.b);
    renderVulnerabilityReport($('selVulnMetric').value, period.b, $('selVulnLevel').value, [], false);
  } else {
    clearVulnerabilityReport();
  }
}
function calculateVulnerability() {
  var period = getPeriod();
  if (!period.ok) { $('boxVuln').textContent = 'Période invalide : vérifiez l’année sélectionnée.'; return; }
  var metric = $('selVulnMetric').value, level = $('selVulnLevel').value, year = period.b;
  if (metric === 'ch4' && year < Math.min(CFG.RIZ_Y0, CFG.FIRE_Y0)) {
    $('boxVuln').innerHTML = P('Les émissions territorialisées de CH₄ (riz et feux) ne sont pas disponibles avant ' +
      Math.min(CFG.RIZ_Y0, CFG.FIRE_Y0) + '. L’élevage n’est pas ventilé par unité.', 'part');
    return;
  }
  if (metric === 'co2' && year < 2001) {
    $('boxVuln').innerHTML = P('Les estimations de CO₂ liées aux pertes forestières commencent en 2001.', 'part');
    return;
  }
  var n2oData = (metric === 'n2o' || metric === 'total') ? n2oResult(year, true) : null;
  var n2oReady = n2oData !== null;
  if (metric === 'n2o' && !n2oReady) {
    $('boxVuln').innerHTML = P('N₂O indisponible : les données agricoles de ' + year + ' sont encore en cours de calcul. Réessayez.', 'part');
    return;
  }
  var needsRanking = metric === 'stress' || !!GAS_METRICS[metric];
  var needsFixedThresholds = metric === 'stress' || !!VULN_PROXY_METRICS[metric];
  var token = ++vulnToken, button = $('btnVulnCalculate');
  var params = zp({niveau: level, annee: year, scen: $('selScen').value});
  button.disabled = true;
  $('boxVuln').textContent = 'Calcul des indicateurs ' + year + ' en cours…';
  renderVulnerabilityReport(metric, year, level, [], false);
  vulnerabilityDescription(metric, year);
  var tasks = [api('geometries_export', zp({niveau: level}))];
  var rankingIndex = -1, indicatorIndex = -1;
  if (needsRanking) {
    rankingIndex = tasks.length;
    tasks.push(api('classement', params));
  }
  if (metric === 'stress') {
    indicatorIndex = tasks.length;
    tasks.push(api('pluie_vulnerabilite', zp({niveau: level, annee: year})));
  } else if (VULN_PROXY_METRICS[metric]) {
    indicatorIndex = tasks.length;
    tasks.push(api('vulnerabilite_proxy', zp({
      indicateur: metric, niveau: level, annee: year
    })));
  }
  Promise.all(tasks).then(function (results) {
    if (token !== vulnToken) { return; }
    var geometries = results[0], rows = rankingIndex >= 0 ?
      rankingRows(results[rankingIndex].unites, year) : [];
    var byId = Object.create(null), rainfall = Object.create(null), proxyValues = Object.create(null);
    rows.forEach(function (row) { byId[String(row.q.export_id)] = row; });
    if (metric === 'stress') {
      results[indicatorIndex].unites.forEach(function (row) { rainfall[String(row.export_id)] = row; });
    } else if (VULN_PROXY_METRICS[metric]) {
      results[indicatorIndex].unites.forEach(function (row) { proxyValues[String(row.export_id)] = row; });
    }
    var features = geometries.features.map(function (feature) {
      var id = String(feature.properties.export_id), row = byId[id];
      if (needsRanking && !row) { throw new Error('Indicateurs introuvables pour ' + feature.properties.nom + '.'); }
      var props = {unit_name: feature.properties.nom, riskClass: 0};
      if (metric === 'stress') {
        var rain = rainfall[id];
        var current = rain && rain.pluie_annee !== null && rain.pluie_annee !== undefined ? Number(rain.pluie_annee) : NaN;
        var rainNormal = rain && rain.pluie_ref !== null && rain.pluie_ref !== undefined ? Number(rain.pluie_ref) : NaN;
        if (isFinite(current) && isFinite(rainNormal) && rainNormal > 0) {
          var deficit = Math.max(0, Math.min(100, (rainNormal - current) / rainNormal * 100));
          var cropShare = row.q.km2 > 0 ? Math.max(0, Math.min(100, row.q.crop_ha / (row.q.km2 * 100) * 100)) : 0;
          props.rainfall = current;
          props.rainReference = rainNormal;
          props.rainDeficit = deficit;
          props.cropShare = cropShare;
          props.score = (deficit + cropShare) / 2;
          props.mapValue = props.score;
        }
      } else if (GAS_METRICS[metric]) {
        props.emissions = emissionAmount(row, metric);
        props.pressure = row.q.km2 > 0 ? props.emissions / row.q.km2 : NaN;
        props.mapValue = props.pressure;
      } else {
        var proxy = proxyValues[id];
        if (metric === 'chaleur') {
          var hotPercent = proxy && proxy.chaleur_pct !== null && proxy.chaleur_pct !== undefined ?
            Number(proxy.chaleur_pct) : NaN;
          if (isFinite(hotPercent)) {
            props.heatPercent = hotPercent;
            props.mapValue = hotPercent;
          }
        } else if (metric === 'vegetation') {
          var ndvi = proxy && proxy.ndvi_actuel !== null && proxy.ndvi_actuel !== undefined ?
            Number(proxy.ndvi_actuel) : NaN;
          var ndviReference = proxy && proxy.ndvi_reference !== null && proxy.ndvi_reference !== undefined ?
            Number(proxy.ndvi_reference) : NaN;
          if (isFinite(ndvi) && isFinite(ndviReference) && ndviReference > 0) {
            props.ndvi = ndvi;
            props.ndviReference = ndviReference;
            props.vegetationStress = Math.max(0, Math.min(100,
              (ndviReference - ndvi) / ndviReference * 100));
            props.mapValue = props.vegetationStress;
          }
        } else {
          var recurrence = proxy && proxy.eau_recurrence !== null && proxy.eau_recurrence !== undefined ?
            Number(proxy.eau_recurrence) : NaN;
          if (isFinite(recurrence)) {
            props.waterRecurrence = recurrence;
            props.mapValue = recurrence;
          }
        }
      }
      props.unit_name = row ? row.nom : feature.properties.nom;
      feature.properties = props;
      return feature;
    });
    var values = features.map(function (feature) { return feature.properties.mapValue; })
      .filter(function (value) { return isFinite(value); }).sort(function (a, b) { return a - b; });
    if (!values.length) { throw new Error('Aucune valeur climatique ou agricole valide pour cette sélection.'); }
    function renderMap(reference) {
      var cuts = reference ? reference.bornes : [0.2, 0.4, 0.6, 0.8].map(function (q) {
        return values[Math.max(0, Math.ceil(q * values.length) - 1)];
      });
      features.forEach(function (feature) {
        var value = feature.properties.mapValue;
        feature.properties.riskClass = isFinite(value) ? 1 + cuts.filter(function (cut) { return value > cut; }).length : 0;
      });
      if (vulnLayer) { vulnMap.removeLayer(vulnLayer); }
      vulnLayer = L.geoJSON({type: 'FeatureCollection', features: features}, {
        style: vulnerabilityStyle,
        onEachFeature: function (feature, layer) {
          var p = feature.properties, content = '<b>' + esc(p.unit_name) + '</b><br>';
          if (metric === 'stress' && p.riskClass) {
            content += 'Score proxy : ' + num(p.score, 2) + '/100 · ' + esc(vulnerabilityCategoryText(metric, p.riskClass)) + '<br>' +
              'Déficit de pluie : ' + num(p.rainDeficit, 1) + ' %<br>Surface agricole : ' + num(p.cropShare, 1) + ' %';
          } else if (GAS_METRICS[metric] && p.riskClass) {
            var gas = GAS_METRICS[metric];
            content += 'Émissions : ' + num(p.emissions, 2) + ' ' + gas.massUnit + '<br>' +
              'Intensité : ' + num(p.pressure, 2) + ' ' + gas.intensityUnit + '<br>' +
              'Quintile relatif : ' + p.riskClass + '/5';
          } else if (metric === 'chaleur' && p.riskClass) {
            content += 'Composites MODIS de 8 jours >35 °C : ' + num(p.heatPercent, 2) +
              ' % des observations valides<br>' + esc(vulnerabilityCategoryText(metric, p.riskClass));
          } else if (metric === 'vegetation' && p.riskClass) {
            content += 'NDVI annuel : ' + num(p.ndvi, 3) + '<br>Référence 2001–2020 : ' +
              num(p.ndviReference, 3) + '<br>Baisse relative : ' + num(p.vegetationStress, 2) +
              ' % · ' + esc(vulnerabilityCategoryText(metric, p.riskClass));
          } else if (metric === 'eau' && p.riskClass) {
            content += 'Récurrence moyenne de l’eau sur les pixels agricoles : ' +
              num(p.waterRecurrence, 2) + ' %<br>Référence JRC : 1984–2021 · ' +
              esc(vulnerabilityCategoryText(metric, p.riskClass));
          } else { content += 'Données insuffisantes pour cette unité.'; }
          layer.bindPopup(content);
        }
      }).addTo(vulnMap);
      if (vulnLayer.getBounds().isValid()) { vulnMap.fitBounds(vulnLayer.getBounds(), {padding: [12, 12]}); }
      vulnerabilityLegend(metric, cuts, reference);
      var ranked = features.filter(function (feature) { return feature.properties.riskClass > 0; })
        .sort(function (a, b) { return b.properties.mapValue - a.properties.mapValue; });
      var summary = metric === 'stress' ?
        'Score = (déficit de pluie + part agricole) / 2. Référence pluviométrique : 2001–2020. ' +
          vulnerabilityThresholdNote(metric, reference) :
        (GAS_METRICS[metric] ? GAS_METRICS[metric].note + ' Quintiles relatifs à la sélection.' :
          VULN_PROXY_METRICS[metric].note + ' ' + vulnerabilityThresholdNote(metric, reference));
      if (metric === 'total' && !n2oReady) {
        summary += ' N₂O non disponible pour cette année : total partiel.';
      } else if (metric === 'n2o' || metric === 'total') {
        summary += ' Statut N₂O : ' + n2oData.status + '.';
      }
      var h = P(B('Carte ' + year + ' · ' + features.length + ' unités'), 'ok') + P(summary, 'part');
      ranked.slice(0, 5).forEach(function (feature, index) {
        var p = feature.properties;
        h += P((index + 1) + '. ' + esc(p.unit_name) + ' : ' +
          vulnerabilityValueText(metric, p) + ' · ' + esc(vulnerabilityCategoryText(metric, p.riskClass)) + '.');
      });
      $('boxVuln').innerHTML = h;
      renderVulnerabilityReport(metric, year, level, ranked, true, reference);
      $('vulnerabilityMap').setAttribute('aria-label',
        (metric === 'stress' ? 'Carte du stress pluviométrique agricole' :
          (GAS_METRICS[metric] ? 'Carte des émissions ' + GAS_METRICS[metric].label :
            'Carte de ' + VULN_PROXY_METRICS[metric].label)) +
        ', ' + year + ', ' + level + ', ' + S.name);
      setStatut('Carte ' + (metric === 'stress' ? 'stress agricole' :
        (GAS_METRICS[metric] ? GAS_METRICS[metric].label : VULN_PROXY_METRICS[metric].label)) +
        ' calculée : ' + features.length + ' unités.');
    }
    if (needsFixedThresholds) {
      return api('vulnerabilite_seuils', {indicateur: metric}).then(renderMap);
    }
    renderMap(null);
  }).catch(function (error) {
    if (token === vulnToken) {
      $('boxVuln').innerHTML = P('Carte indisponible : ' + esc(error.message), 'err');
      setStatut('Carte de vulnérabilité indisponible : ' + error.message);
    }
  }).then(function () {
    if (token === vulnToken) { button.disabled = false; }
  });
}

// ---------------------------------------------------------------- analyse au clic
var ptToken = 0, locToken = 0;
function pointCH4(lon, lat) {
  var p = getPeriod(), y = p.b, token = ++ptToken, el = $('lblPointCH4');
  el.textContent = 'CH4 : calcul au point (' + num(lon, 3) + ', ' + num(lat, 3) + ')...';
  api('point_ch4', zp({lon: lon, lat: lat, annee: y, scen: $('selScen').value})).then(function (d) {
    if (token !== ptToken) { return; }
    var riz = (d.riz !== null && d.riz !== undefined) ? num(d.riz, 1) + ' kg/ha/an' : (y < CFG.RIZ_Y0 ? 'N/D (avant ' + CFG.RIZ_Y0 + ')' : '0,0 kg/ha/an');
    var ppb = (d.ppb !== null && d.ppb !== undefined) ? num(d.ppb, 1) + ' ppb' : 'N/D';
    el.textContent = 'CH4 au point [' + num(lon, 3) + ', ' + num(lat, 3) + '] (' + y + ') : riz 10 m = ' + riz + ' | colonne S5P = ' + ppb;
  }).catch(function (e) { if (token === ptToken) { el.textContent = 'CH4 : ' + e.message; } });
}
function analyseLocal(lon, lat) {
  var year = getPeriod().b, o = n2oResult(year), el = $('lblLocal');
  if (o === null || !(o.crop > 0)) {
    el.textContent = 'N2O : données pas encore prêtes pour ' + year + ', ou aucune culture dans la zone. Réessaie dans un instant.';
    return;
  }
  var token = ++locToken;
  if (locCircle) { map.removeLayer(locCircle); }
  locCircle = L.circle([lat, lon], {radius: CFG.LOC_RADIUS, color: 'cyan', weight: 2, fill: false}).addTo(map);
  el.textContent = 'N2O : calcul à 10 m en cours (' + num(lon, 3) + ', ' + num(lat, 3) + ')...';
  api('point_n2o', zp({lon: lon, lat: lat, annee: year, kgn: o.N * 1000 / o.crop})).then(function (r) {
    if (token !== locToken) { return; }
    var v = r.valeurs;
    if (!v.crop_ha || v.crop_ha <= 0) { el.textContent = 'N2O : aucune culture MODIS dans cette zone (' + year + '). Clique sur une zone cultivée.'; return; }
    var ecart = v.kg500 > 0 ? (v.kg10 - v.kg500) / v.kg500 : 0;
    el.textContent = 'N2O ' + year + ', rayon ' + (CFG.LOC_RADIUS / 1000) + ' km, pixels de 10 m\n' +
      'Surface cultivée (MODIS) : ' + fmt(v.crop_ha) + ' ha\n' +
      'N2O à 500 m : ' + num(v.kg500, 1) + ' kg | N2O à 10 m : ' + num(v.kg10, 1) + ' kg (écart ' + num(ecart * 100, 1) + ' %)\n' +
      'Intensité moyenne à 10 m : ' + num(v.kg10 / v.crop_ha, 3) + ' kg N2O/ha cultivé\n' +
      'Surface à plus de ' + CFG.VMAX_N2O + ' kg N2O/ha : ' + fmt(v.hot_ha) + ' ha';
  }).catch(function (e) { if (token === locToken) { el.textContent = 'N2O : ' + e.message; } });
}

// ---------------------------------------------------------------- diagnostic et classement
var PREC = {
  co2: {label: 'Déforestation (CO2)', court: 'protéger les forêts restantes et l\'agroforesterie',
    texte: 'protéger les forêts restantes (forêts classées, bandes le long des cours d\'eau), éviter de défricher pour de nouvelles cultures, développer l\'agroforesterie (cacao/café sous ombrage) et reboiser les parcelles dégradées.'},
  riz: {label: 'Riz inondé (CH4)', court: 'alterner mise en eau et assèchement des rizières',
    texte: 'alterner mise en eau et assèchement des rizières, raccourcir l\'inondation continue, composter la paille ou l\'incorporer hors période d\'inondation, choisir des variétés à cycle court.'},
  feux: {label: 'Feux de brousse (CH4)', court: 'pare-feux précoces et brûlis maîtrisés',
    texte: 'faire des pare-feux précoces et des brûlis contrôlés en début de saison sèche, composter ou pailler les résidus de culture, organiser des comités villageois de lutte contre les feux.'},
  elev: {label: 'Élevage (CH4)', court: 'meilleure alimentation et gestion du fumier',
    texte: 'améliorer l\'alimentation (fourrage de qualité), gérer le fumier (compostage, biodigesteur), rotation des pâturages.'},
  n2o: {label: 'Engrais azotés (N2O)', court: 'doses d\'engrais raisonnées et fractionnées',
    texte: 'raisonner les doses d\'engrais azoté (analyse de sol), fractionner les apports, éviter l\'épandage avant de fortes pluies, associer légumineuses et fumure organique, maîtriser le drainage.'}
};
function updateDiagnostic(A, p) {
  var box = $('boxDiag');
  if (!(A.totalE > 0)) { box.innerHTML = P('Le diagnostic apparaît dès que les premiers calculs sont terminés.', 'aide'); return; }
  var G = CFG.GWP_CH4;
  var Sx = [{k: 'co2', v: A.co2t}, {k: 'riz', v: A.riz * G}, {k: 'feux', v: A.feux * G}, {k: 'elev', v: A.elev * G}, {k: 'n2o', v: A.n2oe}]
    .sort(function (a, b) { return b.v - a.v; });
  var yb = p.b, d = D[yb], o = n2oResult(yb), per = p.mode === 'single' ? 'en ' + yb : 'sur ' + p.a + '-' + yb;
  var h = P(B(esc(S.name) + ' ' + per + ' : ' + fmt(A.totalE) + ' t CO2e. ' + pct(Sx[0].v / A.totalE) + ' viennent de « ' +
    PREC[Sx[0].k].label + ' » et ' + pct(Sx[1].v / A.totalE) + ' de « ' + PREC[Sx[1].k].label + ' ».'));
  h += P(B('Pourquoi ?'));
  if (A.defHa > 0) { h += P('• Déforestation : ' + fmt(A.defHa) + ' ha de couvert forestier perdus, soit ' + fmt(A.carb) + ' t de carbone libérable.'); }
  if (d.rizHa !== null && d.rizHa > 0) { h += P('• Riz inondé : ' + fmt(d.rizHa) + ' ha détectés en ' + yb + ' (un sol inondé produit du méthane).'); }
  if (d.savHa !== null && $('chkFeux').checked) { h += P('• Feux : ' + fmt(d.savHa) + ' ha de savane et ' + fmt(d.crpHa) + ' ha de cultures brûlés en ' + yb + '.'); }
  if (o !== null && o.crop > 0) {
    h += P('• Engrais azotés : ' + fmt(o.crop) + ' ha cultivés, ' + fmt(o.N) + ' t d\'azote attribuées à la zone, ' + pct(o.fracWet) + ' des cultures en conditions humides (lessivage).');
  }
  if (S.isNat) { h += P('• Élevage : ' + fmt(A.elev) + ' t CH4 (effectifs nationaux).'); }
  h += P(B('Précautions à prendre (par ordre d\'importance) :'), 'part');
  Sx.forEach(function (s, i) { if (i < 3 && s.v / A.totalE >= 0.05) { h += P('• ' + PREC[s.k].label + ' : ' + PREC[s.k].texte); } });
  h += P('Recommandations indicatives, à valider avec un technicien agricole ou forestier de la zone.', 'aide');
  box.innerHTML = h;
}
function causeText(k, q) {
  if (k === 'co2') { return 'déforestation (' + fmt(q.def_ha) + ' ha perdus)'; }
  if (k === 'riz') { return 'rizières inondées (' + fmt(q.riz_ha) + ' ha)'; }
  if (k === 'feux') { return 'feux de brousse (' + fmt((q.sav_ha || 0) + (q.crp_ha || 0)) + ' ha brûlés)'; }
  return 'engrais azotés (' + fmt(q.crop_ha) + ' ha cultivés)';
}
function rankingRows(unites, year) {
  var nat = n2oResult(year, true), cn = cache[year], F = CFG.FEUX, feuxOn = $('chkFeux').checked;
  return unites.map(function (q) {
    var fireT = feuxOn ? ((q.sav_ha || 0) * F.savane.MB * F.savane.Cf * F.savane.EF_CH4 / 1000 +
                          (q.crp_ha || 0) * F.cultures.MB * F.cultures.Cf * F.cultures.EF_CH4 / 1000) : 0;
    var n2oT = (nat !== null && cn && cn.crop > 0) ? nat.total * (q.crop_ha || 0) / cn.crop : 0;
    var e = {co2: q.co2_t || 0, riz: (q.riz_t || 0) * CFG.GWP_CH4, feux: fireT * CFG.GWP_CH4, n2o: n2oT * CFG.GWP_N2O};
    var total = e.co2 + e.riz + e.feux + e.n2o, top = 'co2';
    ['riz', 'feux', 'n2o'].forEach(function (k) { if (e[k] > e[top]) { top = k; } });
    return {nom: String(q.nom), q: q, e: e, n2oT: n2oT, fireT: fireT, total: total, top: top,
      intens: q.km2 > 0 ? total / q.km2 : 0};
  }).sort(function (a, b) { return b.total - a.total; });
}
function buildSpatialExport(raw, geometries, level, year) {
  var rows = rankingRows(raw, year), byId = Object.create(null);
  var n2oData = n2oResult(year, true), n2oStatus = n2oData ? n2oData.status : 'Indisponible';
  rows.forEach(function (row) { byId[String(row.q.export_id)] = row; });
  var features = geometries.features.map(function (geometry) {
    var id = String(geometry.properties.export_id), row = byId[id];
    if (!row) { throw new Error('Indicateurs introuvables pour ' + geometry.properties.nom + '.'); }
    var q = row.q;
    return {type: 'Feature', geometry: geometry.geometry, properties: {
      export_id: id, unit_name: row.nom, year: year, level: level.toUpperCase(),
      scenario: $('selScen').value, gas_view: $('selGaz').value,
      area_km2: q.km2 || 0, crop_ha: q.crop_ha || 0, rice_ha: q.riz_ha || 0,
      sav_ha: q.sav_ha || 0, cropfire: q.crp_ha || 0, def_ha: q.def_ha || 0,
      rice_ch4: q.riz_t || 0, fire_ch4: row.fireT, ch4_total: (q.riz_t || 0) + row.fireT,
      ch4_co2e: row.e.riz + row.e.feux, n2o_t: row.n2oT, n2o_co2e: row.e.n2o,
      co2_t: q.co2_t || 0, total_co2e: row.total, intens_km2: row.intens,
      elev_note: 'Non ventile par sous-zone', n2o_stat: n2oStatus
    }};
  });
  return {type: 'FeatureCollection', metadata: {year: year, level: level, crs: 'EPSG:4326',
    gaz: $('selGaz').value, scenario: $('selScen').value,
    note: 'Estimations agrégées par unité. CH4 d’élevage non ventilé. Les couches raster ne sont pas vectorisées.'},
    features: features};
}
function downloadBlob(filename, blob) {
  var url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename; document.body.appendChild(link);
  link.click(); link.remove(); window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}
function exportSpatial(format) {
  var period = getPeriod();
  if (!period.ok) { setStatut('Export SIG indisponible : vérifiez la période sélectionnée.'); return; }
  var year = period.b, level = $('selExportLevel').value;
  var params = zp({niveau: level, annee: year, scen: $('selScen').value});
  var buttons = [$('btnExportGeoJSON'), $('btnExportSHP')];
  buttons.forEach(function (button) { button.disabled = true; });
  setStatut('Préparation de l’export SIG ' + year + '…');
  busy(1);
  Promise.all([
    api('classement', params),
    api('geometries_export', zp({niveau: level}))
  ]).then(function (results) {
    var collection = buildSpatialExport(results[0].unites, results[1], level, year);
    var stem = 'climat-agriculture-' + year + '-' + level;
    if (format === 'geojson') {
      downloadBlob(stem + '.geojson', new Blob([JSON.stringify(collection)], {type: 'application/geo+json;charset=utf-8'}));
      setStatut('GeoJSON exporté : ' + collection.features.length + ' unités.');
      return null;
    }
    return fetch('/api/export_shp', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(collection)})
      .then(function (response) {
        if (!response.ok) {
          return response.json().catch(function () { return null; }).then(function (body) {
            throw new Error(body && body.detail ? body.detail : 'Erreur ' + response.status);
          });
        }
        return response.blob();
      }).then(function (blob) {
        downloadBlob(stem + '.zip', blob);
        setStatut('Shapefile exporté : ' + collection.features.length + ' unités.');
      });
  }).catch(function (error) {
    setStatut('Export SIG indisponible : ' + error.message);
  }).then(function () {
    buttons.forEach(function (button) { button.disabled = false; });
    busy(-1);
  });
}
var rankToken = 0, rankChart = null;
function computeRanking() {
  var p = getPeriod(); if (!p.ok) { return; }
  var niv = $('selNiveau').value, y = p.b, token = ++rankToken, box = $('boxRank'), btn = $('btnRank');
  if (rankChart) { rankChart.destroy(); rankChart = null; }
  rankingExportRows = [];
  $('btnExportRank').disabled = true;
  box.innerHTML = P('Calcul du classement ' + y + ' en cours...', 'part');
  btn.disabled = true; busy(1);
  api('classement', zp({niveau: niv, annee: y, scen: $('selScen').value})).then(function (res) {
    if (token !== rankToken) { return; }
    var nat = n2oResult(y, true), rows = rankingRows(res.unites, y);
    rankingExportRows = rows;
    $('btnExportRank').disabled = false;
    var h = '<div class="graphe haut" id="rankWrap"><canvas id="rankCv"></canvas></div>';
    h += P(B('Classement ' + y + ' (' + rows.length + ' unités) :'));
    rows.slice(0, 5).forEach(function (r, i) {
      h += P((i + 1) + '. ' + esc(r.nom) + ' : ' + fmt(r.total) + ' t CO2e (' + fmt(r.intens) + ' t CO2e/km²). Cause principale : ' +
        causeText(r.top, r.q) + '. Précaution prioritaire : ' + PREC[r.top].court + '.');
    });
    var byInt = rows.slice().sort(function (a, b) { return b.intens - a.intens; }).slice(0, 3);
    h += P('Plus fortes intensités : ' + byInt.map(function (r) { return esc(r.nom) + ' (' + fmt(r.intens) + ' t CO2e/km²)'; }).join(' ; ') + '.', 'part');
    if (nat === null) { h += P('N2O non inclus : le calcul national des cultures n\'est pas encore terminé. Relance le classement plus tard.', 'err'); }
    h += P('N2O réparti au prorata des cultures ; élevage non ventilé.', 'aide');
    box.innerHTML = h;
    var top15 = rows.slice(0, 15);
    var cs = [['CO2', 'co2', COL.co2], ['CH4 riz', 'riz', '#1b9e77'], ['CH4 feux', 'feux', '#d97706'], ['N2O', 'n2o', COL.n2o]];
    rankChart = new Chart($('rankCv'), {type: 'bar', data: {labels: top15.map(function (r) { return r.nom; }),
      datasets: cs.map(function (c) { return {label: c[0], backgroundColor: c[2], data: top15.map(function (r) { return r.e[c[1]] / 1000; })}; })},
      options: {indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        plugins: {title: {display: true, text: 'Émissions ' + y + ' : 15 premières unités (kt CO2e)'}, legend: {position: 'bottom'}},
        scales: {x: {stacked: true, title: {display: true, text: 'kt CO2e'}}, y: {stacked: true}}}});
  }).catch(function (e) {
    if (token === rankToken) { box.innerHTML = P('Classement indisponible : ' + esc(e.message), 'err'); }
  }).then(function () { busy(-1); btn.disabled = false; });
}

// ---------------------------------------------------------------- zone d'étude et lancement
function setOptions(sel, items, value) {
  sel.innerHTML = '';
  items.forEach(function (it) {
    var o = document.createElement('option');
    o.value = typeof it === 'string' ? it : it.value; o.textContent = typeof it === 'string' ? it : it.label;
    sel.appendChild(o);
  });
  if (value !== undefined) { sel.value = value; }
}
function updateExportLevels() {
  var available = S.level === 0 || S.level === 1 ?
    [{value: 'adm1', label: 'Régions (ADM1)'}, {value: 'adm2', label: 'Départements (ADM2)'}, {value: 'adm3', label: 'Sous-préfectures (ADM3)'}] :
    (S.level === 2 ? [{value: 'adm3', label: 'Sous-préfectures (ADM3)'}] :
      [{value: 'adm3', label: 'Sous-préfecture sélectionnée (ADM3)'}]);
  var selected = S.level >= 2 ? 'adm3' : 'adm2';
  setOptions($('selExportLevel'), available, selected);
}
function updateVulnerabilityLevels() {
  var available = S.level === 0 || S.level === 1 ?
    [{value: 'adm1', label: 'Régions (ADM1)'}, {value: 'adm2', label: 'Départements (ADM2)'}, {value: 'adm3', label: 'Sous-préfectures (ADM3)'}] :
    [{value: 'adm3', label: S.level === 3 ? 'Sous-préfecture sélectionnée (ADM3)' : 'Sous-préfectures (ADM3)'}];
  setOptions($('selVulnLevel'), available, S.level >= 2 ? 'adm3' : 'adm2');
}
function applyZone() {
  var r = $('selAdm1').value, d = $('selAdm2').value, s = $('selAdm3').value;
  S.region = r === CFG.NOM_NAT ? 'national' : r;
  S.dept = (S.region !== 'national' && d && d !== '') ? d : '';
  S.sp = (S.dept && s) ? s : '';
  S.level = S.region === 'national' ? 0 : (!S.dept ? 1 : (S.sp ? 3 : 2));
  S.isNat = S.level === 0;
  updateExportLevels();
  updateVulnerabilityLevels();
  var parts = [];
  if (S.level === 0) { S.name = CFG.NOM_NAT; }
  else if (S.level === 1) { S.name = 'Région ' + S.region; }
  else if (S.level === 2) { S.name = 'Département ' + $('selAdm2').selectedOptions[0].textContent; }
  else { S.name = 'Sous-préfecture ' + S.sp + ' (' + $('selAdm2').selectedOptions[0].textContent + ')'; }
  clearVulnerabilityMap();
  $('zoneLabel').textContent = S.name;
  $('mapZoneLabel').textContent = S.name;
  resetCompute();
  $('lblPointCH4').textContent = 'CH4 : aucun point sélectionné.';
  $('lblLocal').textContent = 'N2O : aucune zone sélectionnée.';
  enqueueAll();
  drawLimite();
  refreshAll();
  setStatut(S.name + ' : calcul en cours...');
  pump();
}
function onAdm1() {
  var v = $('selAdm1').value, s2 = $('selAdm2'), s3 = $('selAdm3');
  setOptions(s3, [{value: '', label: 'Tout le département'}]); s3.disabled = true;
  if (v === CFG.NOM_NAT) { setOptions(s2, [{value: '', label: 'Toute la région'}]); s2.disabled = true; applyZone(); return; }
  s2.disabled = true;
  setStatut('Chargement des départements de ' + v + '...');
  api('departements', {region: v}).then(function (r) {
    if (v !== $('selAdm1').value) { return; }
    setOptions(s2, [{value: '', label: 'Toute la région'}].concat(r.departements.map(function (d) { return {value: d.code, label: d.label}; })), '');
    s2.disabled = false;
    applyZone();
  }).catch(function (e) { s2.disabled = false; setStatut('Départements : ' + e.message); applyZone(); });
}
function onAdm2() {
  var s3 = $('selAdm3'), d = $('selAdm2').value;
  setOptions(s3, [{value: '', label: 'Tout le département'}]); s3.disabled = true;
  applyZone();
  if (!CFG.SP_ON || !d) { return; }
  api('sousprefectures', {dept: d}).then(function (r) {
    if (d !== $('selAdm2').value) { return; }
    setOptions(s3, [{value: '', label: 'Tout le département'}].concat(r.sousprefectures), '');
    s3.disabled = false;
  }).catch(function (e) { setStatut('Sous-préfectures : ' + e.message); });
}

function applyGasView() {
  var g = $('selGaz').value, all = g === 'tous';
  var show = function (id, v) { $(id).style.display = v ? '' : 'none'; };
  show('boxCH4', all || g === 'ch4'); show('boxN2O', all || g === 'n2o'); show('boxCO2', all || g === 'co2'); show('boxTot', all);
  $('boxCH4').parentElement.style.display = all || g === 'ch4' ? '' : 'none';
  $('boxN2O').parentElement.style.display = all || g === 'n2o' ? '' : 'none';
  $('boxCO2').parentElement.style.display = all || g === 'co2' ? '' : 'none';
  $('boxTot').parentElement.style.display = all ? '' : 'none';
  show('lblPointCH4', all || g === 'ch4'); show('lblLocal', all || g === 'n2o');
}
function refreshAll() {
  var p = getPeriod();
  applyGasView();
  $('mapYearLabel').textContent = p.ok ? (p.a === p.b ? String(p.b) : p.a + '–' + p.b) : 'Période invalide';
  $('mapGasLabel').textContent = $('selGaz').selectedOptions[0].textContent;
  if (p.ok) { prioritize(p.b); }
  updateStats(p); updateCharts(p); updateMap(p);
}

function notes() {
  return 'CH4 : riz inondé Sentinel-1 (VV < -16 dB, dès ' + CFG.RIZ_Y0 + '), feux Sentinel-2 (dNBR > ' + num(CFG.SEUIL_DNBR, 2) +
    ', dNDVI > 0,15, dès ' + CFG.FIRE_Y0 + ') x WorldCover, élevage GIEC Tier 1 ou Tier 2 (2000-2024), colonne S5P dès ' + CFG.S5P_Y0 +
    '. Avant ' + CFG.RIZ_Y0 + ', le CH4 comprend l\'élevage seul (PARTIEL). Totaux nationaux calculés à 250 m ; cartes à 10 m.\n' +
    'N2O : azote synthétique FAOSTAT, GIEC 2006 Tier 1 (direct, volatilisation, lessivage), cultures MODIS, pluie CHIRPS (> ' + CFG.RAIN_MM +
    ' mm), irrigation observée 2001-2015 puis projetée par tendance linéaire. La carte répartit le N2O sur les pixels Sentinel-2 selon le NDVI (B4/B8), ' +
    'sans changer le total ; affichage à 10 m à partir du zoom ' + CFG.ZOOM_10M + '. C\'est une répartition, pas une mesure.\n' +
    'CO2 : pertes Hansen (couvert > 30 %) x biomasse ESA CCI 2020 x 0,47 x 44/12, à 100 m ; émissions brutes potentielles dès 2001.\n' +
    'Comparaison en t CO2e : GWP CH4 = ' + CFG.GWP_CH4 + ', N2O = ' + CFG.GWP_N2O + ' (AR5, 100 ans). Zone d\'étude : pays, région ou département, limites FAO GAUL 2025. ' +
    'Échelle des statistiques : 250 m (pays), 30 m (région), 10 m (département). Pour une région ou un département, l\'élevage (effectifs nationaux) ' +
    'n\'est pas ventilé, et le N2O est estimé au prorata des surfaces cultivées MODIS de la zone (l\'azote FAOSTAT est national).\n' +
    'Classement : année de fin ; N2O réparti au prorata des cultures ; élevage non ventilé ; valeurs à 250 m (pays), 100 m (région) ou 30 m (département). Les précautions sont indicatives.\n' +
    'Une donnée absente vaut 0 et est signalée PARTIEL. Les cartes montrent l\'année de fin.';
}

function init() {
  api('config').then(function (cfg) {
    CFG = cfg; IRR_OK = cfg.IRR_OK;
    var years = []; for (var y = CFG.Y0; y <= CFG.Y1; y++) { years.push(String(y)); }
    setOptions($('selDeb'), years, '2019'); setOptions($('selFin'), years, String(CFG.Y1));
    $('notes').textContent = notes();
    $('noteSP').hidden = CFG.SP_ON;
    if (!CFG.SP_ON) { $('selAdm3').title = 'Définis SP_ASSET pour activer ce niveau.'; }
    initD(); initMap(); initVulnerabilityMap();
    ['selMode', 'selDeb', 'selFin', 'selGaz', 'selScen', 'chkFeux'].forEach(function (id) { $(id).addEventListener('change', refreshAll); });
    ['chkAtmo', 'chkFeuxMap', 'chkSharp', 'chkEco'].forEach(function (id) { $(id).addEventListener('change', function () { updateMap(getPeriod()); }); });
    $('selAdm1').addEventListener('change', onAdm1); $('selAdm2').addEventListener('change', onAdm2);
    $('selAdm3').addEventListener('change', applyZone);
    ['selMode', 'selDeb', 'selFin', 'selScen', 'chkFeux'].forEach(function (id) {
      $(id).addEventListener('change', clearVulnerabilityMap);
    });
    $('btnRank').addEventListener('click', computeRanking);
    $('btnVulnCalculate').addEventListener('click', calculateVulnerability);
    $('btnVulnReportDownload').addEventListener('click', downloadVulnerabilityReport);
    $('selVulnLevel').addEventListener('change', clearVulnerabilityMap);
    $('selVulnMetric').addEventListener('change', function () {
      var period = getPeriod();
      if (period.ok) { vulnerabilityDescription($('selVulnMetric').value, period.b); }
      clearVulnerabilityMap();
    });
    $('btnExportGeoJSON').addEventListener('click', function () { exportSpatial('geojson'); });
    $('btnExportSHP').addEventListener('click', function () { exportSpatial('shp'); });
    $('btnPanel').addEventListener('click', function () {
      var isOpen = $('sidebar').classList.toggle('open');
      this.setAttribute('aria-expanded', String(isOpen));
      this.setAttribute('aria-label', isOpen ? 'Fermer le menu' : 'Ouvrir le menu');
    });
    $('btnExportSummary').addEventListener('click', exportSummary);
    $('btnExportRank').addEventListener('click', exportRanking);
    $('btnPrintMap').addEventListener('click', function () {
      $('printDate').textContent = new Date().toLocaleDateString('fr-FR');
      switchView('map');
      window.setTimeout(function () {
        if (map) { map.invalidateSize({pan: false}); }
        window.setTimeout(function () { window.print(); }, 250);
      }, 120);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-view-link]'), function (link) {
      link.addEventListener('click', function (event) {
        event.preventDefault();
        switchView(link.getAttribute('data-view-link'));
      });
    });
    window.addEventListener('resize', function () {
      if (map) { map.invalidateSize(); }
      if (vulnMap) { vulnMap.invalidateSize(); }
    });
    setOptions($('selAdm1'), [CFG.NOM_NAT], CFG.NOM_NAT);
    S.name = CFG.NOM_NAT;
    $('zoneLabel').textContent = S.name;
    $('mapZoneLabel').textContent = S.name;
    var initialPeriod = getPeriod();
    if (initialPeriod.ok) {
      vulnerabilityDescription($('selVulnMetric').value, initialPeriod.b);
      renderVulnerabilityReport($('selVulnMetric').value, initialPeriod.b, $('selVulnLevel').value, [], false);
    }
    enqueueAll(); drawLimite(); refreshAll();
    setStatut('Calcul en cours : ' + remaining() + ' tâches.');
    pump();
    api('zones').then(function (r) { setOptions($('selAdm1'), [CFG.NOM_NAT].concat(r.regions), CFG.NOM_NAT); })
      .catch(function (e) { $('notes').textContent += '\nLimites administratives indisponibles : zone nationale seule (' + e.message + ').'; });
  }).catch(function (e) { setStatut('Impossible de joindre le serveur : ' + e.message); });
}
init();
})();

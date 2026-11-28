/* Compléments : page « À propos & sources », liens directs (#carte, #about…) et tableau de qualité des données. */
(function () {
  'use strict';
  var VUES = ['overview', 'map', 'vulnerability', 'analysis', 'methods', 'about'];
  var construit = false;
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]; }); }

  function tableauSources() {
    if (construit || !$('tblSources')) { return; }
    construit = true;
    fetch('/api/config').then(function (r) { return r.json(); }).then(function (c) {
      var lignes = [];
      for (var y = c.Y0; y <= c.Y1; y++) {
        var n = c.N_FAO[y];
        lignes.push('<tr><td>' + y + '</td><td>' + (n != null ? Number(n).toLocaleString('fr-FR') : '–') + '</td><td>' +
          esc(c.FLAG[y] || '') + '</td></tr>');
      }
      $('tblSources').innerHTML = '<thead><tr><th scope="col">Année</th><th scope="col">Azote synthétique (t N)</th>' +
        '<th scope="col">Statut de la donnée</th></tr></thead><tbody>' + lignes.join('') + '</tbody>';
    }).catch(function (e) {
      $('tblSources').innerHTML = '<caption>Tableau indisponible : ' + esc(e.message) + '</caption>';
    });
  }

  function ouvrir(nom) {
    if (VUES.indexOf(nom) < 0 || typeof window.switchView !== 'function') { return; }
    window.switchView(nom);
    if (nom === 'about') { tableauSources(); }
  }

  document.addEventListener('DOMContentLoaded', function () {
    Array.prototype.forEach.call(document.querySelectorAll('[data-view-link]'), function (lien) {
      lien.addEventListener('click', function () {
        var nom = lien.getAttribute('data-view-link');
        history.replaceState(null, '', '#' + nom);
        if (nom === 'about') { tableauSources(); }
      });
    });
    var annee = $('anneeCopyright');
    if (annee) { annee.textContent = new Date().getFullYear(); }
  });
  window.addEventListener('load', function () { ouvrir(location.hash.replace('#', '')); });
  window.addEventListener('hashchange', function () { ouvrir(location.hash.replace('#', '')); });
})();

# GES et agriculture : Côte d'Ivoire 2000-2024 (site local)

Version site web du script Google Earth Engine « Effet des gaz à effet de serre sur l'agriculture ».
Auteurs du script : KONAN Nadre, LIADE Marc, GNANZA Henoc, SENY Kodjissou.

## Lancer le site

Ouvre Anaconda Prompt, place-toi dans ce dossier (`cd` vers `ges_agriculture_civ_site`), puis :

```
pip install -r requirements.txt
earthengine authenticate
set GEE_PROJECT=rizplusci-pro           (Windows)
export GEE_PROJECT=rizplusci-pro        (Mac / Linux)
uvicorn main:app --reload
```

Ouvre ensuite http://127.0.0.1:8000. Avec `--reload`, une correction de `main.py` est prise en compte sans relancer.

`GEE_PROJECT` = l'identifiant de ton projet Google Cloud enregistré pour Earth Engine. Le projet par défaut est `rizplusci-pro` ; tu peux le remplacer avec cette variable d'environnement.
`earthengine authenticate` ouvre le parcours de connexion Google : sélectionne le compte qui a accès au projet Earth Engine.

## Ce qui change par rapport à GEE

- Chaque calcul du panneau GEE est une adresse d'API (`/api/cultures`, `/api/co2`, `/api/riz`, `/api/feux`, `/api/atmo`, `/api/couches`, `/api/point_ch4`, `/api/point_n2o`, `/api/classement`, `/api/pluie_vulnerabilite`, `/api/vulnerabilite_proxy`, `/api/vulnerabilite_seuils`).
- Les calculs légers (N2O, CH4 selon le scénario, cumuls, diagnostic) sont faits dans le navigateur, comme dans le script d'origine : changer de scénario ou de période ne relance pas Earth Engine.
- L'élevage (effectifs nationaux, Tier 1 / Tier 2) est calculé en Python, sans Earth Engine.
- Les principales couches CO2, CH4 et N2O sont affichées par défaut lorsque les données sont disponibles. Le mode économe masque CH4 et N2O; les couches activées se cochent dans le menu en haut à droite de la carte. La légende suit les couches cochées.
- La carte « Émissions des GES » charge les couches et les contours dans une file commune pour limiter les requêtes simultanées; le contour sélectionné ajuste le zoom sans aller au-delà du niveau 16. La carte de vulnérabilité comprend une barre d'échelle métrique et les bornes numériques des catégories.
- Depuis la carte, l'export SIG fournit les polygones administratifs et les indicateurs calculés pour l'année affichée, en GeoJSON ou Shapefile compressé (.zip). Le Shapefile est en WGS 84 (EPSG:4326).
- Cet export vectoriel agrège les valeurs par unité administrative ; il ne vectorise pas les pixels raster. Le CH4 de l'élevage national n'est pas ventilé par sous-zone et n'est donc pas inclus dans le total CO2e exporté.
- La page « Indicateurs agroclimatiques » compare régions, départements et sous-préfectures. Elle présente des proxys d'exposition et non une mesure complète de vulnérabilité. Aucune mesure territoriale vérifiée des pertes agricoles observées ni aucun score infranational de capacité d'adaptation n'est disponible dans les données intégrées. Une section séparée présente le score ND-GAIN national, des indicateurs de contexte issus de régions d'enquête DHS et des événements GLIDE rapportés; ces sources ne sont ni fusionnées avec la carte ni entre elles. Le proxy de stress pluviométrique agricole est la moyenne du déficit de pluie (CHIRPS, normale 2001-2020) et de la part de surface agricole (MODIS), tous deux en pourcentage.
- Trois couches proxy indépendantes complètent la lecture, sans les agréger au score de stress : chaleur de surface MODIS/Terra MOD11A2 (1 km, composites de 8 jours, part des observations de bonne qualité au-dessus de 35 °C); anomalie de végétation MODIS MOD13Q1 (NDVI à 250 m, baisse relative de la moyenne annuelle sur les classes agricoles MODIS par rapport à 2001-2020); récurrence de l'eau de surface JRC Global Surface Water v1.4 (récurrence moyenne sur les pixels agricoles, référence historique 1984-2021).
- Catalogues Earth Engine : [MOD11A2](https://developers.google.com/earth-engine/datasets/catalog/MODIS_061_MOD11A2), [MOD13Q1](https://developers.google.com/earth-engine/datasets/catalog/MODIS_061_MOD13Q1), [JRC Global Surface Water](https://developers.google.com/earth-engine/datasets/catalog/JRC_GSW1_4_GlobalSurfaceWater).
- Pour le stress agricole et les trois proxies climatiques, les catégories utilisent des seuils statistiques fixes calculés sur les sous-préfectures ADM3 nationales valides de 2024. Les mêmes bornes numériques sont donc utilisées quelle que soit la zone ou l'échelle sélectionnée. Si aucune valeur de référence nationale n'est disponible pour un indicateur, la carte signale l'indisponibilité au lieu de fabriquer des seuils locaux. Ces classes statistiques ne sont pas des seuils officiels de danger ni une mesure directe de pertes de rendement ou de capacité d'adaptation. La température MOD11A2 est une température de surface diurne, pas la température de l'air; le NDVI est un signal de végétation et non une mesure de rendement; l'eau récurrente JRC n'identifie ni une crue annuelle ni ses dommages. Les couches restent exploratoires et non calibrées.
- La page propose un rapport de précautions selon l'indicateur sélectionné; après calcul, il ajoute l'année, l'échelle et les unités aux valeurs les plus élevées dans la sélection. Le rapport peut être téléchargé en texte (.txt). Les mesures sont indicatives, à vérifier sur le terrain et à adapter avec les services agricoles et les autorités locales; les recommandations liées aux gaz portent sur la réduction des émissions, pas sur la vulnérabilité.
- La page permet aussi de cartographier séparément l'intensité de CH4 (riz et feux, hors élevage non ventilé), de N2O, de CO2 forestier et du total CO2e. Les unités sont respectivement t de gaz/km² et t CO2e/km² ; ces cartes d'émissions gardent des quintiles relatifs aux unités affichées, pas des classes de vulnérabilité. Le total CO2e n'inclut pas le CH4 d'élevage, qui n'est pas ventilé par sous-zone.
- Si la carte d'irrigation (`users/deepakna/global_irrigation_maps/`) est inaccessible avec ton compte, le N2O continue sans irrigation (comme dans le script).
- Sous-préfectures (ADM3) : comme dans le script, niveau actif seulement si tu importes l'asset. Définis `SP_ASSET` (et `SP_NOM`) avant de lancer :
  `set SP_ASSET=users/ton_compte/sous_prefectures_civ`

## Portabilité

Le dossier marche sur un autre ordinateur si la personne :
- installe les bibliothèques (`pip install -r requirements.txt`) ;
- conserve le dossier `donnees/` et les exports FAOSTAT utilisés pour les engrais et le cheptel ;
- s'authentifie avec son compte GEE (`earthengine authenticate`) ;
- met son identifiant de projet dans `GEE_PROJECT` (ou est ajoutée comme membre du projet) ;
- a le droit de lire les assets utilisés (irrigation, et sous-préfectures si activées) ;
- a Internet.

## Hébergement

GitHub Pages ne peut pas faire tourner `main.py` (site statique seulement). Il faut un hébergeur Python (ex. Render) et un compte de service GEE : fichier JSON jamais publié sur GitHub, variables `GEE_PROJECT` et `GEE_SERVICE_ACCOUNT_KEY` (chemin du fichier).

## Sous-préfectures (ADM3)

Les sous-préfectures utilisent automatiquement les limites publiques Côte d'Ivoire ADM3
geoBoundaries 2021 (510 unités). Tu peux remplacer ces limites par ton propre asset
Earth Engine en définissant `SP_ASSET` avant le lancement :

`set SP_ASSET=users/ton_compte/sous_prefectures_civ`

Le champ du nom doit être `NOM_SP` par défaut. Modifie-le avec `set SP_NOM=le_champ`
si nécessaire.

## Limites à connaître

- Les calculs Earth Engine ne sont pas rapides : le pays entier prend plusieurs minutes (25 années × plusieurs jeux de données). Les valeurs se complètent au fur et à mesure.
- En cas de « Too Many Requests », le site réessaie tout seul (jusqu'à 5 fois).
- Les précautions du diagnostic sont indicatives.
## Version 1.1 : ce qui a été ajouté

- **Cache disque** (`cache_disque.py`) : chaque calcul Earth Engine n'est fait qu'une fois, puis servi instantanément, même après redémarrage. Dossier `cache/` (à supprimer pour tout recalculer ; `GES_CACHE=0` pour désactiver). Les URL de tuiles de carte, qui expirent, ne sont jamais mises en cache.
- **Pré-calcul** : site lancé, exécutez `python precalcul.py` une fois pour remplir le cache 2000-2024 (national, classements régions et départements). Pour un hébergement, copiez ensuite le dossier `cache/` avec le site.
- **Démarrage plus clair** : message d'aide si l'authentification Earth Engine manque ; route `/api/health` pour l'hébergeur.
- **Robustesse** : compression GZip, limite de taille de l'export Shapefile (25 Mo), Leaflet et Chart.js servis en local (`frontend/vendor/`) : le site fonctionne sans CDN.
- **Image** : emplacements des logos (voir `assets/LISEZMOI.txt`), favicon, page « À propos & sources » (équipe, référence à citer, sources, qualité des données), liens directs `#map`, `#about`, etc.
- **Accessibilité** : lien d'évitement, focus visible, statut annoncé par les lecteurs d'écran, animations réduites si demandé, icônes de navigation distinctes.
- **Déploiement** : `Dockerfile`, `render.yaml`, `.env.example`, `.gitignore`, tests (`pip install -r requirements-dev.txt` puis `pytest`).

## Données intégrées et points restant à faire

- Les exports FAOSTAT du dossier `donnees/` alimentent maintenant la série d'azote et les effectifs du cheptel ; le statut FAOSTAT de l'azote est repris dans le tableau de qualité des données.
- Les données de contexte sont servies par `/api/donnees_contexte`. ND-GAIN (`resources/vulnerability/capacity.csv`) fournit une série nationale 1995-2024; la valeur 2024 est un score normalisé 0-1, pas un pourcentage et pas une donnée régionale.
- `resources/dhs/civ_2021_context.csv` contient 48 estimations agrégées 2021 (16 régions d'enquête × 3 indicateurs: électricité, eau améliorée et éducation secondaire des femmes). Les régions d'enquête ne sont pas appariées aux limites administratives du site; `n` est l'effectif non pondéré, et les intervalles de confiance ne sont pas fournis dans l'export. Le jeu HDX est étiqueté `Other`; seules les estimations agrégées du DHS API sont utilisées, jamais les microdonnées. Citation API requise : “The DHS Program Indicator Data API, The Demographic and Health Surveys (DHS) Program. ICF. Originally funded by the United States Agency for International Development (USAID). Available from api.dhsprogram.com. [Accessed 11-28-2026].”
- `resources/glide/civ_flood_mudslide_events.csv` contient 9 événements (inondations et coulée de boue) extraits du registre GLIDE pour la Côte d'Ivoire, sous licence CC BY-IGO. Les coordonnées ne sont pas utilisées, car elles sont souvent des points représentatifs nationaux; les champs d'impacts sont incomplets et ne rapportent pas les pertes de récoltes. Attribution : GLIDE Initiative via [HDX](https://data.humdata.org/dataset/04e84d44-eafe-4ec4-83c2-ed67d7a0213f).
- Aucune série infranationale de pertes agricoles observées n'a été trouvée dans les sources examinées. La rubrique FAOSTAT « Damage and Loss » n'a pas pu être téléchargée depuis cet environnement (403/délai dépassé); cela ne permet pas de conclure que les données n'existent pas.
- Les logos présents dans `assets/` sont affichés dans la barre latérale et dans l'en-tête d'impression/PDF.
- Renseigner le contact et la licence (page « À propos »).
- Ajouter des intervalles d'incertitude et confronter les résultats nationaux calculés par l'application aux références ci-dessous, à périmètre harmonisé.

## Vérification croisée des références nationales

Comparaison des émissions agricoles nationales sur des années communes. Les valeurs sont en Gg CO2e (FAOSTAT publie en kt CO2e, numériquement équivalent). Les séries FAOSTAT et EDGAR utilisent le PRG AR5 à 100 ans.

| Année | FAOSTAT, panier de 8 catégories | EDGAR, catégories IPCC 3.x | CDN 3.0, secteur Agriculture | Écart relatif FAOSTAT/EDGAR |
|---:|---:|---:|---:|---:|
| 2016 | 4 788,14 | 4 726,44 | 8 663,12 | +1,31 % |
| 2019 | 5 343,48 | 5 309,35 | 7 667,05 | +0,64 % |
| 2020 | 5 255,31 | 5 192,08 | 7 808,71 | +1,22 % |
| 2021 | 5 611,53 | 5 609,57 | 8 030,48 | +0,03 % |
| 2022 | 5 885,41 | 5 720,88 | 8 230,68 | +2,88 % |

Méthode : FAOSTAT `Emissions totals` (`FAOSTAT_data_en_11-28-2026 (10).csv`, source FAO TIER 1), somme de `Emissions (CO2eq) (AR5)` pour Enteric Fermentation, Manure Management, Rice Cultivation, Synthetic Fertilizers, Manure left on Pasture, Manure applied to Soils, Crop Residues et Burning - Crop residues. EDGAR (`EDGAR_AR5_GHG_1970_2025.zip`), feuille `IPCC 2006`, Côte d’Ivoire (`CIV`), somme des catégories 3.A.1, 3.A.2 et 3.C.1 à 3.C.7. CDN 3.0 (`CDN 3.0 COTE D'IVOIRE.pdf`), tableau 3, colonne Agriculture.

L’écart relatif du tableau est calculé ainsi : `(FAOSTAT - EDGAR) / EDGAR × 100`.

Interprétation : le panier FAOSTAT et le total EDGAR sont proches, avec des écarts de 0,03 à 2,88 % entre 2021 et 2022. Leur correspondance de catégories n’est toutefois pas exacte. Les totaux agricoles de la CDN sont supérieurs au panier FAOSTAT d’environ 28 à 45 % ; les documents fournis ne permettent pas d’attribuer cet écart à une cause unique (périmètre, catégories ou méthodes). Ce n’est pas, à lui seul, une preuve d’erreur dans l’une des sources. La Quatrième Communication nationale (`177858162945.pdf`) donne 8 105,42 Gg CO2e pour l’agriculture en 2021, contre 8 030,48 dans la CDN 3.0 (écart de 0,93 % entre publications nationales).

Ces références nationales ne valident pas directement la carte : le calcul du site couvre un sous-ensemble de sources (notamment azote synthétique, élevage, riz, feux et perte forestière) et agrège spatialement certaines estimations. Une comparaison directe exige les sorties nationales Earth Engine du site pour les mêmes années et un rapprochement poste par poste. La CDN 3.0 fournit la série jusqu’en 2022 ; elle ne permet pas de valider les années 2023-2024.

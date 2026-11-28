"""
EFFET DES GAZ À EFFET DE SERRE SUR L'AGRICULTURE — Côte d'Ivoire, 2000-2024
Version site web local (FastAPI + Leaflet + Chart.js) du script Google Earth Engine.

Auteurs du script GEE : KONAN Nadre, LIADE Marc, GNANZA Henoc, SENY Kodjissou

Méthodes
 - CH4 : riz inondé (Sentinel-1, 10 m) ; feux (Sentinel-2, dNBR/dNDVI, 10 m) x WorldCover ;
         élevage GIEC Tier 1 / Tier 2 ; colonne atmosphérique Sentinel-5P.
 - N2O : engrais azotés FAOSTAT, GIEC 2006 Tier 1, cultures MODIS, pluie CHIRPS,
         irrigation (observée 2001-2015, puis projetée), affinage à 10 m (Sentinel-2, NDVI B4/B8).
 - CO2 : déforestation Hansen 2001-2024 x biomasse ESA CCI 2020 (GIEC : 0,47 et 44/12).

Lancement (dans ce dossier) :
    pip install -r requirements.txt
    earthengine authenticate
    uvicorn main:app --reload
puis http://127.0.0.1:8000
"""
import math
import os
import re
import json
import io
import zipfile
import urllib.request
from functools import lru_cache
from pathlib import Path

import ee
import shapefile
from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from cache_disque import CacheDisque
from donnees_contexte import charger_donnees_contexte
from donnees_faostat import charger_donnees_faostat

# =============================================================================
# 0. CONNEXION EARTH ENGINE
# =============================================================================
PROJET = os.environ.get("GEE_PROJECT", "rizplusci-pro")  # projet Google Cloud / GEE
CLE_COMPTE = os.environ.get("GEE_SERVICE_ACCOUNT_KEY")   # chemin d'un fichier JSON (hébergement)

try:
    if CLE_COMPTE:
        _creds = ee.ServiceAccountCredentials(None, CLE_COMPTE)
        ee.Initialize(_creds, project=PROJET or None)
    else:
        ee.Initialize(project=PROJET or None)
except Exception as _e:
    raise SystemExit(
        "\n[ERREUR] Connexion à Earth Engine impossible : " + str(_e) +
        "\n  1) Authentifiez-vous :  earthengine authenticate"
        "\n  2) Renseignez votre projet :  set GEE_PROJECT=votre-projet   (Windows)  /  export GEE_PROJECT=...  (Mac, Linux)"
        "\n  3) En hébergement : définissez GEE_SERVICE_ACCOUNT_KEY (chemin du fichier JSON du compte de service)\n")

# =============================================================================
# 1. PARAMÈTRES (mêmes valeurs que le script GEE)
# =============================================================================
VERSION = "1.2.0"
Y0, Y1 = 2000, 2024
VULN_REFERENCE_YEAR = 2024
GWP_CH4, GWP_N2O = 28, 265                      # PRG AR5, horizon 100 ans
CHEPTEL, N_FAO, FLAG = charger_donnees_faostat(
    Path(__file__).resolve().parent / "donnees", Y0, Y1
)

PAL_CH4 = ["ff2704", "ff9716", "ffef31"]
PAL_N2O = ["d90aff", "ab3dff", "c895ff"]
PAL_CO2 = ["1b0574", "0309bc", "0698ff"]

# ---- CH4 ----
RIZ_Y0, FIRE_Y0, S5P_Y0 = 2017, 2017, 2019
FLOOD_VV_DB = -16
MIN_FLOOD_MONTHS, MAX_FLOOD_MONTHS = 2, 9
MAX_SLOPE_DEG = 3
DAYS_PER_MONTH = 30
SFO = 1.0
SCEN = {
    "T1": {"nom": "Tier 1 désagrégé (GIEC 2019)", "EFC": 1.19},
    "T2prov": {"nom": "Tier 2 provisoire (littérature)", "EFC": 2.54},
}
SFW = {"continu": 1.00, "drain1": 0.71, "pluvial": 0.54}
VIS_CH4 = {"T1": {"min": 20, "max": 220}, "T2prov": {"min": 40, "max": 480}}
SEUIL_DNBR = 0.20
FEUX = {
    "savane": {"MB": 4.6, "Cf": 0.74, "EF_CH4": 2.3},
    "cultures": {"MB": 5.5, "Cf": 0.80, "EF_CH4": 2.7},
}
FOND_ATMO_REF_PPB = 1860

EF_ENT_T1 = {"bovins_laitiers": 46, "bovins_autres": 31, "ovins": 5, "caprins": 5, "porcins": 1}
EF_FUM_T1 = {"bovins_laitiers": 1, "bovins_autres": 1, "ovins": 0.20, "caprins": 0.22, "porcins": 2, "volailles": 0.02}

BOVINS_CAT = {
    "vaches_laitieres": dict(type_T1="bovins_laitiers", Cfi=0.386, sexe_C=0.8, part=0.18, poids_kg=250, poids_adulte_kg=250,
                             gain_kg_j=0, lait_kg_j=1.3, gras_pct=4.5, heures_travail_j=0, gestation_pct=65,
                             situation="paturage", DE_pct=55, Ym_pct=6.5, B0=0.10),
    "femelles_autres": dict(type_T1="bovins_autres", Cfi=0.322, sexe_C=0.8, part=0.34, poids_kg=210, poids_adulte_kg=250,
                            gain_kg_j=0.05, lait_kg_j=0, gras_pct=0, heures_travail_j=0, gestation_pct=0,
                            situation="paturage", DE_pct=55, Ym_pct=6.5, B0=0.10),
    "males_adultes": dict(type_T1="bovins_autres", Cfi=0.370, sexe_C=1.2, part=0.18, poids_kg=280, poids_adulte_kg=250,
                          gain_kg_j=0.05, lait_kg_j=0, gras_pct=0, heures_travail_j=1.0, gestation_pct=0,
                          situation="paturage", DE_pct=55, Ym_pct=6.5, B0=0.10),
    "jeunes": dict(type_T1="bovins_autres", Cfi=0.322, sexe_C=1.0, part=0.30, poids_kg=110, poids_adulte_kg=250,
                   gain_kg_j=0.15, lait_kg_j=0, gras_pct=0, heures_travail_j=0, gestation_pct=0,
                   situation="paturage", DE_pct=58, Ym_pct=6.5, B0=0.10),
}
CA = {"stalle": 0, "paturage": 0.17, "grand_paturage": 0.36}
MS_MCF_POND = (0.85 * 1.5 + 0.05 * 1.0 + 0.10 * 4.0) / 100

# ---- N2O ----
LC_LAST = 2023
IRR_Y0, IRR_Y1 = 2001, 2015
IRR_PATH = "users/deepakna/global_irrigation_maps/"
IRR_STATE = {"ok": True}                      # passe à False si la carte d'irrigation est inaccessible
RAIN_MM = 1000
S2_Y0, S2_Y1 = 2019, 2024
W_MAX, LOC_RADIUS, ZOOM_10M = 5, 3000, 10
VMAX_N2O = 4
EF1, FRAC_GASF, EF4, FRAC_LEACH, EF5 = 0.01, 0.10, 0.010, 0.30, 0.0075
TO_N2O = 44 / 28

# ---- CO2 ----
C_FRAC, F_CO2 = 0.47, 44 / 12

# ---- Zones ----
NOM_NAT = "Côte d'Ivoire (national)"
SP_ASSET = os.environ.get("SP_ASSET", "")        # asset des sous-préfectures (facultatif)
SP_NOM = os.environ.get("SP_NOM", "NOM_SP")
ADM3_GEOBOUNDARY_URL = (
    "https://www.geoboundaries.org/data/snapshots/"
    "1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/"
    "gbOpen/CIV/ADM3/geoBoundaries-CIV-ADM3_simplified.geojson"
)


@lru_cache(maxsize=1)
def charger_adm3_publique():
    requete = urllib.request.Request(
        ADM3_GEOBOUNDARY_URL,
        headers={"User-Agent": "GES-Agriculture-Cote-d-Ivoire/1.0"},
    )
    with urllib.request.urlopen(requete, timeout=30) as reponse:
        data = json.loads(reponse.read().decode("utf-8"))
    for feature in data.get("features", []):
        properties = feature.setdefault("properties", {})
        nom = properties.get("shapeName", "")
        try:
            nom = nom.encode("latin1").decode("utf-8")
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
        properties[SP_NOM] = nom
    return ee.FeatureCollection(data)


SP_ON = True

# =============================================================================
# 2. JEUX DE DONNÉES
# =============================================================================
CIV = ee.FeatureCollection("FAO/GAUL/2015/level0").filterBounds(ee.Geometry.Point([-5.55, 7.54]))
ADM2 = ee.FeatureCollection("FAO/GAUL/2025/level2").filter(ee.Filter.eq("ISO3_CODE", "CIV"))
ADM1 = ee.FeatureCollection("FAO/GAUL/2025/level1").filter(ee.Filter.eq("ISO3_CODE", "CIV"))
SP = ee.FeatureCollection(SP_ASSET) if SP_ASSET else charger_adm3_publique()

S1 = ee.ImageCollection("COPERNICUS/S1_GRD")
S2 = ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
S5P_CH4 = ee.ImageCollection("COPERNICUS/S5P/OFFL/L3_CH4")
WC = ee.ImageCollection("ESA/WorldCover/v200").first().select("Map")
SLOPE = ee.Terrain.slope(ee.Image("USGS/SRTMGL1_003"))
WDPA = ee.FeatureCollection("WCMC/WDPA/current/polygons")

lcCol = ee.ImageCollection("MODIS/061/MCD12Q1").select("LC_Type1")
LC_PROJ = lcCol.first().projection()
chirps = ee.ImageCollection("UCSB-CHG/CHIRPS/PENTAD").select("precipitation")
MOD11A2 = ee.ImageCollection("MODIS/061/MOD11A2")
MOD13Q1 = ee.ImageCollection("MODIS/061/MOD13Q1")
GSW = ee.Image("JRC/GSW1_4/GlobalSurfaceWater")
haImg = ee.Image.pixelArea().divide(10000)          # surface du pixel en ha

hansen = ee.Image("UMD/hansen/global_forest_change_2024_v1_12")
lossYear = hansen.select("lossyear")
dataMask = hansen.select("datamask")
forest2000_raw = hansen.select("treecover2000").gte(30).And(dataMask.eq(1))
agb_raw = ee.Image("ESA/CCI/Above_Ground_Biomass/V6_0/2020").select("agb")
projAGB = agb_raw.projection()

# =============================================================================
# 3. OUTILS
# =============================================================================
def est_occupe(err):
    """Erreur de quota / concurrence Earth Engine."""
    return bool(re.search(r"too many requests|concurren|429|quota|rate limit", str(err), re.I))


def erreur_gee(e):
    """Transforme une erreur Earth Engine en HTTPException lisible."""
    if isinstance(e, HTTPException):
        return e
    if est_occupe(e):
        return HTTPException(429, "Limite de requêtes Earth Engine atteinte : nouvelle tentative bientôt.")
    return HTTPException(502, "Erreur Earth Engine : " + str(e))


@lru_cache(maxsize=64)
def get_zone(region="national", dept="", sp=""):
    """Zone d'étude : niveau 0 pays, 1 région, 2 département, 3 sous-préfecture."""
    if not region or region == "national":
        return {"level": 0, "geom": CIV.geometry(), "fc": CIV, "name": NOM_NAT}
    reg_fc = ADM2.filter(ee.Filter.eq("GAUL1_NAME", region))
    if not dept:
        return {"level": 1, "geom": reg_fc.geometry(), "fc": reg_fc, "name": "Région " + region}
    d_fc = ADM2.filter(ee.Filter.eq("GAUL2_CODE", int(dept)))
    if SP_ON and sp:
        sp_fc = SP.filter(ee.Filter.eq(SP_NOM, sp)).filterBounds(d_fc.geometry())
        return {"level": 3, "geom": sp_fc.geometry(), "fc": sp_fc, "name": "Sous-préfecture " + sp}
    return {"level": 2, "geom": d_fc.geometry(), "fc": d_fc, "name": "Département (code " + dept + ")"}


def stat_scale(level):
    return 250 if level == 0 else (30 if level == 1 else 10)


def tuile(img, vis):
    return img.getMapId(vis)["tile_fetcher"].url_format


# =============================================================================
# 4. ÉLEVAGE (calcul national, sans Earth Engine)
# =============================================================================
def calc_bovin(c):
    DE = c["DE_pct"]
    NEm = c["Cfi"] * math.pow(c["poids_kg"], 0.75)
    NEa = CA[c["situation"]] * NEm
    NEl = c["lait_kg_j"] * (1.47 + 0.40 * c["gras_pct"])
    NEw = 0.10 * NEm * c["heures_travail_j"]
    NEp = 0.10 * NEm * c["gestation_pct"] / 100
    NEg = (22.02 * math.pow(c["poids_kg"] / (c["sexe_C"] * c["poids_adulte_kg"]), 0.75)
           * math.pow(c["gain_kg_j"], 1.097)) if c["gain_kg_j"] > 0 else 0
    REM = 1.123 - 4.092e-3 * DE + 1.126e-5 * DE * DE - 25.4 / DE
    REG = 1.164 - 5.160e-3 * DE + 1.308e-5 * DE * DE - 37.4 / DE
    GE = ((NEm + NEa + NEl + NEw + NEp) / REM + NEg / REG) / (DE / 100)
    EFe = GE * c["Ym_pct"] / 100 * 365 / 55.65
    VS = GE * (1 - DE / 100 + 0.04) * (1 - 0.08) / 18.45
    EFf = VS * 365 * c["B0"] * 0.67 * MS_MCF_POND
    return {"EF_ent": EFe, "EF_fum": EFf}


BOV = {k: calc_bovin(v) for k, v in BOVINS_CAT.items()}


def elevage_national(year):
    """Émissions nationales de l'élevage (t CH4), Tier 1 et Tier 2."""
    bov, ovi, cap, por, vol = CHEPTEL[year]
    eff = {"ovins": ovi, "caprins": cap, "porcins": por, "volailles": vol}
    ent1 = fum1 = ent2 = fum2 = 0.0
    for k, cat in BOVINS_CAT.items():
        head = bov * cat["part"]
        ent1 += head * EF_ENT_T1[cat["type_T1"]] / 1000
        fum1 += head * EF_FUM_T1[cat["type_T1"]] / 1000
        ent2 += head * BOV[k]["EF_ent"] / 1000
        fum2 += head * BOV[k]["EF_fum"] / 1000
    for sp, n in eff.items():
        if sp != "volailles":
            e = n * EF_ENT_T1[sp] / 1000
            ent1 += e
            ent2 += e
        f = n * EF_FUM_T1[sp] / 1000
        fum1 += f
        fum2 += f
    return {"ent_T1": ent1, "ent_T2": ent2, "fum_T1": fum1, "fum_T2": fum2}


# =============================================================================
# 5. FONCTIONS GÉOSPATIALES : CH4
# =============================================================================
def mask_s2_nuages(img):
    scl = img.select("SCL")
    propre = scl.neq(3).And(scl.neq(8)).And(scl.neq(9)).And(scl.neq(10)).And(scl.neq(11))
    return img.updateMask(propre)


def detecter_feux_10m(annee, geom, seuil_dnbr):
    """Surfaces brûlées à 10 m (dNBR/dNDVI), séparées savane / cultures."""
    debut = ee.Date.fromYMD(annee, 1, 1)
    fin = debut.advance(1, "year")

    def ajoute(img):
        nbr = img.normalizedDifference(["B8", "B12"]).rename("NBR")
        ndvi = img.normalizedDifference(["B8", "B4"]).rename("NDVI")
        return img.addBands([nbr, ndvi])

    col = (S2.filterBounds(geom).filterDate(debut, fin)
           .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 70))
           .map(mask_s2_nuages).map(ajoute))
    nbr_max = col.select("NBR").reduce(ee.Reducer.percentile([75])).rename("nbr_max")
    nbr_min = col.select("NBR").reduce(ee.Reducer.percentile([15])).rename("nbr_min")
    ndvi_max = col.select("NDVI").reduce(ee.Reducer.percentile([75])).rename("ndvi_max")
    ndvi_min = col.select("NDVI").reduce(ee.Reducer.percentile([15])).rename("ndvi_min")
    d_nbr = nbr_max.subtract(nbr_min).rename("dNBR")
    d_ndvi = ndvi_max.subtract(ndvi_min).rename("dNDVI")
    brule = d_nbr.gt(seuil_dnbr).And(d_ndvi.gt(0.15)).And(nbr_min.lt(0.10)).selfMask()
    return {
        "savFeux10m": brule.And(WC.eq(30)).selfMask(),    # WorldCover 30 = prairies
        "crpFeux10m": brule.And(WC.eq(40)).selfMask(),    # WorldCover 40 = cultures
    }


def calculer_riz_annee(annee, geom, efc):
    """Masque du riz, durée d'inondation et CH4 par hectare pour une année."""
    debut = ee.Date.fromYMD(annee, 1, 1)
    fin = debut.advance(1, "year")
    col_s1 = (S1.filterBounds(geom).filterDate(debut, fin)
              .filter(ee.Filter.eq("instrumentMode", "IW"))
              .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV")))
    mensuel = []
    for m in range(1, 13):
        d0 = ee.Date.fromYMD(annee, m, 1)
        col_m = col_s1.select("VV").filterDate(d0, d0.advance(1, "month"))
        mensuel.append(ee.Image(ee.Algorithms.If(
            col_m.size().gt(0), col_m.median().lt(FLOOD_VV_DB), ee.Image(0)
        )).unmask(0).rename("f"))
    mois_inondes = (ee.ImageCollection.fromImages(mensuel).sum()
                    .focalMedian(30, "circle", "meters").rename("mois_inondes"))
    cand = WC.eq(40).Or(WC.eq(30))
    prot = ee.Image().byte().paint(WDPA.filterBounds(geom), 1).unmask(0)     # aires protégées exclues
    riz_mask = (cand.And(prot.Not()).And(SLOPE.lt(MAX_SLOPE_DEG))
                .And(mois_inondes.gte(MIN_FLOOD_MONTHS)).And(mois_inondes.lte(MAX_FLOOD_MONTHS)))
    sfw = (ee.Image(SFW["pluvial"]).where(mois_inondes.gte(3), SFW["drain1"])
           .where(mois_inondes.gte(5), SFW["continu"]))
    jours = mois_inondes.multiply(DAYS_PER_MONTH)
    ch4_ha = sfw.multiply(jours).multiply(efc * SFO).updateMask(riz_mask).rename("ch4_kg_ha_an")
    return {"rizMask": riz_mask, "ch4Ha": ch4_ha, "sfwImg": sfw, "jours": jours}


def obtenir_atmo_s5p_annee(annee, geom):
    """Colonne moyenne annuelle de CH4 (ppb) ; image vide si aucune donnée."""
    debut = ee.Date.fromYMD(annee, 1, 1)
    col = (S5P_CH4.filterBounds(geom).filterDate(debut, debut.advance(1, "year"))
           .select("CH4_column_volume_mixing_ratio_dry_air"))
    return ee.Image(ee.Algorithms.If(
        col.size().gt(0), col.mean().rename("ch4_atmo_ppb"),
        ee.Image.constant(0).selfMask().rename("ch4_atmo_ppb")))


# =============================================================================
# 6. FONCTIONS GÉOSPATIALES : N2O ET CO2
# =============================================================================
def lc_year_of(year):
    return max(2001, min(LC_LAST, year))


def crop_mask_of(year):
    ly = lc_year_of(year)
    lc = lcCol.filterDate(f"{ly}-01-01", f"{ly + 1}-01-01").first()
    return lc.eq(12).Or(lc.eq(14))


def rain_of(year):
    return chirps.filterDate(f"{year}-01-01", f"{year + 1}-01-01").sum()


def irr_of(year):
    return ee.Image(IRR_PATH + str(year)).select(0).unmask(0).eq(2)


def s2_year(year):
    return max(S2_Y0, min(S2_Y1, year))


def ndvi10_of(year, geom):
    sy = s2_year(year)

    def prep(im):
        scl = im.select("SCL")
        ok = scl.neq(1).And(scl.neq(3)).And(scl.neq(8)).And(scl.neq(9)).And(scl.neq(10)).And(scl.neq(11))
        return im.updateMask(ok).select(["B4", "B8"]).divide(10000)

    p10 = S2.filterBounds(geom).first().select("B8").projection()
    col = (S2.filterBounds(geom).filterDate(f"{sy}-01-01", f"{sy + 1}-01-01")
           .filter(ee.Filter.lt("CLOUDY_PIXEL_PERCENTAGE", 60)).map(prep))
    return (col.median().normalizedDifference(["B8", "B4"])
            .unmask(0.05).max(0.05).setDefaultProjection(p10).rename("ndvi"))


def weight10_of(year, geom):
    """Poids de répartition à 10 m : NDVI / NDVI moyen à 500 m (plafonné à W_MAX)."""
    ndvi = ndvi10_of(year, geom)
    mean500 = (ndvi.reduceResolution(reducer=ee.Reducer.mean(), maxPixels=4096, bestEffort=True)
               .reproject(crs=LC_PROJ))
    return ndvi.divide(mean500).min(W_MAX).rename("w")


def n2o_images_of(year, kgn, geom, irr_ok):
    """Images N2O (kg/ha) à 500 m et à 10 m. kgn = azote (kg N) par hectare cultivé."""
    facteur_base = (EF1 + FRAC_GASF * EF4) * TO_N2O
    facteur_leach = FRAC_LEACH * EF5 * TO_N2O
    wet = rain_of(year).gt(RAIN_MM)
    if irr_ok and IRR_Y0 <= year <= IRR_Y1:
        wet = wet.Or(irr_of(year))
    n500 = (wet.multiply(kgn * facteur_leach).add(kgn * facteur_base)
            .updateMask(crop_mask_of(year)).clip(geom).rename("N2O_kg_ha"))
    n10 = n500.multiply(weight10_of(year, geom)).rename("N2O_kg_ha")
    return n500, n10


def crop_bands(y, with_irr):
    crop_ha = haImg.updateMask(crop_mask_of(y)).unmask(0)
    wet_rain = rain_of(y).gt(RAIN_MM)
    bands = [crop_ha.rename("crop"), crop_ha.updateMask(wet_rain).unmask(0).rename("crop_rain")]
    if with_irr:
        bands.append(crop_ha.updateMask(wet_rain.Or(irr_of(y))).unmask(0).rename("crop_wet"))
    return ee.Image.cat(bands)


def forest2000_of(geom):
    return forest2000_raw.clip(geom)


def agb_of(geom):
    return agb_raw.clip(geom)


# =============================================================================
# 7. CALCULS PAR ANNÉE (un seul getInfo() par adresse d'API)
# =============================================================================
@lru_cache(maxsize=512)
def _cultures(annee, region, dept, sp, avec_irr):
    z = get_zone(region, dept, sp)
    img = crop_bands(annee, avec_irr)
    return ee.Dictionary(img.reduceRegion(
        reducer=ee.Reducer.sum(), geometry=z["geom"], crs=LC_PROJ, scale=463.3127165,
        maxPixels=1e13, tileScale=8)).getInfo()


@lru_cache(maxsize=512)
def _co2(annee, region, dept, sp):
    z = get_zone(region, dept, sp)
    perte = lossYear.eq(annee - 2000).And(forest2000_of(z["geom"]))
    frac = perte.reduceResolution(reducer=ee.Reducer.mean(), maxPixels=1024).reproject(crs=projAGB)
    bio = agb_of(z["geom"]).multiply(haImg).multiply(frac)
    img = ee.Image.cat([
        frac.multiply(haImg).rename("ha"),
        bio.rename("bio"),
        bio.multiply(C_FRAC).rename("carb"),
        bio.multiply(C_FRAC).multiply(F_CO2).rename("co2"),
    ])
    return ee.Dictionary(img.reduceRegion(
        reducer=ee.Reducer.sum(), geometry=z["geom"], scale=100, maxPixels=1e13, tileScale=4)).getInfo()


@lru_cache(maxsize=512)
def _riz(annee, region, dept, sp):
    z = get_zone(region, dept, sp)
    r = calculer_riz_annee(annee, z["geom"], 1)           # efc = 1 : le scénario est appliqué côté navigateur
    riz_ha = haImg.updateMask(r["rizMask"]).unmask(0).rename("riz_ha")
    riz_t = (haImg.updateMask(r["rizMask"]).multiply(r["sfwImg"]).multiply(r["jours"])
             .multiply(SFO / 1000).unmask(0).rename("riz_t"))
    return ee.Dictionary(ee.Image.cat([riz_ha, riz_t]).reduceRegion(
        reducer=ee.Reducer.sum(), geometry=z["geom"], scale=stat_scale(z["level"]),
        maxPixels=1e13, tileScale=8)).getInfo()


@lru_cache(maxsize=512)
def _feux(annee, region, dept, sp):
    z = get_zone(region, dept, sp)
    f = detecter_feux_10m(annee, z["geom"], SEUIL_DNBR)
    img = ee.Image.cat([
        haImg.updateMask(f["savFeux10m"]).unmask(0).rename("sav_ha"),
        haImg.updateMask(f["crpFeux10m"]).unmask(0).rename("crp_ha"),
    ])
    return ee.Dictionary(img.reduceRegion(
        reducer=ee.Reducer.sum(), geometry=z["geom"], scale=stat_scale(z["level"]),
        maxPixels=1e13, tileScale=8)).getInfo()


@lru_cache(maxsize=512)
def _atmo(annee, region, dept, sp):
    z = get_zone(region, dept, sp)
    gz = z["geom"] if z["level"] == 0 else z["geom"].buffer(5000)   # tampon de 5 km sur les petites zones
    return ee.Dictionary(obtenir_atmo_s5p_annee(annee, gz).reduceRegion(
        reducer=ee.Reducer.mean(), geometry=gz, scale=7000, maxPixels=1e10)).getInfo()


# =============================================================================
# 8. APPLICATION FASTAPI
# =============================================================================
app = FastAPI(title="GES et agriculture - Côte d'Ivoire 2000-2024", version=VERSION)
# Ordre : le cache est ajouté en premier (interne), la compression en dernier (externe).
if os.environ.get("GES_CACHE", "1") != "0":
    app.add_middleware(CacheDisque, dossier=Path(__file__).resolve().parent / "cache")
app.add_middleware(GZipMiddleware, minimum_size=1000)

TAILLE_MAX_EXPORT = 25 * 1024 * 1024


@app.middleware("http")
async def limiter_export(request, call_next):
    """Refuse un corps d'export Shapefile trop volumineux (protection du serveur)."""
    if request.url.path == "/api/export_shp":
        taille = request.headers.get("content-length", "")
        if taille.isdigit() and int(taille) > TAILLE_MAX_EXPORT:
            return JSONResponse({"detail": "Export trop volumineux (25 Mo maximum)."}, status_code=413)
    return await call_next(request)


@app.get("/api/health")
def api_health():
    """Test de bon fonctionnement (hébergeur, supervision)."""
    return {"statut": "ok", "version": VERSION, "periode": [Y0, Y1], "projet_gee_renseigne": bool(PROJET)}


@app.get("/api/donnees_contexte")
def api_donnees_contexte():
    """Indicateurs de contexte nationaux, régions d'enquête et événements rapportés."""
    try:
        return charger_donnees_contexte()
    except (FileNotFoundError, ValueError) as e:
        raise HTTPException(500, f"Données contextuelles indisponibles : {e}") from e


def verifier_annee(annee, debut=Y0):
    if annee < debut or annee > Y1:
        raise HTTPException(422, f"Année hors période ({debut}-{Y1}).")


@app.get("/api/config")
def api_config():
    """Paramètres et constantes que le navigateur utilise pour les calculs légers."""
    elev = {str(y): elevage_national(y) for y in range(Y0, Y1 + 1)}
    return {
        "Y0": Y0, "Y1": Y1, "GWP_CH4": GWP_CH4, "GWP_N2O": GWP_N2O,
        "RIZ_Y0": RIZ_Y0, "FIRE_Y0": FIRE_Y0, "S5P_Y0": S5P_Y0,
        "SCEN": SCEN, "FEUX": FEUX, "FOND_ATMO_REF_PPB": FOND_ATMO_REF_PPB,
        "IRR_Y0": IRR_Y0, "IRR_Y1": IRR_Y1, "IRR_OK": IRR_STATE["ok"],
        "RAIN_MM": RAIN_MM, "LOC_RADIUS": LOC_RADIUS, "ZOOM_10M": ZOOM_10M, "VMAX_N2O": VMAX_N2O,
        "EF1": EF1, "FRAC_GASF": FRAC_GASF, "EF4": EF4, "FRAC_LEACH": FRAC_LEACH, "EF5": EF5,
        "TO_N2O": TO_N2O, "N_FAO": N_FAO, "FLAG": FLAG, "ELEVAGE": elev,
        "PAL_CH4": PAL_CH4, "PAL_N2O": PAL_N2O, "PAL_CO2": PAL_CO2,
        "SEUIL_DNBR": SEUIL_DNBR, "SP_ON": SP_ON, "NOM_NAT": NOM_NAT,
    }


@lru_cache(maxsize=1)
def _regions():
    return ADM2.aggregate_array("GAUL1_NAME").distinct().sort().getInfo()


@app.get("/api/zones")
def api_zones():
    """Liste des régions (ADM1) déduite des départements GAUL 2025."""
    try:
        return {"regions": _regions()}
    except Exception as e:
        raise erreur_gee(e)


@lru_cache(maxsize=64)
def _departements(region):
    def lib(f):
        return f.set("nom_choix", ee.String(f.get("GAUL2_NAME")).cat(" / ").cat(ee.String(f.get("GAUL1_NAME"))))
    fc = ADM2.filter(ee.Filter.eq("GAUL1_NAME", region)).map(lib)
    noms = fc.aggregate_array("nom_choix").getInfo()
    codes = fc.aggregate_array("GAUL2_CODE").getInfo()
    return sorted([{"label": n, "code": str(int(c))} for n, c in zip(noms, codes)], key=lambda d: d["label"])


@app.get("/api/departements")
def api_departements(region: str):
    try:
        return {"departements": _departements(region)}
    except Exception as e:
        raise erreur_gee(e)


@lru_cache(maxsize=64)
def _sous_prefectures(dept):
    d_geom = ADM2.filter(ee.Filter.eq("GAUL2_CODE", int(dept))).geometry()
    fc = SP.filterBounds(d_geom).map(lambda f: f.set("_in", ee.Number(ee.Algorithms.If(
        d_geom.contains(f.geometry().centroid(100), 100), 1, 0)))).filter(ee.Filter.eq("_in", 1))
    return sorted(fc.aggregate_array(SP_NOM).getInfo())


@app.get("/api/sousprefectures")
def api_sous_prefectures(dept: str):
    if not SP_ON:
        return {"sousprefectures": []}
    try:
        return {"sousprefectures": _sous_prefectures(dept)}
    except Exception as e:
        raise erreur_gee(e)


@lru_cache(maxsize=64)
def _limite(region, dept, sp):
    z = get_zone(region, dept, sp)
    erreur = {0: 500, 1: 200, 2: 50, 3: 20}[z["level"]]
    return z["geom"].simplify(erreur).getInfo()


@app.get("/api/limite")
def api_limite(region: str = "national", dept: str = "", sp: str = ""):
    """Contour de la zone d'étude (GeoJSON)."""
    try:
        return {"geometry": _limite(region, dept, sp), "level": get_zone(region, dept, sp)["level"],
                "name": get_zone(region, dept, sp)["name"]}
    except Exception as e:
        raise erreur_gee(e)


@app.get("/api/cultures")
def api_cultures(annee: int, region: str = "national", dept: str = "", sp: str = ""):
    """Surfaces de cultures MODIS (ha) : total, zone pluvieuse et, si possible, irriguée."""
    verifier_annee(annee)
    avec_irr = IRR_STATE["ok"] and IRR_Y0 <= annee <= IRR_Y1
    try:
        try:
            v = _cultures(annee, region, dept, sp, avec_irr)
        except Exception as e:
            if est_occupe(e) or not avec_irr:
                raise
            IRR_STATE["ok"] = False                 # carte d'irrigation inaccessible : on continue sans
            avec_irr = False
            v = _cultures(annee, region, dept, sp, False)
    except Exception as e:
        raise erreur_gee(e)
    return {"annee": annee, "valeurs": v, "irr_ok": IRR_STATE["ok"]}


@app.get("/api/co2")
def api_co2(annee: int, region: str = "national", dept: str = "", sp: str = ""):
    """CO2 de la déforestation (Hansen x biomasse ESA CCI)."""
    verifier_annee(annee, 2001)
    try:
        return {"annee": annee, "valeurs": _co2(annee, region, dept, sp)}
    except Exception as e:
        raise erreur_gee(e)


@app.get("/api/riz")
def api_riz(annee: int, region: str = "national", dept: str = "", sp: str = ""):
    """Riz inondé : surface (ha) et base d'émission (le scénario est appliqué dans le navigateur)."""
    verifier_annee(annee, RIZ_Y0)
    try:
        return {"annee": annee, "valeurs": _riz(annee, region, dept, sp)}
    except Exception as e:
        raise erreur_gee(e)


@app.get("/api/feux")
def api_feux(annee: int, region: str = "national", dept: str = "", sp: str = ""):
    """Surfaces brûlées (savane et cultures)."""
    verifier_annee(annee, FIRE_Y0)
    try:
        return {"annee": annee, "valeurs": _feux(annee, region, dept, sp)}
    except Exception as e:
        raise erreur_gee(e)


@app.get("/api/atmo")
def api_atmo(annee: int, region: str = "national", dept: str = "", sp: str = ""):
    """CH4 atmosphérique Sentinel-5P (moyenne de la zone, ppb)."""
    verifier_annee(annee, S5P_Y0)
    try:
        return {"annee": annee, "valeurs": _atmo(annee, region, dept, sp)}
    except Exception as e:
        raise erreur_gee(e)


@app.get("/api/elevage")
def api_elevage():
    return {str(y): elevage_national(y) for y in range(Y0, Y1 + 1)}


# ---- Couches de carte (tuiles) ----
def _classes(titre, mini, maxi, palette, unite, opacity=1.0):
    return {"titre": titre, "min": mini, "max": maxi, "palette": palette, "unite": unite}


@lru_cache(maxsize=128)
def _couches(gaz, a, b, region, dept, sp, scen, feux, atmo, feux_carte, kgn, irr_ok):
    z = get_zone(region, dept, sp)
    geom = z["geom"]
    L = []
    if gaz == "co2":
        lo, hi = max(1, a - 2000), max(1, b - 2000)
        forest = forest2000_of(geom)
        perte = lossYear.gte(lo).And(lossYear.lte(hi)).And(forest)
        tt = f"{a}-{b}" if a != b else str(b)
        loss_map = lossYear.updateMask(perte).clip(geom)
        frac = perte.reduceResolution(reducer=ee.Reducer.mean(), maxPixels=1024).reproject(crs=projAGB)
        co2_img = agb_of(geom).multiply(haImg).multiply(frac).multiply(C_FRAC * F_CO2).clip(geom)
        L.append({"id": "co2", "nom": f"CO2 : émissions potentielles {tt}", "visible": True, "opacite": 1,
                  "url": tuile(co2_img.updateMask(co2_img.gt(0)), {"min": 0, "max": 150, "palette": PAL_CO2}),
                  "legende": _classes("CO2 : émissions potentielles", 0, 150, PAL_CO2, "t CO2 par pixel")})
        hi2 = max(hi, lo + 1)
        L.append({"id": "co2an", "nom": f"CO2 : année de déforestation {tt}", "visible": False, "opacite": 1,
                  "url": tuile(loss_map, {"min": lo, "max": hi2, "palette": PAL_CO2}),
                  "legende": _classes("CO2 : année de déforestation", 2000 + lo, 2000 + hi2, PAL_CO2, "année")})
    elif gaz == "n2o":
        n500, n10 = n2o_images_of(b, kgn, geom, irr_ok)
        vis = {"min": 0, "max": VMAX_N2O, "palette": PAL_N2O}
        leg = _classes("N2O engrais azotés", 0, VMAX_N2O, PAL_N2O, "kg N2O/ha")
        L.append({"id": "n2o500", "nom": f"N2O engrais {b} (500 m)", "visible": True, "opacite": 1,
                  "url": tuile(n500, vis), "legende": leg, "echelle": "500"})
        L.append({"id": "n2o10", "nom": f"N2O engrais {b} (10 m)", "visible": True, "opacite": 1,
                  "url": tuile(n10, vis), "legende": leg, "echelle": "10"})
    elif gaz == "ch4":
        efc = SCEN[scen]["EFC"]
        vis = VIS_CH4[scen]
        if atmo and b >= S5P_Y0:
            L.append({"id": "atmo", "nom": f"CH4 atmosphérique S5P {b} (ppb)", "visible": True, "opacite": 0.45,
                      "url": tuile(obtenir_atmo_s5p_annee(b, geom).clip(geom),
                                   {"min": 1830, "max": 1940, "palette": PAL_CH4}),
                      "legende": _classes("CH4 atmosphérique (S5P)", 1830, 1940, PAL_CH4, "ppb")})
        if b >= RIZ_Y0:
            rz = calculer_riz_annee(b, geom, efc)
            L.append({"id": "rizmask", "nom": f"Riz inondé {b} (10 m)", "visible": False, "opacite": 1,
                      "url": tuile(rz["rizMask"].selfMask().clip(geom), {"palette": ["ffef31"]}),
                      "legende": {"titre": "Riz inondé", "classes": [{"color": "ffef31", "label": "rizière détectée"}]}})
            L.append({"id": "rizch4", "nom": f"CH4 riz 10 m {b} ({scen}, kg/ha/an)", "visible": True, "opacite": 0.92,
                      "url": tuile(rz["ch4Ha"].focalMax(15, "circle", "meters").clip(geom),
                                   {"min": vis["min"], "max": vis["max"], "palette": PAL_CH4}),
                      "legende": _classes("CH4 du riz inondé", vis["min"], vis["max"], PAL_CH4, "kg CH4/ha/an")})
        if feux and b >= FIRE_Y0:
            f = detecter_feux_10m(b, geom, SEUIL_DNBR)
            L.append({"id": "feuxsav", "nom": f"Feux savane 10 m {b}", "visible": feux_carte, "opacite": 1,
                      "url": tuile(f["savFeux10m"].clip(geom), {"palette": ["ff9716"]}),
                      "legende": {"titre": "Feux 10 m", "classes": [{"color": "ff9716", "label": "savane brûlée"}]}})
            L.append({"id": "feuxcrp", "nom": f"Feux cultures 10 m {b}", "visible": feux_carte, "opacite": 1,
                      "url": tuile(f["crpFeux10m"].clip(geom), {"palette": ["ff2704"]}),
                      "legende": {"titre": "Feux 10 m", "classes": [{"color": "ff2704", "label": "cultures brûlées"}]}})
    return L


@app.get("/api/couches")
def api_couches(gaz: str, a: int, b: int, region: str = "national", dept: str = "", sp: str = "",
                scen: str = "T1", feux: bool = True, atmo: bool = False, feux_carte: bool = False,
                kgn: float = 0.0):
    """Adresses de tuiles Leaflet d'un gaz pour l'année de fin (b) ; a = début (CO2 en cumul)."""
    if gaz not in ("co2", "n2o", "ch4") or scen not in SCEN:
        raise HTTPException(422, "Paramètre gaz ou scénario inconnu.")
    verifier_annee(b)
    if gaz == "n2o" and kgn <= 0:
        raise HTTPException(422, "N2O : la surface cultivée de cette année n'est pas encore calculée.")
    try:
        return {"couches": _couches(gaz, a, b, region, dept, sp, scen, feux, atmo, feux_carte,
                                    round(kgn, 4), IRR_STATE["ok"])}
    except Exception as e:
        raise erreur_gee(e)


# ---- Analyse au clic ----
@app.get("/api/point_ch4")
def api_point_ch4(lon: float, lat: float, annee: int, region: str = "national", dept: str = "",
                  sp: str = "", scen: str = "T1"):
    """CH4 au point cliqué : riz à 10 m et colonne S5P."""
    verifier_annee(annee)
    z = get_zone(region, dept, sp)
    pt = ee.Geometry.Point([lon, lat])
    parts = {}
    try:
        if annee >= RIZ_Y0:
            rz = calculer_riz_annee(annee, z["geom"], SCEN[scen]["EFC"])
            parts["riz"] = rz["ch4Ha"].unmask(0).reduceRegion(
                reducer=ee.Reducer.mean(), geometry=pt, scale=10).get("ch4_kg_ha_an")
        if annee >= S5P_Y0:
            parts["ppb"] = obtenir_atmo_s5p_annee(annee, z["geom"]).reduceRegion(
                reducer=ee.Reducer.mean(), geometry=pt, scale=7000).get("ch4_atmo_ppb")
        d = ee.Dictionary(parts).getInfo() if parts else {}
    except Exception as e:
        raise erreur_gee(e)
    return {"annee": annee, "riz": d.get("riz"), "ppb": d.get("ppb")}


@app.get("/api/point_n2o")
def api_point_n2o(lon: float, lat: float, annee: int, kgn: float, region: str = "national",
                  dept: str = "", sp: str = ""):
    """N2O autour du point cliqué : comparaison 10 m / 500 m dans un rayon de LOC_RADIUS."""
    verifier_annee(annee)
    if kgn <= 0:
        raise HTTPException(422, "N2O : données pas encore prêtes pour cette année.")
    z = get_zone(region, dept, sp)
    pt = ee.Geometry.Point([lon, lat])
    zone_loc = pt.buffer(LOC_RADIUS).intersection(z["geom"], ee.ErrorMargin(100))
    try:
        n500, n10 = n2o_images_of(annee, kgn, z["geom"], IRR_STATE["ok"])
        crop_ha = haImg.updateMask(crop_mask_of(annee)).unmask(0)
        stack = ee.Image.cat([
            n500.multiply(haImg).unmask(0).rename("kg500"),
            n10.multiply(haImg).unmask(0).rename("kg10"),
            crop_ha.rename("crop_ha"),
            haImg.updateMask(n10.gt(VMAX_N2O)).unmask(0).rename("hot_ha"),
        ])
        v = ee.Dictionary(stack.reduceRegion(
            reducer=ee.Reducer.sum(), geometry=zone_loc, scale=10, maxPixels=1e9, tileScale=4)).getInfo()
    except Exception as e:
        raise erreur_gee(e)
    return {"annee": annee, "rayon_km": LOC_RADIUS / 1000, "valeurs": v}


# ---- Classement des sous-zones ----
def niveau_collection(niv, zone):
    if niv == "adm1":
        fc, champ = ADM1, "GAUL1_NAME"
    elif niv == "adm2":
        fc, champ = ADM2, "GAUL2_NAME"
    else:
        if not SP_ON:
            return None
        fc, champ = SP, SP_NOM
    if zone["level"] != 0:
        g = zone["geom"]
        fc = fc.filterBounds(g).map(lambda f: f.set("_in", ee.Number(ee.Algorithms.If(
            g.contains(f.geometry().centroid(100), 100), 1, 0)))).filter(ee.Filter.eq("_in", 1))
    return fc.map(lambda f: f.setMulti({"nom": f.get(champ), "export_id": f.id()}))


def rank_stack(y, geom, efc):
    B = [ee.Image.pixelArea().divide(1e6).rename("km2"),
         haImg.updateMask(crop_mask_of(y)).unmask(0).rename("crop_ha")]
    if y >= RIZ_Y0:
        r = calculer_riz_annee(y, geom, efc)
        B.append(haImg.updateMask(r["rizMask"]).multiply(r["sfwImg"]).multiply(r["jours"])
                 .multiply(efc * SFO / 1000).unmask(0).rename("riz_t"))
        B.append(haImg.updateMask(r["rizMask"]).unmask(0).rename("riz_ha"))
    else:
        B += [ee.Image(0).rename("riz_t"), ee.Image(0).rename("riz_ha")]
    if y >= FIRE_Y0:
        f = detecter_feux_10m(y, geom, SEUIL_DNBR)
        B.append(haImg.updateMask(f["savFeux10m"]).unmask(0).rename("sav_ha"))
        B.append(haImg.updateMask(f["crpFeux10m"]).unmask(0).rename("crp_ha"))
    else:
        B += [ee.Image(0).rename("sav_ha"), ee.Image(0).rename("crp_ha")]
    if y >= 2001:
        perte = lossYear.eq(y - 2000).And(forest2000_of(geom))
        frac = perte.reduceResolution(reducer=ee.Reducer.mean(), maxPixels=1024).reproject(crs=projAGB)
        bio = agb_of(geom).multiply(haImg).multiply(frac)
        B.append(frac.multiply(haImg).rename("def_ha"))
        B.append(bio.multiply(C_FRAC).multiply(F_CO2).rename("co2_t"))
    else:
        B += [ee.Image(0).rename("def_ha"), ee.Image(0).rename("co2_t")]
    return ee.Image.cat(B)


@lru_cache(maxsize=64)
def _classement(niveau, annee, region, dept, sp, scen):
    z = get_zone(region, dept, sp)
    fc = niveau_collection(niveau, z)
    if fc is None:
        return None
    sc = 250 if z["level"] == 0 else (100 if z["level"] == 1 else 30)
    props = ["nom", "export_id", "km2", "crop_ha", "riz_t", "riz_ha", "sav_ha", "crp_ha", "def_ha", "co2_t"]
    res = (rank_stack(annee, z["geom"], SCEN[scen]["EFC"])
           .reduceRegions(collection=fc, reducer=ee.Reducer.sum(), scale=sc, tileScale=8)
           .select(props, None, False).getInfo())
    return [f["properties"] for f in res["features"]]


@app.get("/api/classement")
def api_classement(niveau: str, annee: int, region: str = "national", dept: str = "", sp: str = "",
                   scen: str = "T1"):
    """Valeurs par unité (région, département, sous-préfecture) ; le classement est fait dans le navigateur."""
    verifier_annee(annee)
    if niveau not in ("adm1", "adm2", "adm3") or scen not in SCEN:
        raise HTTPException(422, "Niveau ou scénario inconnu.")
    try:
        rows = _classement(niveau, annee, region, dept, sp, scen)
    except Exception as e:
        raise erreur_gee(e)
    if rows is None:
        raise HTTPException(422, "Niveau sous-préfecture inactif : définis la variable SP_ASSET (voir LISEZMOI.md).")
    if not rows:
        raise HTTPException(422, "Aucune unité trouvée dans cette zone.")
    return {"annee": annee, "unites": rows}


@lru_cache(maxsize=32)
def _pluie_vulnerabilite(niveau, annee, region, dept, sp):
    zone = get_zone(region, dept, sp)
    fc = niveau_collection(niveau, zone)
    if fc is None:
        return None

    def pluie_annuelle(y):
        debut = ee.Date.fromYMD(y, 1, 1)
        return (chirps.filterDate(debut, debut.advance(1, "year")).sum()
                .rename("pluie_ref").set("annee", y))

    reference = (ee.ImageCollection.fromImages(
        ee.List.sequence(2001, 2020).map(pluie_annuelle)).mean().rename("pluie_ref"))
    courante = rain_of(annee).rename("pluie_annee")
    image = ee.Image.cat([courante, reference])
    resultat = (image.reduceRegions(
        collection=fc, reducer=ee.Reducer.mean(), scale=5566, tileScale=8)
        .select(["nom", "export_id", "pluie_annee", "pluie_ref"], None, False)
        .getInfo())
    return [feature["properties"] for feature in resultat["features"]]


@app.get("/api/pluie_vulnerabilite")
def api_pluie_vulnerabilite(niveau: str, annee: int, region: str = "national",
                            dept: str = "", sp: str = ""):
    """Pluie annuelle et normale 2001-2020 par unité administrative."""
    verifier_annee(annee)
    if niveau not in ("adm1", "adm2", "adm3"):
        raise HTTPException(422, "Niveau administratif inconnu.")
    zone = get_zone(region, dept, sp)
    if zone["level"] == 2 and niveau != "adm3":
        raise HTTPException(422, "Choisissez une unité située sous le niveau du territoire sélectionné.")
    try:
        rows = _pluie_vulnerabilite(niveau, annee, region, dept, sp)
    except Exception as e:
        raise erreur_gee(e)
    if rows is None:
        raise HTTPException(422, "Niveau sous-préfecture inactif : définis la variable SP_ASSET (voir LISEZMOI.md).")
    if not rows:
        raise HTTPException(422, "Aucune donnée pluviométrique trouvée pour cette zone.")
    return {"annee": annee, "reference_debut": 2001, "reference_fin": 2020, "unites": rows}


@lru_cache(maxsize=32)
def _vulnerabilite_proxy(indicateur, niveau, annee, region, dept, sp):
    zone = get_zone(region, dept, sp)
    fc = niveau_collection(niveau, zone)
    if fc is None:
        return None

    if indicateur == "chaleur":
        def indicateurs_chaleur(image):
            bonne_qualite = image.select("QC_Day").bitwiseAnd(3).eq(0)
            temperature = image.select("LST_Day_1km").multiply(0.02).subtract(273.15)
            chaud = temperature.gt(35).updateMask(bonne_qualite).unmask(0)
            valide = bonne_qualite.unmask(0)
            return ee.Image.cat([
                chaud.rename("periodes_chaudes"),
                valide.rename("periodes_valides"),
            ])

        observations = (MOD11A2.filterBounds(zone["geom"])
                        .filterDate(f"{annee}-01-01", f"{annee + 1}-01-01")
                        .map(indicateurs_chaleur).sum())
        image = (observations.select("periodes_chaudes")
                 .divide(observations.select("periodes_valides"))
                 .multiply(100).updateMask(observations.select("periodes_valides").gt(0))
                 .rename("chaleur_pct"))
        scale = 1000
        props = ["nom", "export_id", "chaleur_pct"]
    elif indicateur == "vegetation":
        def ndvi_qualite(image):
            return (image.select("NDVI").multiply(0.0001)
                    .updateMask(image.select("SummaryQA").lte(1)))

        actuelle = (MOD13Q1.filterBounds(zone["geom"])
                    .filterDate(f"{annee}-01-01", f"{annee + 1}-01-01")
                    .map(ndvi_qualite).mean().rename("ndvi_actuel"))
        reference = (MOD13Q1.filterBounds(zone["geom"])
                     .filterDate("2001-01-01", "2021-01-01")
                     .map(ndvi_qualite).mean().rename("ndvi_reference"))
        cultures = crop_mask_of(annee)
        image = ee.Image.cat([
            actuelle.updateMask(cultures),
            reference.updateMask(cultures),
        ])
        scale = 500
        props = ["nom", "export_id", "ndvi_actuel", "ndvi_reference"]
    else:
        recurrence = (GSW.select("recurrence").unmask(0).clip(zone["geom"])
                     .reduceResolution(reducer=ee.Reducer.mean(), maxPixels=1024)
                     .reproject(crs=LC_PROJ))
        image = recurrence.updateMask(crop_mask_of(annee)).rename("eau_recurrence")
        scale = 500
        props = ["nom", "export_id", "eau_recurrence"]

    resultat = (image.reduceRegions(
        collection=fc, reducer=ee.Reducer.mean(), scale=scale, tileScale=8)
        .select(props, None, False).getInfo())
    return [feature["properties"] for feature in resultat["features"]]


@app.get("/api/vulnerabilite_proxy")
def api_vulnerabilite_proxy(indicateur: str, niveau: str, annee: int,
                            region: str = "national", dept: str = "", sp: str = ""):
    """Proxies de chaleur, stress de végétation et récurrence de l'eau par unité."""
    verifier_annee(annee)
    if niveau not in ("adm1", "adm2", "adm3"):
        raise HTTPException(422, "Niveau administratif inconnu.")
    if indicateur not in ("chaleur", "vegetation", "eau"):
        raise HTTPException(422, "Indicateur climatique inconnu.")
    zone = get_zone(region, dept, sp)
    if zone["level"] == 2 and niveau != "adm3":
        raise HTTPException(422, "Choisissez une unité située sous le niveau du territoire sélectionné.")
    try:
        rows = _vulnerabilite_proxy(indicateur, niveau, annee, region, dept, sp)
    except Exception as e:
        raise erreur_gee(e)
    if rows is None:
        raise HTTPException(422, "Niveau sous-préfecture inactif : définis la variable SP_ASSET (voir LISEZMOI.md).")
    if not rows:
        raise HTTPException(422, "Aucune donnée climatique trouvée pour cette zone.")
    return {"annee": annee, "indicateur": indicateur, "unites": rows}


def _vulnerabilite_valeur_reference(indicateur, classement, pluie, proxy):
    if indicateur == "stress":
        pluie_by_id = {str(row["export_id"]): row for row in pluie}
        values = []
        for row in classement:
            rain = pluie_by_id.get(str(row["export_id"]))
            if not rain:
                continue
            current, normal = rain.get("pluie_annee"), rain.get("pluie_ref")
            area, crop = row.get("km2"), row.get("crop_ha")
            if current is None or normal is None or normal <= 0 or area is None or area <= 0:
                continue
            deficit = max(0, min(100, (normal - current) / normal * 100))
            crop_share = max(0, min(100, (crop or 0) / (area * 100) * 100))
            values.append((deficit + crop_share) / 2)
        return values

    field = {
        "chaleur": "chaleur_pct",
        "eau": "eau_recurrence",
    }.get(indicateur)
    values = []
    for row in proxy:
        if indicateur == "vegetation":
            current, normal = row.get("ndvi_actuel"), row.get("ndvi_reference")
            if current is None or normal is None or normal <= 0:
                continue
            values.append(max(0, min(100, (normal - current) / normal * 100)))
        elif field and row.get(field) is not None:
            values.append(float(row[field]))
    return values


def _quintile_bornes(values):
    values = sorted(value for value in values if math.isfinite(value))
    if not values:
        return []
    return [values[max(0, math.ceil(q * len(values)) - 1)] for q in (0.2, 0.4, 0.6, 0.8)]


@lru_cache(maxsize=4)
def _seuils_nationaux_vulnerabilite(indicateur):
    niveau, annee, region, dept, sp = "adm3", VULN_REFERENCE_YEAR, "national", "", ""
    classement, pluie, proxy = [], [], []
    if indicateur == "stress":
        classement = _classement(niveau, annee, region, dept, sp, "T1")
        pluie = _pluie_vulnerabilite(niveau, annee, region, dept, sp)
        if classement is None or pluie is None:
            return None
    else:
        proxy = _vulnerabilite_proxy(indicateur, niveau, annee, region, dept, sp)
        if proxy is None:
            return None

    values = _vulnerabilite_valeur_reference(indicateur, classement, pluie, proxy)
    bornes = _quintile_bornes(values)
    if not bornes:
        return None
    return {
        "indicateur": indicateur,
        "annee_reference": VULN_REFERENCE_YEAR,
        "niveau_reference": "adm3",
        "unites_valides": len(values),
        "bornes": bornes,
    }


@app.get("/api/vulnerabilite_seuils")
def api_vulnerabilite_seuils(indicateur: str):
    """Seuils fixes issus des quintiles nationaux ADM3 de référence 2024."""
    if indicateur not in ("stress", "chaleur", "vegetation", "eau"):
        raise HTTPException(422, "Indicateur de vulnérabilité inconnu.")
    try:
        result = _seuils_nationaux_vulnerabilite(indicateur)
    except Exception as e:
        raise erreur_gee(e)
    if result is None:
        raise HTTPException(
            422,
            "Seuils nationaux indisponibles : aucune valeur valide pour cet indicateur dans la référence ADM3 2024.",
        )
    return result


@lru_cache(maxsize=4)
def _geometries_export(niveau, region, dept, sp):
    zone = get_zone(region, dept, sp)
    fc = niveau_collection(niveau, zone)
    if fc is None:
        return None
    tolerance = {"adm1": 500, "adm2": 100, "adm3": 20}[niveau]
    fc = fc.map(lambda f: f.setGeometry(f.geometry().simplify(tolerance))).select(["nom", "export_id"])
    result = fc.getInfo()

    def polygons(geometry):
        geometry_type = geometry.get("type")
        if geometry_type == "Polygon":
            return [geometry["coordinates"]]
        if geometry_type == "MultiPolygon":
            return geometry["coordinates"]
        if geometry_type == "GeometryCollection":
            return [polygon for item in geometry.get("geometries", []) for polygon in polygons(item)]
        return []

    for feature in result["features"]:
        geometry = feature.get("geometry") or {}
        coordinates = polygons(geometry)
        if not coordinates:
            raise ValueError("Une unité administrative exportée ne contient aucun polygone.")
        feature["geometry"] = {"type": "MultiPolygon", "coordinates": coordinates}
    return result


@app.get("/api/geometries_export")
def api_geometries_export(niveau: str, region: str = "national", dept: str = "", sp: str = ""):
    """Géométries administratives simplifiées, pour joindre aux indicateurs exportés."""
    if niveau not in ("adm1", "adm2", "adm3"):
        raise HTTPException(422, "Niveau administratif inconnu.")
    zone = get_zone(region, dept, sp)
    if zone["level"] == 2 and niveau != "adm3":
        raise HTTPException(422, "Choisissez une unité située sous le niveau du territoire sélectionné.")
    try:
        features = _geometries_export(niveau, region, dept, sp)
    except Exception as e:
        raise erreur_gee(e)
    if features is None:
        raise HTTPException(422, "Niveau sous-préfecture inactif : définis SP_ASSET (voir LISEZMOI.md).")
    if not features.get("features"):
        raise HTTPException(422, "Aucune géométrie trouvée pour cette zone.")
    return features


@app.post("/api/export_shp")
def api_export_shp(payload: dict = Body(...)):
    """Crée un Shapefile ZIP à partir des polygones et attributs préparés par le navigateur."""
    if payload.get("type") != "FeatureCollection" or not isinstance(payload.get("features"), list):
        raise HTTPException(422, "Le contenu doit être une FeatureCollection GeoJSON.")
    features = payload["features"]
    if not features or len(features) > 2000:
        raise HTTPException(422, "L’export doit contenir entre 1 et 2 000 unités.")

    fields = [
        ("unit_name", "C", 80, 0), ("export_id", "C", 80, 0),
        ("year", "N", 4, 0), ("level", "C", 8, 0),
        ("scenario", "C", 12, 0), ("gas_view", "C", 8, 0), ("area_km2", "F", 18, 3),
        ("crop_ha", "F", 18, 2), ("rice_ha", "F", 18, 2), ("sav_ha", "F", 18, 2),
        ("cropfire", "F", 18, 2), ("def_ha", "F", 18, 2), ("rice_ch4", "F", 18, 3),
        ("fire_ch4", "F", 18, 3), ("ch4_total", "F", 18, 3), ("ch4_co2e", "F", 18, 2),
        ("n2o_t", "F", 18, 3), ("n2o_co2e", "F", 18, 2), ("co2_t", "F", 18, 2),
        ("total_co2e", "F", 18, 2), ("intens_km2", "F", 18, 2),
        ("elev_note", "C", 40, 0), ("n2o_stat", "C", 40, 0),
    ]
    shp_buffer, shx_buffer, dbf_buffer = io.BytesIO(), io.BytesIO(), io.BytesIO()
    writer = shapefile.Writer(
        shp=shp_buffer, shx=shx_buffer, dbf=dbf_buffer,
        shapeType=shapefile.POLYGON, encoding="utf-8", autoBalance=True,
    )
    for name, kind, size, decimals in fields:
        writer.field(name, kind, size=size, decimal=decimals)

    for feature in features:
        geometry = feature.get("geometry") or {}
        if geometry.get("type") not in ("Polygon", "MultiPolygon"):
            writer.close()
            raise HTTPException(422, "Les géométries exportées doivent être des polygones.")
        properties = feature.get("properties") or {}
        writer.shape(geometry)
        writer.record(*[
            str(properties.get(name, ""))[:size] if kind == "C" else
            int(properties.get(name, 0) or 0) if kind == "N" else
            float(properties.get(name, 0) or 0)
            for name, kind, size, _ in fields
        ])
    writer.close()

    year = str(payload.get("metadata", {}).get("year", ""))[:4]
    level = re.sub(r"[^a-z0-9_-]", "", str(payload.get("metadata", {}).get("level", "adm")).lower())[:8]
    basename = f"climat_civ_{year}_{level}"
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zipped:
        zipped.writestr(basename + ".shp", shp_buffer.getvalue())
        zipped.writestr(basename + ".shx", shx_buffer.getvalue())
        zipped.writestr(basename + ".dbf", dbf_buffer.getvalue())
        zipped.writestr(basename + ".prj",
                        'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],'
                        'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]')
        zipped.writestr(basename + ".cpg", "UTF-8")
        zipped.writestr("LISEZMOI.txt",
                        "Polygones administratifs simplifies en WGS 84 (EPSG:4326).\n"
                        "area_km2: surface; *_ha: hectares; rice_ch4, fire_ch4, ch4_total et n2o_t: tonnes de gaz.\n"
                        "ch4_co2e, n2o_co2e, co2_t et total_co2e: tonnes CO2e; intens_km2: tonnes CO2e/km2.\n"
                        "Les estimations sont agregees par unite. Le CH4 d'elevage n'est pas ventile par sous-zone.\n")
    return Response(
        content=archive.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{basename}.zip"'},
    )


# =============================================================================
# 9. SITE (toujours en dernier)
# =============================================================================
DOSSIER = Path(__file__).resolve().parent / "frontend"
ASSETS = Path(__file__).resolve().parent / "assets"
app.mount("/assets", StaticFiles(directory=str(ASSETS)), name="assets")
app.mount("/", StaticFiles(directory=str(DOSSIER), html=True), name="site")

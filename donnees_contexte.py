import csv
import math
from html import unescape
from pathlib import Path


DOSSIER = Path(__file__).resolve().parent
RESSOURCES = DOSSIER / "resources"

DHS_INDICATEURS = {
    "electricity_households_pct": "Households with electricity",
    "women_secondary_education_pct": "Women with secondary or higher education",
    "improved_water_households_pct": "Households using an improved water source",
}


def _lire_csv(chemin):
    with chemin.open(encoding="utf-8-sig", newline="") as fichier:
        return list(csv.DictReader(fichier))


def _charger_nd_gain():
    chemin = RESSOURCES / "vulnerability" / "capacity.csv"
    lignes = _lire_csv(chemin)
    ligne = next((r for r in lignes if r.get("ISO3") == "CIV"), None)
    if ligne is None:
        raise ValueError("La série ND-GAIN ne contient pas la Côte d'Ivoire.")

    annees = sorted(int(k) for k in ligne if k.isdigit())
    serie = []
    for annee in annees:
        valeur = float(ligne[str(annee)])
        if not math.isfinite(valeur) or not 0 <= valeur <= 1:
            raise ValueError(f"Valeur ND-GAIN invalide pour {annee}.")
        serie.append({"annee": annee, "valeur": valeur})
    if not serie:
        raise ValueError("La série ND-GAIN ne contient aucune valeur annuelle.")

    return {"derniere_annee": serie[-1]["annee"],
            "derniere_valeur": serie[-1]["valeur"],
            "serie": serie}


def _charger_dhs():
    chemin = RESSOURCES / "dhs" / "civ_2021_context.csv"
    regions = {}
    for ligne in _lire_csv(chemin):
        indicateur = ligne.get("indicator")
        cle = next((k for k, libelle in DHS_INDICATEURS.items()
                    if libelle == ligne.get("indicator_label")), None)
        region = (ligne.get("region") or "").strip()
        if cle is None or not region:
            raise ValueError("Enregistrement DHS incomplet ou indicateur inattendu.")
        if indicateur != cle or ligne.get("survey_year") != "2021":
            raise ValueError("Période ou identifiant DHS inattendu.")

        valeur = float(ligne["value_pct"])
        if not math.isfinite(valeur) or not 0 <= valeur <= 100:
            raise ValueError(f"Estimation DHS invalide pour {region}.")
        denominateur = int(ligne["denominator_unweighted"])
        if denominateur < 0:
            raise ValueError(f"Effectif DHS invalide pour {region}.")

        donnees_region = regions.setdefault(region, {})
        if cle in donnees_region:
            raise ValueError(f"Estimation DHS dupliquée pour {region}.")
        donnees_region[cle] = {"valeur_pct": valeur, "n_non_pondere": denominateur}

    indicateurs_attendus = set(DHS_INDICATEURS)
    for region, donnees in regions.items():
        if set(donnees) != indicateurs_attendus:
            raise ValueError(f"Indicateurs DHS manquants pour {region}.")
    if not regions:
        raise ValueError("Le fichier DHS ne contient aucune région.")

    return {
        "annee": 2021,
        "geographie": "Régions d'enquête DHS; non appariées aux limites administratives",
        "regions": [{"nom": nom, **donnees}
                    for nom, donnees in sorted(regions.items())],
    }


def _entier_ou_aucun(valeur):
    valeur = (valeur or "").strip()
    return int(valeur) if valeur else None


def _charger_glide():
    chemin = RESSOURCES / "glide" / "civ_flood_mudslide_events.csv"
    evenements = []
    for ligne in _lire_csv(chemin):
        code = ligne.get("event")
        if code not in ("FL", "MS"):
            raise ValueError("Le fichier GLIDE contient un type d'événement inattendu.")
        annee = int(ligne["year"])
        mois = _entier_ou_aucun(ligne.get("month"))
        jour = _entier_ou_aucun(ligne.get("day"))
        date = f"{annee:04d}-{mois:02d}-{jour:02d}" if mois and jour else str(annee)
        commentaire = " ".join(unescape(ligne.get("comments") or "").split())
        evenements.append({
            "id": ligne.get("glidenumber", ""),
            "date": date,
            "annee": annee,
            "type": "Inondation" if code == "FL" else "Coulée de boue",
            "lieu": (unescape(ligne.get("location") or "").strip()
                     or "Non précisé dans le champ lieu"),
            "morts": _entier_ou_aucun(ligne.get("killed")),
            "blesses": _entier_ou_aucun(ligne.get("injured")),
            "sans_abri": _entier_ou_aucun(ligne.get("homeless")),
            "affectes": _entier_ou_aucun(ligne.get("affected")),
            "recit": commentaire,
            "source": unescape(ligne.get("source") or "").strip(),
        })
    if not evenements:
        raise ValueError("Le fichier GLIDE ne contient aucun événement climatique retenu.")
    return sorted(evenements, key=lambda e: (e["annee"], e["date"]), reverse=True)


def charger_donnees_contexte():
    return {
        "nd_gain": _charger_nd_gain(),
        "dhs": _charger_dhs(),
        "glide": {"evenements": _charger_glide()},
    }

import csv
import math
from pathlib import Path


_AZOTE = "Nutrient nitrogen N (total)"
_CHEPTEL = {
    "Cattle": (0, "An", 1),
    "Sheep": (1, "An", 1),
    "Goats": (2, "An", 1),
    "Swine / pigs": (3, "An", 1),
    "Chickens": (4, "1000 An", 1000),
}
_STATUTS = {
    "A": "officielle (FAOSTAT)",
    "E": "estimée (FAOSTAT)",
    "I": "imputée (FAOSTAT)",
    "X": "source externe (FAOSTAT)",
}


def _entier(valeur, source, annee, indicateur):
    try:
        nombre = float(valeur)
    except (TypeError, ValueError) as erreur:
        raise ValueError(f"Valeur FAOSTAT invalide dans {source}, {annee}, {indicateur}.") from erreur
    if not math.isfinite(nombre) or not nombre.is_integer():
        raise ValueError(f"Valeur FAOSTAT non entière dans {source}, {annee}, {indicateur}.")
    return int(nombre)


def _ajoute_unique(cible, cle, valeur, source, indicateur):
    existante = cible.get(cle)
    if existante is not None and existante != valeur:
        raise ValueError(
            f"Exports FAOSTAT contradictoires pour {indicateur}, {cle}: "
            f"{existante} et {valeur} ({source})."
        )
    cible[cle] = valeur


def charger_donnees_faostat(dossier, annee_debut, annee_fin):
    """Charge les apports d'azote et les effectifs du cheptel depuis les exports locaux."""
    fichiers = sorted(Path(dossier).glob("FAOSTAT_data_en_*.csv"))
    if not fichiers:
        raise FileNotFoundError(f"Aucun export FAOSTAT trouvé dans {dossier}.")

    azote = {}
    cheptel = {}
    for chemin in fichiers:
        with chemin.open(encoding="utf-8-sig", newline="") as entree:
            for ligne in csv.DictReader(entree):
                if ligne.get("Area Code (M49)") != "384":
                    continue
                try:
                    annee = int(ligne.get("Year", ""))
                except (TypeError, ValueError):
                    continue
                if not annee_debut <= annee <= annee_fin:
                    continue

                article = ligne.get("Item")
                element = ligne.get("Element")
                unite = ligne.get("Unit")
                code_statut = ligne.get("Flag")
                if article == _AZOTE and element == "Agricultural Use":
                    if unite != "t":
                        raise ValueError(f"Unité FAOSTAT inattendue dans {chemin.name}, {annee}: {unite}.")
                    if code_statut not in _STATUTS:
                        raise ValueError(f"Statut FAOSTAT inconnu dans {chemin.name}, {annee}: {code_statut}.")
                    valeur = _entier(ligne.get("Value"), chemin.name, annee, article)
                    _ajoute_unique(azote, annee, (valeur, code_statut), chemin.name, article)
                elif article in _CHEPTEL and element == "Stocks":
                    indice, unite_attendue, multiplicateur = _CHEPTEL[article]
                    if unite != unite_attendue:
                        raise ValueError(f"Unité FAOSTAT inattendue dans {chemin.name}, {annee}: {unite}.")
                    if code_statut not in _STATUTS:
                        raise ValueError(f"Statut FAOSTAT inconnu dans {chemin.name}, {annee}: {code_statut}.")
                    valeur = _entier(ligne.get("Value"), chemin.name, annee, article) * multiplicateur
                    _ajoute_unique(cheptel, (annee, indice), (valeur, code_statut), chemin.name, article)

    annees = set(range(annee_debut, annee_fin + 1))
    annees_azote_absentes = sorted(annees - azote.keys())
    if annees_azote_absentes:
        raise ValueError(f"Années d'azote FAOSTAT manquantes : {annees_azote_absentes}.")
    attendus_cheptel = {(annee, indice) for annee in annees for indice in range(len(_CHEPTEL))}
    cheptel_absent = sorted(attendus_cheptel - cheptel.keys())
    if cheptel_absent:
        raise ValueError(f"Effectifs FAOSTAT manquants (année, espèce) : {cheptel_absent}.")

    effectifs = {
        annee: tuple(cheptel[(annee, indice)][0] for indice in range(len(_CHEPTEL)))
        for annee in sorted(annees)
    }
    azote_valeurs = {annee: azote[annee][0] for annee in sorted(annees)}
    azote_statuts = {
        annee: _STATUTS[azote[annee][1]]
        for annee in sorted(annees)
    }
    return effectifs, azote_valeurs, azote_statuts

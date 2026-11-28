import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from donnees_contexte import charger_donnees_contexte


class TestDonneesContexte(unittest.TestCase):
    def test_charge_les_indicateurs_et_evenements_a_leurs_echelles(self):
        donnees = charger_donnees_contexte()

        self.assertEqual(donnees["nd_gain"]["derniere_annee"], 2024)
        self.assertAlmostEqual(donnees["nd_gain"]["derniere_valeur"], 0.656283790950211)
        self.assertEqual(len(donnees["nd_gain"]["serie"]), 30)

        regions = donnees["dhs"]["regions"]
        self.assertEqual(len(regions), 16)
        abidjan = next(region for region in regions if region["nom"] == "Abidjan")
        self.assertEqual(abidjan["electricity_households_pct"]["valeur_pct"], 92.5)
        self.assertEqual(abidjan["improved_water_households_pct"]["n_non_pondere"], 1316)

        evenements = donnees["glide"]["evenements"]
        self.assertEqual(len(evenements), 9)
        self.assertTrue(all(event["type"] in ("Inondation", "Coulée de boue") for event in evenements))
        inondation_2022 = next(event for event in evenements if event["id"] == "FL-2022-000249-CIV")
        self.assertEqual(inondation_2022["affectes"], 11478)
        self.assertEqual(inondation_2022["morts"], 13)


if __name__ == "__main__":
    unittest.main()

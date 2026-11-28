import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from donnees_faostat import charger_donnees_faostat


class TestDonneesFaostat(unittest.TestCase):
    def test_charge_les_exports_locaux_et_leurs_statuts(self):
        dossier = Path(__file__).resolve().parent.parent / "donnees"
        cheptel, azote, statuts = charger_donnees_faostat(dossier, 2000, 2024)

        self.assertEqual(len(azote), 25)
        self.assertEqual(azote[2000], 40000)
        self.assertEqual(azote[2024], 57300)
        self.assertEqual(statuts[2000], "source externe (FAOSTAT)")
        self.assertEqual(statuts[2002], "imputée (FAOSTAT)")
        self.assertEqual(statuts[2017], "officielle (FAOSTAT)")
        self.assertEqual(statuts[2021], "imputée (FAOSTAT)")
        self.assertEqual(cheptel[2024], (1896358, 2636786, 5447608, 472572, 143483000))

    def test_signale_les_exports_absents(self):
        with TemporaryDirectory() as dossier:
            with self.assertRaises(FileNotFoundError):
                charger_donnees_faostat(dossier, 2000, 2024)

    def test_refuse_les_doublons_contradictoires(self):
        with TemporaryDirectory() as dossier:
            ligne = (
                "Domain Code,Area Code (M49),Element,Item,Year,Unit,Value,Flag\n"
                '"RFN","384","Agricultural Use","Nutrient nitrogen N (total)","2000","t","40000","X"\n'
            )
            (Path(dossier) / "FAOSTAT_data_en_a.csv").write_text(ligne, encoding="utf-8")
            (Path(dossier) / "FAOSTAT_data_en_b.csv").write_text(
                ligne.replace('"40000"', '"40001"'), encoding="utf-8"
            )
            with self.assertRaisesRegex(ValueError, "contradictoires"):
                charger_donnees_faostat(dossier, 2000, 2000)


if __name__ == "__main__":
    unittest.main()

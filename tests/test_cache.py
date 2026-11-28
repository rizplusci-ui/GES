import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.testclient import TestClient

from cache_disque import CacheDisque


def fabrique(tmp_path):
    app = FastAPI()
    compteur = {"n": 0}

    @app.get("/api/calcul")
    def calcul(annee: int):
        compteur["n"] += 1
        return {"annee": annee, "x": "a" * 3000}

    @app.get("/api/couches")
    def couches():
        compteur["n"] += 1
        return {"url": "tuile"}

    @app.get("/api/erreur")
    def erreur():
        compteur["n"] += 1
        raise HTTPException(502, "Erreur Earth Engine")

    app.add_middleware(CacheDisque, dossier=tmp_path)
    app.add_middleware(GZipMiddleware, minimum_size=1000)
    return TestClient(app), compteur


def test_deuxieme_appel_vient_du_disque(tmp_path):
    client, c = fabrique(tmp_path)
    r1 = client.get("/api/calcul?annee=2020")
    r2 = client.get("/api/calcul?annee=2020")
    assert r1.json() == r2.json() and c["n"] == 1
    assert r2.headers["x-cache"] == "disque"
    assert client.get("/api/calcul?annee=2021").json()["annee"] == 2021 and c["n"] == 2


def test_exclusions_et_erreurs_non_cachees(tmp_path):
    client, c = fabrique(tmp_path)
    client.get("/api/couches"); client.get("/api/couches")
    assert c["n"] == 2
    assert client.get("/api/erreur").status_code == 502
    client.get("/api/erreur")
    assert c["n"] == 4

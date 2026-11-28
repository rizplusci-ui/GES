"""Cache disque des réponses JSON de l'API : un calcul Earth Engine n'est fait qu'une fois,
puis resservi instantanément (même après redémarrage du serveur).
Désactivation : variable d'environnement GES_CACHE=0. Pour vider : supprimer le dossier cache/."""
import hashlib
import os
from pathlib import Path

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response

# Réponses qui ne doivent jamais être mises en cache (URL de tuiles qui expirent, clics, exports).
EXCLUS = ("/api/couches", "/api/config", "/api/health", "/api/point_ch4", "/api/point_n2o", "/api/export_shp")


class CacheDisque(BaseHTTPMiddleware):
    def __init__(self, app, dossier):
        super().__init__(app)
        self.dossier = Path(dossier)
        self.dossier.mkdir(parents=True, exist_ok=True)

    def _fichier(self, request):
        requete = "&".join(sorted(request.url.query.split("&"))) if request.url.query else ""
        cle = hashlib.sha256((request.url.path + "?" + requete).encode("utf-8")).hexdigest()
        return self.dossier / (cle + ".json")

    async def dispatch(self, request, call_next):
        chemin = request.url.path
        if request.method != "GET" or not chemin.startswith("/api/") or chemin.startswith(EXCLUS):
            return await call_next(request)
        fichier = self._fichier(request)
        if fichier.exists():
            return Response(fichier.read_bytes(), media_type="application/json", headers={"X-Cache": "disque"})
        reponse = await call_next(request)
        if reponse.status_code != 200:
            return reponse
        corps = b"".join([morceau async for morceau in reponse.body_iterator])
        temp = fichier.with_suffix(".tmp")
        temp.write_bytes(corps)
        os.replace(temp, fichier)
        return Response(corps, status_code=200, media_type=reponse.media_type, headers={"X-Cache": "calcul"})

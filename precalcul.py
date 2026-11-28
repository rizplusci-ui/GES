"""Préchauffe le cache disque pour que le site réponde instantanément.
1) Lancez le site :  uvicorn main:app      2) Dans un autre terminal :  python precalcul.py
Peut durer longtemps (Earth Engine) ; relancez-le sans risque : ce qui est déjà en cache est ignoré."""
import argparse
import json
import time
import urllib.error
import urllib.parse
import urllib.request


def appeler(base, chemin, params, essais=6):
    url = f"{base}/api/{chemin}?{urllib.parse.urlencode(params)}"
    for i in range(essais):
        try:
            with urllib.request.urlopen(url, timeout=1800) as r:
                return r.status
        except urllib.error.HTTPError as e:
            if e.code in (429, 502, 503) and i < essais - 1:
                time.sleep(20 * (i + 1))
                continue
            return e.code
        except Exception:
            time.sleep(10)
    return 0


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--base", default="http://127.0.0.1:8000")
    a = p.parse_args()
    with urllib.request.urlopen(a.base + "/api/config", timeout=120) as r:
        cfg = json.load(r)
    for annee in range(cfg["Y0"], cfg["Y1"] + 1):
        for chemin in ("cultures", "co2", "riz", "feux", "atmo"):
            code = appeler(a.base, chemin, {"annee": annee})
            print(f"{annee} {chemin:9s} -> {'ok' if code == 200 else 'ignoré (' + str(code) + ')'}", flush=True)
        for niveau in ("adm1", "adm2"):
            code = appeler(a.base, "classement", {"niveau": niveau, "annee": annee})
            print(f"{annee} classement {niveau} -> {'ok' if code == 200 else 'ignoré (' + str(code) + ')'}", flush=True)


if __name__ == "__main__":
    main()

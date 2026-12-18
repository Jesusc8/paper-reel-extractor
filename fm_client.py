import os
import urllib.parse

import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)


class FMClient:
    def __init__(self):
        self._token = None
        self._s = requests.Session()
        self._s.verify = False  # FM Server local usa certificado autofirmado
        server = os.environ.get("FM_SERVER", "")
        db     = urllib.parse.quote(os.environ.get("FM_DATABASE", ""), safe="")
        self._base = f"{server}/fmi/data/v1/databases/{db}"
        self._user = os.environ.get("FM_USER", "")
        self._pwd  = os.environ.get("FM_PASSWORD", "")

    def __enter__(self):
        self.login()
        return self

    def __exit__(self, *_):
        self.logout()

    def login(self):
        r = self._s.post(
            f"{self._base}/sessions",
            auth=(self._user, self._pwd),
            headers={"Content-Type": "application/json"},
            json={},
            timeout=10,
        )
        r.raise_for_status()
        self._token = r.json()["response"]["token"]
        self._s.headers["Authorization"] = f"Bearer {self._token}"

    def logout(self):
        if self._token:
            try:
                self._s.delete(f"{self._base}/sessions/{self._token}", timeout=5)
            except Exception:
                pass
            self._token = None

    def layout_fields(self, layout: str) -> list[dict]:
        r = self._s.get(
            f"{self._base}/layouts/{urllib.parse.quote(layout, safe='')}",
            timeout=10,
        )
        r.raise_for_status()
        return r.json()["response"]["fieldMetaData"]

    def create_record(self, layout: str, field_data: dict) -> str:
        r = self._s.post(
            f"{self._base}/layouts/{urllib.parse.quote(layout, safe='')}/records",
            json={"fieldData": field_data},
            timeout=10,
        )
        r.raise_for_status()
        return str(r.json()["response"]["recordId"])

    @staticmethod
    def _parse_fm_body(r) -> dict:
        """Parsea la respuesta FM de forma segura; siempre devuelve un dict."""
        try:
            body = r.json()
            return body if isinstance(body, dict) else {}
        except Exception:
            return {}

    @staticmethod
    def _fm_msgs(body: dict) -> list[dict]:
        """Devuelve la lista de mensajes FM garantizando que cada elemento es un dict."""
        msgs = body.get("messages", [])
        if not isinstance(msgs, list):
            return []
        return [m for m in msgs if isinstance(m, dict)]

    def find_records(self, layout: str, criteria: dict) -> list[dict]:
        """Busca registros por criterios. Devuelve lista vacía si no hay coincidencias."""
        r = self._s.post(
            f"{self._base}/layouts/{urllib.parse.quote(layout, safe='')}/_find",
            json={"query": [criteria]},
            timeout=10,
        )
        if not r.ok:
            body = self._parse_fm_body(r)
            msgs = self._fm_msgs(body)
            # FM código 401 = "No records match the request" — no es un error real
            if any(m.get("code") == "401" for m in msgs):
                return []
            msg_str = "; ".join(f"[{m.get('code')}] {m.get('message')}" for m in msgs)
            raise RuntimeError(f"FM {r.status_code} en {layout}: {msg_str or r.text[:200]}")
        return r.json()["response"]["data"]

    def get_all_records(self, layout: str, limit: int = 1000) -> list[dict]:
        """Devuelve todos los registros del layout (hasta `limit`)."""
        r = self._s.get(
            f"{self._base}/layouts/{urllib.parse.quote(layout, safe='')}/records",
            params={"_limit": limit},
            timeout=10,
        )
        r.raise_for_status()
        return r.json()["response"]["data"]

    def update_record(self, layout: str, record_id: str, field_data: dict) -> None:
        """Actualiza un registro existente por su recordId interno de FM."""
        r = self._s.patch(
            f"{self._base}/layouts/{urllib.parse.quote(layout, safe='')}/records/{record_id}",
            json={"fieldData": field_data},
            timeout=10,
        )
        if not r.ok:
            body = self._parse_fm_body(r)
            msgs = self._fm_msgs(body)
            msg_str = "; ".join(f"[{m.get('code')}] {m.get('message')}" for m in msgs)
            raise RuntimeError(f"FM {r.status_code} record {record_id}: {msg_str or r.text[:200]}")

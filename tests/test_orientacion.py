"""
Tests para orientar_imagen() (extractor.py) sin llamar a OpenAI: un cliente falso
devuelve la letra de la candidata y se comprueba el giro aplicado.
"""
import io
from types import SimpleNamespace

from PIL import Image

from extractor import orientar_imagen


class _ClienteFalso:
    def __init__(self, respuesta=None, error=None):
        self.respuesta, self.error = respuesta, error
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs):
        if self.error:
            raise self.error
        msg = SimpleNamespace(content=self.respuesta)
        return SimpleNamespace(choices=[SimpleNamespace(message=msg)])


def _imagen_apaisada() -> bytes:
    """60×40 blanca con un cuadrado negro de 10×10 en la esquina superior izquierda
    (un píxel suelto se emborrona al guardar en JPEG)."""
    im = Image.new("RGB", (60, 40), "white")
    im.paste((0, 0, 0), (0, 0, 10, 10))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def test_derecha_devuelve_los_mismos_bytes():
    data = _imagen_apaisada()
    assert orientar_imagen(_ClienteFalso("A"), data) is data


def test_candidata_b_gira_90_horario():
    out = Image.open(io.BytesIO(orientar_imagen(_ClienteFalso("B"), _imagen_apaisada())))
    assert out.size == (40, 60)
    # Girando 90° horario, la esquina superior izquierda pasa a la superior derecha
    assert sum(out.getpixel((35, 5))) < 200


def test_candidata_d_gira_270_horario():
    out = Image.open(io.BytesIO(orientar_imagen(_ClienteFalso("D"), _imagen_apaisada())))
    assert out.size == (40, 60)
    assert sum(out.getpixel((5, 55))) < 200   # pasa a la inferior izquierda


def test_respuesta_rara_o_error_no_gira():
    data = _imagen_apaisada()
    assert orientar_imagen(_ClienteFalso("no sé"), data) is data
    assert orientar_imagen(_ClienteFalso(error=RuntimeError("sin red")), data) is data

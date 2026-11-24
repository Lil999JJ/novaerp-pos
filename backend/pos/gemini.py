import http.client
import json
import logging
import re

from django.conf import settings
from .rate_limits import allow


MAX_RESPONSE = 256 * 1024
CONNECT_TIMEOUT = 5
RESPONSE_TIMEOUT = 38
TEXT_TYPE = {"type": "string"}
logger = logging.getLogger(__name__)


class ExtractionError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


def structured_extract(parts, schema, *, max_tokens):
    model = settings.NOVAERP_GEMINI_MODEL
    if not re.fullmatch(r"gemini-[a-z0-9][a-z0-9.-]{0,62}", model):
        raise ExtractionError("La lectura automática no está disponible en este momento.", 503)
    generation = {
        "responseMimeType": "application/json", "responseJsonSchema": schema, "maxOutputTokens": max_tokens,
    }
    if model == "gemini-3.5-flash":
        generation["thinkingConfig"] = {"thinkingLevel": "minimal"}
    payload = json.dumps({
        "contents": [{"parts": parts}],
        "generationConfig": generation,
    }).encode("utf-8")
    connection = http.client.HTTPSConnection("generativelanguage.googleapis.com", timeout=CONNECT_TIMEOUT)
    stage = "connect"
    try:
        connection.connect()
        connection.sock.settimeout(RESPONSE_TIMEOUT)
        stage = "send"
        connection.request("POST", f"/v1beta/models/{model}:generateContent", payload, {
            "Content-Type": "application/json", "x-goog-api-key": settings.GEMINI_API_KEY,
        })
        stage = "response headers"
        response = connection.getresponse()
        if response.status != 200:
            logger.warning("AI provider returned HTTP %s for %s", response.status, model)
        if response.status == 429:
            raise ExtractionError("Se alcanzó el límite de lecturas. Intenta más tarde.", 429)
        if response.status in (401, 403):
            raise ExtractionError("La lectura automática no está disponible en este momento.", 503)
        if response.status != 200:
            raise ExtractionError("No se pudo leer la información.")
        stage = "response body"
        raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ExtractionError("El borrador supera el límite permitido.")
        candidate = json.loads(raw)["candidates"][0]
        if candidate.get("finishReason") != "STOP":
            raise ExtractionError("La lectura quedó incompleta. Revisa los datos e inténtalo de nuevo.")
        parts = candidate["content"]["parts"]
        return json.loads("".join(part.get("text", "") for part in parts if not part.get("thought")))
    except TimeoutError as exc:
        logger.warning("AI provider timed out during %s for %s", stage, model)
        raise ExtractionError("La lectura automática tardó demasiado. Intenta de nuevo.", 504) from exc
    except (OSError, http.client.HTTPException) as exc:
        logger.warning("AI provider failed during %s for %s (%s)", stage, model, type(exc).__name__)
        raise ExtractionError("No se pudo completar la lectura. Intenta más tarde.") from exc
    except (ValueError, TypeError, KeyError, IndexError, AttributeError) as exc:
        raise ExtractionError("No se pudo generar un borrador válido.") from exc
    finally:
        connection.close()


def clean_text(value, limit):
    return value.replace("\x00", "").strip()[:limit] if isinstance(value, str) else ""


def allow_extraction(user):
    return allow("ai", user.pk, 5, 60)

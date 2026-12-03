import base64
import hashlib
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import List, Optional, Tuple

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from cryptography.fernet import Fernet
from fastapi import Depends, HTTPException, Request, Response, status
from jose import JWTError, jwt
from sqlalchemy import or_, update
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.security import ALGORITHM
from app.models.superadmin import Superadmin, SuperadminRecoveryCode, SuperadminSesion

logger = logging.getLogger("printly.superadmin")

_ph = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2)
_DUMMY_ARGON2_HASH = _ph.hash("PrintlyDummySuperadminHash!2026")


def as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def sha256_hex(valor: str) -> str:
    return hashlib.sha256(valor.encode("utf-8")).hexdigest()


def hash_superadmin_password(password: str) -> str:
    return _ph.hash(password)


def verify_superadmin_password(password: str, password_hash: Optional[str]) -> bool:
    objetivo = password_hash or _DUMMY_ARGON2_HASH
    try:
        ok = _ph.verify(objetivo, password)
        return bool(password_hash and ok)
    except (VerifyMismatchError, InvalidHashError):
        return False


def _get_fernet() -> Fernet:
    key = (settings.SUPERADMIN_TOTP_KEY or "").strip()
    if key:
        return Fernet(key.encode("utf-8"))
    if settings.ENVIRONMENT == "production":
        raise RuntimeError(
            "SUPERADMIN_TOTP_KEY es obligatoria en producción para cifrar secretos TOTP de superadministradores."
        )
    digest = hashlib.sha256(f"printly-dev-totp:{settings.SECRET_KEY}".encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def generar_totp_secret() -> str:
    return pyotp.random_base32()


def cifrar_totp_secret(secret: str) -> str:
    return _get_fernet().encrypt(secret.encode("utf-8")).decode("utf-8")


def descifrar_totp_secret(token_enc: str) -> str:
    return _get_fernet().decrypt(token_enc.encode("utf-8")).decode("utf-8")


def provisioning_uri_totp(secret: str, email: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name="Printly Superadmin")


def re_digits(valor: str) -> str:
    return "".join(ch for ch in (valor or "") if ch.isdigit())


def verificar_totp_y_actualizar_step(
    db: Session,
    admin: Superadmin,
    codigo: str,
    *,
    now: Optional[datetime] = None,
) -> bool:
    """
    Valida un código TOTP de 6 dígitos (ventana +-1 paso de 30s) e impide replay
    mediante UPDATE atómico sobre `totp_ultimo_step`.
    """
    limpio = re_digits(codigo)
    if len(limpio) != 6 or not admin.totp_secret_enc:
        return False

    secret = descifrar_totp_secret(admin.totp_secret_enc)
    totp = pyotp.TOTP(secret)
    momento = as_utc(now) or datetime.now(timezone.utc)
    step_actual = int(momento.timestamp()) // 30

    matched_step: Optional[int] = None
    for offset in (0, -1, 1):
        cand = step_actual + offset
        if cand < 0:
            continue
        if totp.verify(limpio, for_time=cand * 30, valid_window=0):
            matched_step = cand
            break

    if matched_step is None:
        return False

    stmt = (
        update(Superadmin)
        .where(
            Superadmin.id == admin.id,
            or_(Superadmin.totp_ultimo_step.is_(None), Superadmin.totp_ultimo_step < matched_step),
        )
        .values(totp_ultimo_step=matched_step)
    )
    res = db.execute(stmt)
    if res.rowcount != 1:
        return False
    db.flush()
    db.refresh(admin)
    return True


def _normalizar_recovery(codigo: str) -> str:
    return (codigo or "").upper().replace("-", "").replace(" ", "").strip()


def generar_y_guardar_recovery_codes(db: Session, admin: Superadmin, cantidad: int = 8) -> List[str]:
    """Revoca los recovery codes previos y genera `cantidad` códigos de un solo uso (hash SHA-256)."""
    db.query(SuperadminRecoveryCode).filter(
        SuperadminRecoveryCode.superadmin_id == admin.id
    ).delete(synchronize_session=False)

    planos: List[str] = []
    for _ in range(cantidad):
        raw = secrets.token_hex(8).upper()  # 16 hex chars (64 bits)
        legible = f"{raw[:4]}-{raw[4:8]}-{raw[8:12]}-{raw[12:16]}"
        planos.append(legible)
        db.add(
            SuperadminRecoveryCode(
                superadmin_id=admin.id,
                codigo_hash=sha256_hex(raw),
            )
        )
    db.flush()
    return planos


def consumir_recovery_code(db: Session, admin: Superadmin, codigo: str) -> bool:
    norm = _normalizar_recovery(codigo)
    if len(norm) < 8:
        return False
    objetivo_hash = sha256_hex(norm)

    disponibles = (
        db.query(SuperadminRecoveryCode)
        .filter(
            SuperadminRecoveryCode.superadmin_id == admin.id,
            SuperadminRecoveryCode.usado_en.is_(None),
        )
        .all()
    )
    ahora = datetime.now(timezone.utc)
    for row in disponibles:
        if secrets.compare_digest(row.codigo_hash, objetivo_hash):
            stmt = (
                update(SuperadminRecoveryCode)
                .where(
                    SuperadminRecoveryCode.id == row.id,
                    SuperadminRecoveryCode.usado_en.is_(None),
                )
                .values(usado_en=ahora)
            )
            res = db.execute(stmt)
            if res.rowcount == 1:
                db.flush()
                return True
    return False


def esta_bloqueado(admin: Superadmin, *, now: Optional[datetime] = None) -> bool:
    locked = as_utc(admin.bloqueado_hasta)
    if not locked:
        return False
    momento = as_utc(now) or datetime.now(timezone.utc)
    return locked > momento


def registrar_intento_fallido(admin: Superadmin, *, now: Optional[datetime] = None) -> None:
    momento = as_utc(now) or datetime.now(timezone.utc)
    admin.intentos_fallidos = (admin.intentos_fallidos or 0) + 1
    if admin.intentos_fallidos >= 10:
        admin.bloqueado_hasta = momento + timedelta(minutes=60)
    elif admin.intentos_fallidos >= 5:
        admin.bloqueado_hasta = momento + timedelta(minutes=15)


def limpiar_intentos_fallidos(admin: Superadmin) -> None:
    admin.intentos_fallidos = 0
    admin.bloqueado_hasta = None


def crear_preauth_token(admin_id: int) -> str:
    ahora = datetime.now(timezone.utc)
    payload = {
        "sub": str(admin_id),
        "purpose": "sa_preauth",
        "jti": secrets.token_urlsafe(12),
        "exp": ahora + timedelta(minutes=5),
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=ALGORITHM)


def verificar_preauth_token(token: str) -> Optional[int]:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
        if payload.get("purpose") != "sa_preauth":
            return None
        sub = payload.get("sub")
        return int(sub) if sub else None
    except (JWTError, ValueError, TypeError):
        return None


def cookie_params(request: Request) -> Tuple[str, str, bool]:
    es_seguro = settings.ENVIRONMENT == "production" or request.url.scheme == "https"
    if es_seguro:
        return "__Host-sa_session", "__Host-sa_csrf", True
    return "sa_session", "sa_csrf", False


def obtener_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "unknown")[:64]


def obtener_ua(request: Request) -> str:
    return (request.headers.get("user-agent") or "")[:300]


def crear_sesion_superadmin(
    db: Session,
    admin: Superadmin,
    request: Request,
    *,
    con_stepup: bool = True,
) -> Tuple[str, str, SuperadminSesion]:
    ahora = datetime.now(timezone.utc)
    raw_token = secrets.token_urlsafe(32)
    raw_csrf = secrets.token_urlsafe(24)
    admin.ultimo_login_en = ahora
    sesion = SuperadminSesion(
        superadmin_id=admin.id,
        token_hash=sha256_hex(raw_token),
        csrf_hash=sha256_hex(raw_csrf),
        ip=obtener_ip(request),
        user_agent=obtener_ua(request),
        stepup_hasta=(ahora + timedelta(minutes=15)) if con_stepup else None,
        ultimo_uso_en=ahora,
        expira_absoluta=ahora + timedelta(hours=settings.SUPERADMIN_SESSION_MAX_HOURS),
    )
    db.add(sesion)
    db.flush()
    return raw_token, raw_csrf, sesion


def fijar_cookies_sesion(
    response: Response,
    request: Request,
    raw_token: str,
    raw_csrf: str,
) -> None:
    session_name, csrf_name, es_seguro = cookie_params(request)
    max_age = settings.SUPERADMIN_SESSION_MAX_HOURS * 3600
    response.set_cookie(
        key=session_name,
        value=raw_token,
        max_age=max_age,
        path="/",
        httponly=True,
        secure=es_seguro,
        samesite="strict",
    )
    response.set_cookie(
        key=csrf_name,
        value=raw_csrf,
        max_age=max_age,
        path="/",
        httponly=False,
        secure=es_seguro,
        samesite="strict",
    )


def limpiar_cookies_sesion(response: Response, request: Request) -> None:
    session_name, csrf_name, es_seguro = cookie_params(request)
    for nombre in (session_name, csrf_name):
        response.delete_cookie(key=nombre, path="/", secure=es_seguro, samesite="strict")


@dataclass
class SuperadminContext:
    admin: Superadmin
    sesion: SuperadminSesion
    csrf_cookie: str


def get_superadmin_ctx(
    request: Request,
    db: Session = Depends(get_db),
) -> SuperadminContext:
    session_name, csrf_name, _ = cookie_params(request)
    raw_token = request.cookies.get(session_name)
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión de superadministrador requerida.",
        )

    sesion = (
        db.query(SuperadminSesion)
        .filter(SuperadminSesion.token_hash == sha256_hex(raw_token))
        .first()
    )
    if not sesion or sesion.revocada_en is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión inválida o cerrada.",
        )

    ahora = datetime.now(timezone.utc)
    if as_utc(sesion.expira_absoluta) <= ahora:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="La sesión máxima expiró. Iniciá sesión nuevamente.",
        )

    idle_limite = as_utc(sesion.ultimo_uso_en) + timedelta(minutes=settings.SUPERADMIN_SESSION_IDLE_MIN)
    if idle_limite <= ahora:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="La sesión expiró por inactividad.",
        )

    admin = db.query(Superadmin).filter(Superadmin.id == sesion.superadmin_id).first()
    if not admin or not admin.activo or esta_bloqueado(admin, now=ahora):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Cuenta de superadministrador inactiva o bloqueada.",
        )

    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        header_csrf = (request.headers.get("X-CSRF-Token") or "").strip()
        if not header_csrf or not secrets.compare_digest(sha256_hex(header_csrf), sesion.csrf_hash):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Token CSRF inválido o ausente.",
            )

    sesion.ultimo_uso_en = ahora
    db.commit()
    return SuperadminContext(
        admin=admin,
        sesion=sesion,
        csrf_cookie=request.cookies.get(csrf_name) or "",
    )


def get_superadmin(ctx: SuperadminContext = Depends(get_superadmin_ctx)) -> Superadmin:
    return ctx.admin


def requiere_stepup(ctx: SuperadminContext = Depends(get_superadmin_ctx)) -> SuperadminContext:
    ahora = datetime.now(timezone.utc)
    stepup = as_utc(ctx.sesion.stepup_hasta)
    if not stepup or stepup <= ahora:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "codigo": "stepup_requerido",
                "mensaje": "Confirmá tu código TOTP actual para ejecutar esta acción sensible.",
            },
        )
    return ctx

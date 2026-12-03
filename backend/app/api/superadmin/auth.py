from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.superadmin_security import (
    SuperadminContext,
    consumir_recovery_code,
    crear_preauth_token,
    crear_sesion_superadmin,
    esta_bloqueado,
    fijar_cookies_sesion,
    get_superadmin_ctx,
    limpiar_cookies_sesion,
    limpiar_intentos_fallidos,
    obtener_ip,
    obtener_ua,
    registrar_intento_fallido,
    verificar_preauth_token,
    verify_superadmin_password,
    verificar_totp_y_actualizar_step,
    as_utc,
)
from app.models.superadmin import Superadmin, SuperadminRecoveryCode
from app.services.audit import auditar

router = APIRouter()


class LoginSchema(BaseModel):
    email: str = Field(..., min_length=3, max_length=150)
    password: str = Field(..., min_length=1, max_length=128)


class TotpStep2Schema(BaseModel):
    preauth_token: str = Field(..., min_length=10)
    codigo: str = Field(..., min_length=6, max_length=12)


class RecoveryStep2Schema(BaseModel):
    preauth_token: str = Field(..., min_length=10)
    codigo_recuperacion: str = Field(..., min_length=8, max_length=32)


class StepUpSchema(BaseModel):
    codigo: str = Field(..., min_length=6, max_length=12)


def _serializar_me(db: Session, ctx: SuperadminContext) -> dict:
    ahora = datetime.now(timezone.utc)
    stepup = as_utc(ctx.sesion.stepup_hasta)
    stepup_activo = bool(stepup and stepup > ahora)
    recovery_disp = (
        db.query(SuperadminRecoveryCode)
        .filter(
            SuperadminRecoveryCode.superadmin_id == ctx.admin.id,
            SuperadminRecoveryCode.usado_en.is_(None),
        )
        .count()
    )
    return {
        "id": ctx.admin.id,
        "email": ctx.admin.email,
        "nombre": ctx.admin.nombre,
        "stepup_activo": stepup_activo,
        "stepup_hasta": stepup.isoformat() if stepup_activo and stepup else None,
        "codigos_recuperacion_disponibles": recovery_disp,
        "totp_configurado": bool(ctx.admin.totp_secret_enc),
    }


@router.post("/login")
def login_paso_1(
    payload: LoginSchema,
    request: Request,
    db: Session = Depends(get_db),
):
    email = payload.email.strip().lower()
    ip = obtener_ip(request)
    ua = obtener_ua(request)
    admin = db.query(Superadmin).filter(Superadmin.email == email).first()

    if admin and esta_bloqueado(admin):
        verify_superadmin_password(payload.password, None)
        auditar(db, actor_id=admin.id, accion="superadmin.login_bloqueado", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Cuenta temporalmente bloqueada por múltiples intentos fallidos. Intentá más tarde.",
        )

    ok = verify_superadmin_password(payload.password, admin.password_hash if admin else None)
    if not admin or not ok or not admin.activo:
        if admin:
            registrar_intento_fallido(admin)
            auditar(db, actor_id=admin.id, accion="superadmin.login_fail", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
            db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciales inválidas.")

    auditar(db, actor_id=admin.id, accion="superadmin.login_step1", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
    db.commit()
    return {
        "requiere_totp": True,
        "preauth_token": crear_preauth_token(admin.id),
    }


@router.post("/totp")
def login_paso_2_totp(
    payload: TotpStep2Schema,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    ip = obtener_ip(request)
    ua = obtener_ua(request)
    admin_id = verificar_preauth_token(payload.preauth_token)
    if not admin_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sesión de acceso expirada. Volvé a iniciar sesión.")

    admin = db.query(Superadmin).filter(Superadmin.id == admin_id, Superadmin.activo == True).first()
    if not admin:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciales inválidas.")
    if esta_bloqueado(admin):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Cuenta bloqueada temporalmente.")

    if not verificar_totp_y_actualizar_step(db, admin, payload.codigo):
        registrar_intento_fallido(admin)
        auditar(db, actor_id=admin.id, accion="superadmin.totp_fail", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Código TOTP inválido o ya utilizado.")

    limpiar_intentos_fallidos(admin)
    raw_token, raw_csrf, sesion = crear_sesion_superadmin(db, admin, request, con_stepup=True)
    auditar(db, actor_id=admin.id, accion="superadmin.login_ok", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
    db.commit()
    fijar_cookies_sesion(response, request, raw_token, raw_csrf)
    ctx = SuperadminContext(admin=admin, sesion=sesion, csrf_cookie=raw_csrf)
    return {
        "message": "Sesión iniciada",
        "csrf_token": raw_csrf,
        "admin": _serializar_me(db, ctx),
    }


@router.post("/recovery")
def login_paso_2_recovery(
    payload: RecoveryStep2Schema,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    ip = obtener_ip(request)
    ua = obtener_ua(request)
    admin_id = verificar_preauth_token(payload.preauth_token)
    if not admin_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sesión de acceso expirada. Volvé a iniciar sesión.")

    admin = db.query(Superadmin).filter(Superadmin.id == admin_id, Superadmin.activo == True).first()
    if not admin:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciales inválidas.")
    if esta_bloqueado(admin):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Cuenta bloqueada temporalmente.")

    if not consumir_recovery_code(db, admin, payload.codigo_recuperacion):
        registrar_intento_fallido(admin)
        auditar(db, actor_id=admin.id, accion="superadmin.recovery_fail", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Código de recuperación inválido o ya utilizado.")

    limpiar_intentos_fallidos(admin)
    raw_token, raw_csrf, sesion = crear_sesion_superadmin(db, admin, request, con_stepup=False)
    auditar(db, actor_id=admin.id, accion="superadmin.recovery_used", entidad_tipo="superadmin", entidad_id=admin.id, ip=ip, ua=ua)
    db.commit()
    fijar_cookies_sesion(response, request, raw_token, raw_csrf)
    ctx = SuperadminContext(admin=admin, sesion=sesion, csrf_cookie=raw_csrf)
    return {
        "message": "Sesión iniciada mediante código de recuperación",
        "csrf_token": raw_csrf,
        "admin": _serializar_me(db, ctx),
    }


@router.post("/stepup")
def activar_stepup(
    payload: StepUpSchema,
    request: Request,
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(get_superadmin_ctx),
):
    ip = obtener_ip(request)
    ua = obtener_ua(request)
    if not verificar_totp_y_actualizar_step(db, ctx.admin, payload.codigo):
        auditar(db, actor_id=ctx.admin.id, accion="superadmin.stepup_fail", entidad_tipo="superadmin", entidad_id=ctx.admin.id, ip=ip, ua=ua)
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Código TOTP inválido o ya utilizado.")

    ctx.sesion.stepup_hasta = datetime.now(timezone.utc) + timedelta(minutes=10)
    auditar(db, actor_id=ctx.admin.id, accion="superadmin.stepup_ok", entidad_tipo="superadmin", entidad_id=ctx.admin.id, ip=ip, ua=ua)
    db.commit()
    return {
        "stepup_activo": True,
        "stepup_hasta": ctx.sesion.stepup_hasta.isoformat(),
    }


@router.post("/logout")
def logout_superadmin(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(get_superadmin_ctx),
):
    ctx.sesion.revocada_en = datetime.now(timezone.utc)
    auditar(
        db,
        actor_id=ctx.admin.id,
        accion="superadmin.logout",
        entidad_tipo="superadmin",
        entidad_id=ctx.admin.id,
        ip=obtener_ip(request),
        ua=obtener_ua(request),
    )
    db.commit()
    limpiar_cookies_sesion(response, request)
    return {"message": "Sesión cerrada correctamente."}


@router.get("/me")
def perfil_superadmin(
    db: Session = Depends(get_db),
    ctx: SuperadminContext = Depends(get_superadmin_ctx),
):
    return {
        "csrf_token": ctx.csrf_cookie,
        "admin": _serializar_me(db, ctx),
    }

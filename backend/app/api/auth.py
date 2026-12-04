import hashlib
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session
from datetime import datetime, timedelta, timezone
from email_validator import validate_email, EmailNotValidError
from pydantic import BaseModel, Field
from typing import Optional

from app.core.database import get_db
from app.api.dependencies import get_current_tenant, get_tenant_user
from app.models.tenant import Tenant
from app.models.usuario import Usuario
from app.models.sesion import SesionVerificacion
from app.core.security import (
    get_password_hash, 
    verify_password_constant_time, 
    create_access_token, 
    generate_verification_token
)
from app.core.email import send_verification_email

router = APIRouter()

COMMON_PASSWORDS = {"12345678", "password", "contraseña", "qwerty123", "admin1234", "printly123"}

class RegistroSchema(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=60)
    apellido: str = Field("", max_length=60)
    email: str = Field(..., max_length=150)
    telefono: Optional[str] = Field(None, max_length=30)
    password: str = Field(..., min_length=8, max_length=72)

class ReenviarEmailSchema(BaseModel):
    email: str

@router.post("/registro")
def registrar_usuario(
    payload: RegistroSchema, 
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant)
):
    nombre_limpio = payload.nombre.strip()
    if not nombre_limpio:
        raise HTTPException(status_code=400, detail="El nombre no puede estar vacío (BUG-24)")

    if payload.password.lower() in COMMON_PASSWORDS:
        raise HTTPException(status_code=400, detail="La contraseña elegida es demasiado común o insegura (SEC-06)")

    try:
        valid = validate_email(payload.email, check_deliverability=False)
        email = valid.normalized.lower()
    except EmailNotValidError as e:
        raise HTTPException(status_code=400, detail=str(e))

    existing = db.query(Usuario).filter(
        Usuario.email == email, 
        Usuario.tenant_id == tenant.id
    ).first()
    if existing:
        raise HTTPException(status_code=400, detail="El email ya está registrado en este comercio")

    nuevo_usuario = Usuario(
        tenant_id=tenant.id,
        nombre=nombre_limpio,
        apellido=payload.apellido.strip(),
        email=email,
        telefono=payload.telefono.strip() if payload.telefono else None,
        password_hash=get_password_hash(payload.password),
        email_verificado=False,
        activo=True,
        rol="cliente"
    )
    db.add(nuevo_usuario)
    db.commit()
    db.refresh(nuevo_usuario)

    # Crear token de verificación válido por 24 horas (BUG-19)
    token = generate_verification_token()
    expira_en = datetime.now(timezone.utc) + timedelta(hours=24)
    sesion_verif = SesionVerificacion(
        tenant_id=tenant.id,
        usuario_id=nuevo_usuario.id,
        token=token,
        tipo="registro_mail",
        usado=False,
        expira_en=expira_en
    )
    db.add(sesion_verif)
    db.commit()

    # Despachar email
    send_verification_email(email, token, tenant.subdominio)

    return {"message": "Usuario creado. Revisá tu email para verificar la cuenta."}

def _procesar_verificacion(token: str, db: Session):
    sesion = db.query(SesionVerificacion).filter(
        SesionVerificacion.token == token, 
        SesionVerificacion.usado == False
    ).first()
    if not sesion:
        raise HTTPException(status_code=400, detail="Token inválido o ya usado")

    # Validar expiración de 24 horas usando UTC aware (BUG-19)
    now_utc = datetime.now(timezone.utc)
    expira_aware = sesion.expira_en if sesion.expira_en.tzinfo else sesion.expira_en.replace(tzinfo=timezone.utc)
    if expira_aware < now_utc:
        raise HTTPException(status_code=400, detail="El link de verificación ha expirado. Solicitá uno nuevo.")

    usuario = db.query(Usuario).filter(Usuario.id == sesion.usuario_id).first()
    if not usuario:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")

    usuario.email_verificado = True
    sesion.usado = True
    db.commit()
    return {"message": "Email verificado correctamente. Ya podés iniciar sesión."}

@router.get("/verificar/{token}")
def verificar_email(token: str, db: Session = Depends(get_db)):
    return _procesar_verificacion(token, db)

@router.post("/verificar/{token}")
def verificar_email_post(token: str, db: Session = Depends(get_db)):
    """Soporte para verificación idempotente por POST (SEC-14)"""
    return _procesar_verificacion(token, db)

@router.post("/reenviar-verificacion")
def reenviar_verificacion(
    payload: ReenviarEmailSchema,
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant)
):
    """Permite solicitar un nuevo link de verificación si el anterior expiró (SEC-14)"""
    email = payload.email.strip().lower()
    usuario = db.query(Usuario).filter(
        Usuario.email == email,
        Usuario.tenant_id == tenant.id
    ).first()

    if usuario and not usuario.email_verificado:
        token = generate_verification_token()
        expira_en = datetime.now(timezone.utc) + timedelta(hours=24)
        sesion_verif = SesionVerificacion(
            tenant_id=tenant.id,
            usuario_id=usuario.id,
            token=token,
            tipo="registro_mail",
            usado=False,
            expira_en=expira_en
        )
        db.add(sesion_verif)
        db.commit()
        send_verification_email(email, token, tenant.subdominio)

    # Respuesta genérica para evitar enumeración (SEC-06)
    return {"message": "Si la cuenta existe y está pendiente de verificación, te enviamos un nuevo enlace."}

@router.post("/login")
def login(
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
    tenant: Tenant = Depends(get_current_tenant)
):
    email = form_data.username.lower().strip()
    usuario = db.query(Usuario).filter(
        Usuario.email == email, 
        Usuario.tenant_id == tenant.id
    ).first()

    # Verificación en tiempo constante para mitigar enumeración por timing (SEC-06)
    pwd_valid = verify_password_constant_time(
        form_data.password, 
        usuario.password_hash if usuario else None
    )

    if not usuario or not pwd_valid:
        # BUG-25: 401 Unauthorized para credenciales inválidas en lugar de 400
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, 
            detail="Email o contraseña incorrectos",
            headers={"WWW-Authenticate": "Bearer"}
        )
        
    if not usuario.activo:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Tu cuenta está desactivada")

    if not usuario.email_verificado:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, 
            detail="Por favor verificá tu email antes de iniciar sesión. Revisá tu casilla de correo."
        )

    # SEC-08: Token incluye 'tid' (tenant_id)
    access_token = create_access_token(data={
        "sub": str(usuario.id), 
        "rol": usuario.rol,
        "tid": usuario.tenant_id
    })
    return {
        "access_token": access_token, 
        "token_type": "bearer",
        "usuario": {
            "id": usuario.id,
            "nombre": usuario.nombre,
            "apellido": usuario.apellido,
            "email": usuario.email,
            "rol": usuario.rol,
            "tenant_id": usuario.tenant_id
        }
    }

@router.get("/me")
def get_mi_perfil(user: Usuario = Depends(get_tenant_user)):
    return {
        "id": user.id,
        "nombre": user.nombre,
        "apellido": user.apellido,
        "email": user.email,
        "telefono": user.telefono,
        "rol": user.rol,
        "email_verificado": user.email_verificado,
        "tenant_id": user.tenant_id
    }

class ActualizarPerfilSchema(BaseModel):
    nombre: str = Field(..., min_length=1, max_length=60)
    apellido: str = Field("", max_length=60)
    telefono: Optional[str] = Field(None, max_length=30)

@router.patch("/me")
def actualizar_mi_perfil(
    payload: ActualizarPerfilSchema,
    db: Session = Depends(get_db),
    user: Usuario = Depends(get_tenant_user)
):
    """Permite al usuario autenticado actualizar su nombre, apellido y teléfono."""
    nombre_limpio = payload.nombre.strip()
    if not nombre_limpio:
        raise HTTPException(status_code=400, detail="El nombre no puede estar vacío")

    user.nombre = nombre_limpio
    user.apellido = (payload.apellido or "").strip()
    user.telefono = payload.telefono.strip() if payload.telefono and payload.telefono.strip() else None
    db.commit()
    db.refresh(user)
    return {
        "id": user.id,
        "nombre": user.nombre,
        "apellido": user.apellido,
        "email": user.email,
        "telefono": user.telefono,
        "rol": user.rol,
        "email_verificado": user.email_verificado,
        "tenant_id": user.tenant_id
    }

class CambiarPasswordSchema(BaseModel):
    password_actual: str = Field(..., min_length=1, max_length=72)
    password_nueva: str = Field(..., min_length=8, max_length=72)

@router.post("/cambiar-password")
def cambiar_mi_password(
    payload: CambiarPasswordSchema,
    db: Session = Depends(get_db),
    user: Usuario = Depends(get_tenant_user)
):
    """Permite al usuario autenticado cambiar su contraseña verificando la actual."""
    if not verify_password_constant_time(payload.password_actual, user.password_hash):
        raise HTTPException(status_code=400, detail="La contraseña actual es incorrecta")
    if payload.password_nueva.lower() in COMMON_PASSWORDS:
        raise HTTPException(status_code=400, detail="La contraseña elegida es demasiado común o insegura")
    user.password_hash = get_password_hash(payload.password_nueva)
    db.commit()
    return {"message": "Contraseña actualizada correctamente."}

class ActivarCuentaSchema(BaseModel):
    token: str = Field(..., min_length=1)
    password: str = Field(..., min_length=8, max_length=72)

@router.post("/activar")
def activar_cuenta_admin(
    payload: ActivarCuentaSchema,
    db: Session = Depends(get_db)
):
    """
    Activa la cuenta del administrador de un tenant nuevo (F1.3).
    Valida el token mediante SHA-256, asegura que sea de uso único, no expirado,
    aplica la política de contraseñas y fija la contraseña del administrador.
    """
    token_hash = hashlib.sha256(payload.token.strip().encode("utf-8")).hexdigest()
    sesion = db.query(SesionVerificacion).filter(
        SesionVerificacion.token == token_hash,
        SesionVerificacion.tipo == "activacion_admin",
        SesionVerificacion.usado == False
    ).first()

    if not sesion:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El enlace de activación es inválido o ya ha sido utilizado."
        )

    ahora = datetime.now(timezone.utc)
    exp = sesion.expira_en
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    if exp < ahora:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El enlace de activación ha expirado."
        )

    if payload.password.lower() in COMMON_PASSWORDS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La contraseña elegida es demasiado común o insegura (SEC-06)."
        )

    admin = db.query(Usuario).filter(Usuario.id == sesion.usuario_id).first()
    if not admin:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Usuario no encontrado.")

    admin.password_hash = get_password_hash(payload.password)
    admin.email_verificado = True
    admin.activo = True
    sesion.usado = True

    db.commit()
    return {"message": "Cuenta activada exitosamente. Ya podés iniciar sesión en la plataforma."}


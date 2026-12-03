from sqlalchemy import Column, Integer, String, Boolean, DateTime, ForeignKey, Text, JSON
from sqlalchemy.sql import func
from app.models.base import Base


class Superadmin(Base):
    __tablename__ = "superadmins"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(180), unique=True, nullable=False, index=True)
    nombre = Column(String(120), nullable=False, default="Superadmin", server_default="Superadmin")
    password_hash = Column(String, nullable=False)
    totp_secret_enc = Column(Text, nullable=False)
    totp_activado_en = Column(DateTime(timezone=True), nullable=True)
    totp_ultimo_step = Column(Integer, nullable=True)
    activo = Column(Boolean, nullable=False, default=True, server_default="1")
    intentos_fallidos = Column(Integer, nullable=False, default=0, server_default="0")
    bloqueado_hasta = Column(DateTime(timezone=True), nullable=True)
    ultimo_login_en = Column(DateTime(timezone=True), nullable=True)
    creado_en = Column(DateTime(timezone=True), server_default=func.now())


class SuperadminRecoveryCode(Base):
    __tablename__ = "superadmin_recovery_codes"

    id = Column(Integer, primary_key=True, index=True)
    superadmin_id = Column(Integer, ForeignKey("superadmins.id", ondelete="CASCADE"), nullable=False, index=True)
    codigo_hash = Column(String(64), nullable=False)
    usado_en = Column(DateTime(timezone=True), nullable=True)


class SuperadminSesion(Base):
    __tablename__ = "superadmin_sesiones"

    id = Column(Integer, primary_key=True, index=True)
    superadmin_id = Column(Integer, ForeignKey("superadmins.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash = Column(String(64), unique=True, nullable=False, index=True)
    csrf_hash = Column(String(64), nullable=False)
    creado_en = Column(DateTime(timezone=True), server_default=func.now())
    ultimo_uso_en = Column(DateTime(timezone=True), server_default=func.now())
    expira_absoluta = Column(DateTime(timezone=True), nullable=False)
    stepup_hasta = Column(DateTime(timezone=True), nullable=True)
    ip = Column(String(64), nullable=True)
    user_agent = Column(String(300), nullable=True)
    revocada_en = Column(DateTime(timezone=True), nullable=True)


class SuperadminAudit(Base):
    __tablename__ = "superadmin_audit"

    id = Column(Integer, primary_key=True, index=True)
    ts = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    superadmin_id = Column(Integer, ForeignKey("superadmins.id", ondelete="SET NULL"), nullable=True, index=True)
    accion = Column(String(80), nullable=False, index=True)
    tenant_id = Column(Integer, nullable=True, index=True)
    objetivo = Column(String(160), nullable=True)
    resultado = Column(String(20), nullable=False, default="ok", server_default="ok")
    ip = Column(String(64), nullable=True)
    user_agent = Column(String(300), nullable=True)
    detalle = Column(JSON, nullable=True)

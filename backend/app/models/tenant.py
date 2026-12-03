from sqlalchemy import Column, Integer, String, Boolean, DateTime, Text, JSON, text
from sqlalchemy.sql import func
from app.models.base import Base

class Tenant(Base):
    __tablename__ = "tenants"

    id = Column(Integer, primary_key=True, index=True)
    subdominio = Column(String, unique=True, index=True, nullable=False)
    nombre_negocio = Column(String, nullable=False)
    logo_url = Column(String, nullable=True)
    color_marca = Column(String, nullable=True)
    activo = Column(Boolean, default=True)
    plan_suscripcion = Column(String, nullable=True) # Conservado por compatibilidad histórica
    creado_en = Column(DateTime(timezone=True), server_default=func.now())

    # --- Fase F1: Ciclo de vida y límites por plan ---
    # provisionando · activo · suspendido · pendiente_borrado · eliminado
    estado = Column(String(20), nullable=False, default="activo", server_default="activo")
    plan = Column(String(30), nullable=False, default="inicial", server_default="inicial")
    
    # Sobrescritura de límites por tenant (NULL = usar el valor del plan)
    max_archivos_pedido = Column(Integer, nullable=True)
    max_mb_archivo = Column(Integer, nullable=True)
    max_mb_pedido = Column(Integer, nullable=True)
    max_sucursales = Column(Integer, nullable=True)
    max_operadores = Column(Integer, nullable=True)
    cuota_storage_mb = Column(Integer, nullable=True)

    notas_internas = Column(Text, nullable=True)
    suspendido_en = Column(DateTime(timezone=True), nullable=True)
    motivo_suspension = Column(Text, nullable=True)
    borrado_programado_en = Column(DateTime(timezone=True), nullable=True)

    # Redirección tras renombrar subdominio
    subdominio_anterior = Column(String, nullable=True)
    subdominio_anterior_hasta = Column(DateTime(timezone=True), nullable=True)

    creado_por_superadmin_id = Column(Integer, nullable=True)

    # Campos personalizados por documento definidos por cada comercio
    campos_personalizados = Column(JSON, nullable=False, default=list, server_default=text("'[]'"))

    # Cobros, alias bancarios y perfil operativo ampliado del negocio
    politica_pago = Column(String(30), nullable=False, default="solo_local", server_default="solo_local")
    porcentaje_sena = Column(Integer, nullable=False, default=100, server_default="100")
    cuentas_cobro = Column(JSON, nullable=False, default=list, server_default=text("'[]'"))
    whatsapp_contacto = Column(String(40), nullable=True)
    horario_atencion = Column(String(160), nullable=True)
    mensaje_bienvenida = Column(Text, nullable=True)

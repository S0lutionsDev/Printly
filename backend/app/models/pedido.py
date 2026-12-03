from sqlalchemy import Column, Integer, String, Boolean, DateTime, ForeignKey, Numeric, Text, JSON, UniqueConstraint, Index
from sqlalchemy.sql import func
from app.models.base import Base

class Pedido(Base):
    __tablename__ = "pedidos"

    id = Column(Integer, primary_key=True, index=True)
    tenant_id = Column(Integer, ForeignKey("tenants.id"), nullable=False, index=True)
    sucursal_id = Column(Integer, ForeignKey("sucursales.id"), nullable=False, index=True)
    usuario_id = Column(Integer, ForeignKey("usuarios.id"), nullable=True, index=True)
    codigo = Column(String(32), nullable=False, index=True)
    contacto_invitado_nombre = Column(String, nullable=True)
    contacto_invitado_mail_o_tel = Column(String, nullable=True)
    token_seguimiento = Column(String, unique=True, index=True, nullable=True)
    descripcion_trabajo = Column(Text, nullable=True)
    estado = Column(String, default="recibido", nullable=False) # recibido, en_cola, imprimiendo, listo, entregado, expirado, cancelado
    cantidad_copias = Column(Integer, default=1, nullable=False)
    rango_paginas = Column(String, nullable=True)
    color = Column(Boolean, default=False, nullable=False)
    tamano_papel = Column(String, default="A4", nullable=False)
    doble_faz = Column(Boolean, default=False, nullable=False)
    precio_estimado = Column(Numeric(10, 2), nullable=True)
    nota_interna = Column(Text, nullable=True)
    operador_asignado = Column(String, nullable=True)
    creado_en = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    expira_en = Column(DateTime(timezone=True), nullable=True)
    impreso_en = Column(DateTime(timezone=True), nullable=True)

    # Cobros por transferencia / alias y verificación de comprobante
    estado_pago = Column(String(30), nullable=False, default="pendiente", server_default="pendiente")
    monto_a_transferir = Column(Numeric(10, 2), nullable=True)
    alias_usado = Column(String(120), nullable=True)
    referencia_pago = Column(String(120), nullable=True)
    comprobante_path = Column(String, nullable=True)
    comprobante_nombre = Column(String, nullable=True)
    comprobante_sha256 = Column(String(64), nullable=True, index=True)
    comprobante_metadata = Column(JSON, nullable=True)
    comprobante_subido_en = Column(DateTime(timezone=True), nullable=True)
    pago_verificado_por_id = Column(Integer, nullable=True)
    pago_verificado_en = Column(DateTime(timezone=True), nullable=True)
    motivo_rechazo_pago = Column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint("tenant_id", "codigo", name="uq_pedidos_tenant_codigo"),
        Index("ix_pedidos_tenant_creado", "tenant_id", "creado_en"),
        Index("ix_pedidos_tenant_estado", "tenant_id", "estado"),
    )

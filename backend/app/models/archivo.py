from sqlalchemy import Column, Integer, String, DateTime, ForeignKey, Boolean, Numeric, JSON, select, event
from sqlalchemy.sql import func
from app.models.base import Base

class Archivo(Base):
    __tablename__ = "archivos"

    id = Column(Integer, primary_key=True, index=True)
    tenant_id = Column(Integer, ForeignKey("tenants.id"), nullable=False, index=True)
    pedido_id = Column(Integer, ForeignKey("pedidos.id"), nullable=False, index=True)
    path_storage = Column(String, nullable=False)
    nombre_original = Column(String, nullable=False)
    tamano_bytes = Column(Integer, nullable=False)
    cantidad_paginas_detectada = Column(Integer, nullable=True)
    subido_en = Column(DateTime(timezone=True), server_default=func.now())

    # --- Configuración de impresión por archivo (F-05) ---
    orden = Column(Integer, nullable=False, default=0, server_default="0")
    cantidad_copias = Column(Integer, nullable=False, default=1, server_default="1")
    color = Column(Boolean, nullable=False, default=False, server_default="0")
    tamano_papel = Column(String(16), nullable=False, default="A4", server_default="A4")
    doble_faz = Column(Boolean, nullable=False, default=False, server_default="0")
    precio_subtotal = Column(Numeric(10, 2), nullable=True)
    impreso_en = Column(DateTime(timezone=True), nullable=True)
    opciones_extra = Column(JSON, nullable=True)


@event.listens_for(Archivo, "before_insert")
def _auto_populate_tenant_id(mapper, connection, target):
    """
    Si tenant_id no fue provisto explícitamente pero existe pedido_id,
    se deduce automáticamente de pedidos.tenant_id para garantizar retrocompatibilidad.
    """
    if target.tenant_id is None and target.pedido_id is not None:
        from app.models.pedido import Pedido
        res = connection.execute(
            select(Pedido.tenant_id).where(Pedido.id == target.pedido_id)
        ).scalar()
        if res is not None:
            target.tenant_id = res

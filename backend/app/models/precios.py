from sqlalchemy import Column, Integer, Numeric, Boolean, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.sql import func
from app.models.base import Base

class PreciosConfig(Base):
    __tablename__ = "precios_config"

    id = Column(Integer, primary_key=True, index=True)
    tenant_id = Column(Integer, ForeignKey("tenants.id"), nullable=False, index=True)
    sucursal_id = Column(Integer, ForeignKey("sucursales.id"), nullable=True, index=True)
    precio_bn_pagina = Column(Numeric(10, 2), nullable=False)
    precio_color_pagina = Column(Numeric(10, 2), nullable=False)
    recargo_a3 = Column(Numeric(10, 2), nullable=True)
    recargo_oficio = Column(Numeric(10, 2), nullable=True)
    descuento_doble_faz = Column(Numeric(10, 2), nullable=True)
    ofrece_a3 = Column(Boolean, default=True, nullable=False)
    ofrece_oficio = Column(Boolean, default=True, nullable=False)
    actualizado_en = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())

    __table_args__ = (
        UniqueConstraint("tenant_id", "sucursal_id", name="uq_precios_tenant_sucursal"),
    )

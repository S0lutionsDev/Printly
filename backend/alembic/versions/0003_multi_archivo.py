"""multi archivo: configuracion de impresion por archivo

Revision ID: 0003_multi_archivo
Revises: 0002_security_indexes
Create Date: 2026-11-09 23:00:00.000000

"""
from typing import Sequence, Union
import sqlalchemy as sa
from alembic import op

revision: str = "0003_multi_archivo"
down_revision: Union[str, None] = "0002_security_indexes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("archivos") as b:
        b.add_column(sa.Column("orden", sa.Integer(), nullable=False, server_default="0"))
        b.add_column(sa.Column("cantidad_copias", sa.Integer(), nullable=False, server_default="1"))
        b.add_column(sa.Column("color", sa.Boolean(), nullable=False, server_default=sa.false()))
        b.add_column(sa.Column("tamano_papel", sa.String(16), nullable=False, server_default="A4"))
        b.add_column(sa.Column("doble_faz", sa.Boolean(), nullable=False, server_default=sa.false()))
        b.add_column(sa.Column("precio_subtotal", sa.Numeric(10, 2), nullable=True))
        b.add_column(sa.Column("impreso_en", sa.DateTime(timezone=True), nullable=True))

    # Backfill: los pedidos viejos tienen 1 archivo -> hereda la configuración del pedido.
    bind = op.get_bind()
    try:
        filas = bind.execute(sa.text(
            "SELECT a.id AS aid, p.cantidad_copias, p.color, p.tamano_papel, p.doble_faz, "
            "       p.rango_paginas, p.precio_estimado, a.cantidad_paginas_detectada "
            "FROM archivos a JOIN pedidos p ON p.id = a.pedido_id"
        )).fetchall()
        for f in filas:
            pag = f.cantidad_paginas_detectada
            if pag is None:
                pag = int(f.rango_paginas) if (f.rango_paginas and str(f.rango_paginas).isdigit()) else 1
            bind.execute(sa.text(
                "UPDATE archivos SET cantidad_copias=:c, color=:col, tamano_papel=:t, "
                "doble_faz=:d, cantidad_paginas_detectada=:pg, precio_subtotal=:pr WHERE id=:id"
            ), {"c": f.cantidad_copias or 1, "col": bool(f.color), "t": f.tamano_papel or "A4",
                "d": bool(f.doble_faz), "pg": pag, "pr": f.precio_estimado, "id": f.aid})
    except Exception:
        # En migraciones iniciales o BD vacía, continuar
        pass


def downgrade() -> None:
    with op.batch_alter_table("archivos") as b:
        for col in ("impreso_en", "precio_subtotal", "doble_faz", "tamano_papel",
                    "color", "cantidad_copias", "orden"):
            b.drop_column(col)


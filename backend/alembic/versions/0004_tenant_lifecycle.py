"""tenant lifecycle and storage isolation

Revision ID: 0004_tenant_lifecycle
Revises: 0003_multi_archivo
Create Date: 2026-11-12 21:00:00.000000

"""
from typing import Sequence, Union
import sqlalchemy as sa
from alembic import op

revision: str = "0004_tenant_lifecycle"
down_revision: Union[str, None] = "0003_multi_archivo"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Agregar columnas a tenants
    with op.batch_alter_table("tenants") as b:
        b.add_column(sa.Column("estado", sa.String(20), nullable=False, server_default="activo"))
        b.add_column(sa.Column("plan", sa.String(30), nullable=False, server_default="inicial"))
        b.add_column(sa.Column("max_archivos_pedido", sa.Integer(), nullable=True))
        b.add_column(sa.Column("max_mb_archivo", sa.Integer(), nullable=True))
        b.add_column(sa.Column("max_mb_pedido", sa.Integer(), nullable=True))
        b.add_column(sa.Column("max_sucursales", sa.Integer(), nullable=True))
        b.add_column(sa.Column("max_operadores", sa.Integer(), nullable=True))
        b.add_column(sa.Column("cuota_storage_mb", sa.Integer(), nullable=True))
        b.add_column(sa.Column("notas_internas", sa.Text(), nullable=True))
        b.add_column(sa.Column("suspendido_en", sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("motivo_suspension", sa.Text(), nullable=True))
        b.add_column(sa.Column("borrado_programado_en", sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("subdominio_anterior", sa.String(), nullable=True))
        b.add_column(sa.Column("subdominio_anterior_hasta", sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("creado_por_superadmin_id", sa.Integer(), nullable=True))

    # 2. Backfill tenants.estado según activo
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        bind.execute(sa.text("UPDATE tenants SET estado = 'activo' WHERE activo IS TRUE"))
        bind.execute(sa.text("UPDATE tenants SET estado = 'suspendido' WHERE activo IS FALSE"))
    else:
        bind.execute(sa.text("UPDATE tenants SET estado = 'activo' WHERE activo = 1"))
        bind.execute(sa.text("UPDATE tenants SET estado = 'suspendido' WHERE activo = 0"))

    # 3. Agregar tenant_id a archivos con backfill y constraint
    with op.batch_alter_table("archivos") as b:
        b.add_column(sa.Column("tenant_id", sa.Integer(), nullable=True))

    bind.execute(sa.text(
        "UPDATE archivos SET tenant_id = (SELECT tenant_id FROM pedidos WHERE pedidos.id = archivos.pedido_id)"
    ))

    with op.batch_alter_table("archivos") as b:
        b.alter_column("tenant_id", existing_type=sa.Integer(), nullable=False)
        b.create_index("ix_archivos_tenant_id", ["tenant_id"])
        b.create_foreign_key("fk_archivos_tenant_id", "tenants", ["tenant_id"], ["id"])


def downgrade() -> None:
    with op.batch_alter_table("archivos") as b:
        b.drop_constraint("fk_archivos_tenant_id", type_="foreignkey")
        b.drop_index("ix_archivos_tenant_id")
        b.drop_column("tenant_id")

    with op.batch_alter_table("tenants") as b:
        for col in (
            "creado_por_superadmin_id",
            "subdominio_anterior_hasta",
            "subdominio_anterior",
            "borrado_programado_en",
            "motivo_suspension",
            "suspendido_en",
            "notas_internas",
            "cuota_storage_mb",
            "max_operadores",
            "max_sucursales",
            "max_mb_pedido",
            "max_mb_archivo",
            "max_archivos_pedido",
            "plan",
            "estado",
        ):
            b.drop_column(col)


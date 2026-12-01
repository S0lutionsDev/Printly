"""custom document fields per tenant

Revision ID: 0005_campos_personalizados
Revises: 0004_tenant_lifecycle
Create Date: 2026-12-01 20:40:00.000000

"""
from typing import Sequence, Union
import sqlalchemy as sa
from alembic import op

revision: str = "0005_campos_personalizados"
down_revision: Union[str, None] = "0004_tenant_lifecycle"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("tenants") as b:
        b.add_column(
            sa.Column(
                "campos_personalizados",
                sa.JSON(),
                nullable=False,
                server_default=sa.text("'[]'"),
            )
        )

    with op.batch_alter_table("archivos") as b:
        b.add_column(sa.Column("opciones_extra", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("archivos") as b:
        b.drop_column("opciones_extra")

    with op.batch_alter_table("tenants") as b:
        b.drop_column("campos_personalizados")

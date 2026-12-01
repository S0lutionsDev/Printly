"""security_indexes_and_pricing_options

Revision ID: 0002_security_indexes
Revises: 0001_initial_schema
Create Date: 2026-11-09 18:00:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = '0002_security_indexes'
down_revision: Union[str, None] = '0001_initial_schema'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

def upgrade() -> None:
    # Columnas nuevas y restricción única en precios_config (BUG-18, BUG-21)
    with op.batch_alter_table('precios_config') as batch_op:
        batch_op.add_column(sa.Column('ofrece_a3', sa.Boolean(), server_default=sa.text('true'), nullable=False))
        batch_op.add_column(sa.Column('ofrece_oficio', sa.Boolean(), server_default=sa.text('true'), nullable=False))
        batch_op.create_unique_constraint('uq_precios_tenant_sucursal', ['tenant_id', 'sucursal_id'])

    # Índices en pedidos (BUG-10)
    op.create_index('ix_pedidos_tenant_id', 'pedidos', ['tenant_id'], unique=False)
    op.create_index('ix_pedidos_sucursal_id', 'pedidos', ['sucursal_id'], unique=False)
    op.create_index('ix_pedidos_usuario_id', 'pedidos', ['usuario_id'], unique=False)
    op.create_index('ix_pedidos_tenant_creado', 'pedidos', ['tenant_id', 'creado_en'], unique=False)
    op.create_index('ix_pedidos_tenant_estado', 'pedidos', ['tenant_id', 'estado'], unique=False)

    # Índice en archivos (BUG-10)
    op.create_index('ix_archivos_pedido_id', 'archivos', ['pedido_id'], unique=False)

def downgrade() -> None:
    op.drop_index('ix_archivos_pedido_id', table_name='archivos')
    op.drop_index('ix_pedidos_tenant_estado', table_name='pedidos')
    op.drop_index('ix_pedidos_tenant_creado', table_name='pedidos')
    op.drop_index('ix_pedidos_usuario_id', table_name='pedidos')
    op.drop_index('ix_pedidos_sucursal_id', table_name='pedidos')
    op.drop_index('ix_pedidos_tenant_id', table_name='pedidos')
    with op.batch_alter_table('precios_config') as batch_op:
        batch_op.drop_constraint('uq_precios_tenant_sucursal', type_='unique')
        batch_op.drop_column('ofrece_oficio')
        batch_op.drop_column('ofrece_a3')

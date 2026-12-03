"""payments by alias, expanded business config, and superadmin tables

Revision ID: 0006_pagos_negocio_y_superadmin
Revises: 0005_campos_personalizados
Create Date: 2026-12-02 22:05:00.000000

"""
from typing import Sequence, Union
import sqlalchemy as sa
from alembic import op

revision: str = "0006_pagos_negocio_y_superadmin"
down_revision: Union[str, None] = "0005_campos_personalizados"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Tenants: pagos, alias y perfil operativo ampliado
    with op.batch_alter_table("tenants") as b:
        b.add_column(sa.Column("politica_pago", sa.String(30), nullable=False, server_default="solo_local"))
        b.add_column(sa.Column("porcentaje_sena", sa.Integer(), nullable=False, server_default="100"))
        b.add_column(sa.Column("cuentas_cobro", sa.JSON(), nullable=False, server_default=sa.text("'[]'")))
        b.add_column(sa.Column("whatsapp_contacto", sa.String(40), nullable=True))
        b.add_column(sa.Column("horario_atencion", sa.String(160), nullable=True))
        b.add_column(sa.Column("mensaje_bienvenida", sa.Text(), nullable=True))

    # 2. Sucursales: horario y whatsapp propio
    with op.batch_alter_table("sucursales") as b:
        b.add_column(sa.Column("horario", sa.String(120), nullable=True))
        b.add_column(sa.Column("whatsapp", sa.String(40), nullable=True))

    # 3. Pedidos: seguimiento de pago y comprobante
    with op.batch_alter_table("pedidos") as b:
        b.add_column(sa.Column("estado_pago", sa.String(30), nullable=False, server_default="pendiente"))
        b.add_column(sa.Column("monto_a_transferir", sa.Numeric(10, 2), nullable=True))
        b.add_column(sa.Column("alias_usado", sa.String(120), nullable=True))
        b.add_column(sa.Column("referencia_pago", sa.String(120), nullable=True))
        b.add_column(sa.Column("comprobante_path", sa.String(), nullable=True))
        b.add_column(sa.Column("comprobante_nombre", sa.String(), nullable=True))
        b.add_column(sa.Column("comprobante_sha256", sa.String(64), nullable=True))
        b.add_column(sa.Column("comprobante_metadata", sa.JSON(), nullable=True))
        b.add_column(sa.Column("comprobante_subido_en", sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("pago_verificado_por_id", sa.Integer(), nullable=True))
        b.add_column(sa.Column("pago_verificado_en", sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("motivo_rechazo_pago", sa.Text(), nullable=True))
        b.create_index("ix_pedidos_comprobante_sha256", ["comprobante_sha256"])

    # 4. Tablas de Superadmin (F2)
    op.create_table(
        "superadmins",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("email", sa.String(180), nullable=False),
        sa.Column("nombre", sa.String(120), nullable=False, server_default="Superadmin"),
        sa.Column("password_hash", sa.String(), nullable=False),
        sa.Column("totp_secret_enc", sa.Text(), nullable=False),
        sa.Column("totp_activado_en", sa.DateTime(timezone=True), nullable=True),
        sa.Column("totp_ultimo_step", sa.Integer(), nullable=True),
        sa.Column("activo", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("intentos_fallidos", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("bloqueado_hasta", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ultimo_login_en", sa.DateTime(timezone=True), nullable=True),
        sa.Column("creado_en", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_superadmins_id", "superadmins", ["id"])
    op.create_index("ix_superadmins_email", "superadmins", ["email"], unique=True)

    op.create_table(
        "superadmin_recovery_codes",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("superadmin_id", sa.Integer(), sa.ForeignKey("superadmins.id", ondelete="CASCADE"), nullable=False),
        sa.Column("codigo_hash", sa.String(64), nullable=False),
        sa.Column("usado_en", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_superadmin_recovery_codes_id", "superadmin_recovery_codes", ["id"])
    op.create_index("ix_superadmin_recovery_codes_superadmin_id", "superadmin_recovery_codes", ["superadmin_id"])

    op.create_table(
        "superadmin_sesiones",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("superadmin_id", sa.Integer(), sa.ForeignKey("superadmins.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("csrf_hash", sa.String(64), nullable=False),
        sa.Column("creado_en", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("ultimo_uso_en", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("expira_absoluta", sa.DateTime(timezone=True), nullable=False),
        sa.Column("stepup_hasta", sa.DateTime(timezone=True), nullable=True),
        sa.Column("ip", sa.String(64), nullable=True),
        sa.Column("user_agent", sa.String(300), nullable=True),
        sa.Column("revocada_en", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_superadmin_sesiones_id", "superadmin_sesiones", ["id"])
    op.create_index("ix_superadmin_sesiones_superadmin_id", "superadmin_sesiones", ["superadmin_id"])
    op.create_index("ix_superadmin_sesiones_token_hash", "superadmin_sesiones", ["token_hash"], unique=True)

    op.create_table(
        "superadmin_audit",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("ts", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("superadmin_id", sa.Integer(), sa.ForeignKey("superadmins.id", ondelete="SET NULL"), nullable=True),
        sa.Column("accion", sa.String(80), nullable=False),
        sa.Column("tenant_id", sa.Integer(), nullable=True),
        sa.Column("objetivo", sa.String(160), nullable=True),
        sa.Column("resultado", sa.String(20), nullable=False, server_default="ok"),
        sa.Column("ip", sa.String(64), nullable=True),
        sa.Column("user_agent", sa.String(300), nullable=True),
        sa.Column("detalle", sa.JSON(), nullable=True),
    )
    op.create_index("ix_superadmin_audit_id", "superadmin_audit", ["id"])
    op.create_index("ix_superadmin_audit_ts", "superadmin_audit", ["ts"])
    op.create_index("ix_superadmin_audit_superadmin_id", "superadmin_audit", ["superadmin_id"])
    op.create_index("ix_superadmin_audit_accion", "superadmin_audit", ["accion"])
    op.create_index("ix_superadmin_audit_tenant_id", "superadmin_audit", ["tenant_id"])


def downgrade() -> None:
    op.drop_table("superadmin_audit")
    op.drop_table("superadmin_sesiones")
    op.drop_table("superadmin_recovery_codes")
    op.drop_table("superadmins")

    with op.batch_alter_table("pedidos") as b:
        b.drop_index("ix_pedidos_comprobante_sha256")
        for col in (
            "motivo_rechazo_pago",
            "pago_verificado_en",
            "pago_verificado_por_id",
            "comprobante_subido_en",
            "comprobante_metadata",
            "comprobante_sha256",
            "comprobante_nombre",
            "comprobante_path",
            "referencia_pago",
            "alias_usado",
            "monto_a_transferir",
            "estado_pago",
        ):
            b.drop_column(col)

    with op.batch_alter_table("sucursales") as b:
        b.drop_column("whatsapp")
        b.drop_column("horario")

    with op.batch_alter_table("tenants") as b:
        for col in (
            "mensaje_bienvenida",
            "horario_atencion",
            "whatsapp_contacto",
            "cuentas_cobro",
            "porcentaje_sena",
            "politica_pago",
        ):
            b.drop_column(col)

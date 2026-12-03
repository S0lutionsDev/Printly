import { useEffect, useState } from 'react';
import { saFetch } from './api';
import { getTenantUrl, isLocalAccessHost, toLocalActivationUrl } from '../utils';
import CobrosEditor from '../components/shared/CobrosEditor';
import SucursalesEditor from '../components/shared/SucursalesEditor';
import OperadoresEditor from '../components/shared/OperadoresEditor';

const LIMITES_LABELS = [
  { key: 'max_archivos_pedido', label: 'Máx. archivos por pedido' },
  { key: 'max_mb_archivo', label: 'Máx. MB por archivo' },
  { key: 'max_mb_pedido', label: 'Máx. MB total por pedido' },
  { key: 'max_sucursales', label: 'Máx. sucursales activas' },
  { key: 'max_operadores', label: 'Máx. operadores/admins' },
  { key: 'cuota_storage_mb', label: 'Cuota almacenamiento (MB)' },
];

function TenantDetalle({ tenantId, onBack, onRequireStepUp }) {
  const [detalle, setDetalle] = useState(null);
  const [tab, setTab] = useState('resumen'); // resumen | config | cobros | tarifas | equipo | riesgo
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [adminResetLink, setAdminResetLink] = useState(null);

  // Forms de edición
  const [cfg, setCfg] = useState({});
  const [overrides, setOverrides] = useState({});
  const [precios, setPrecios] = useState({});
  const [motivoSusp, setMotivoSusp] = useState('');
  const [nuevoSub, setNuevoSub] = useState('');
  const [delConfirm, setDelConfirm] = useState('');
  const [delMotivo, setDelMotivo] = useState('');

  const cargarDetalle = async () => {
    setLoading(true);
    setErr('');
    try {
      const data = await saFetch(`/tenants/${tenantId}`);
      setDetalle(data);
      const t = data.tenant || {};
      setCfg({
        nombre_negocio: t.nombre_negocio || '',
        plan: t.plan || 'inicial',
        color_marca: t.color_marca || '#3E6D9C',
        logo_url: t.logo_url || '',
        whatsapp_contacto: t.whatsapp_contacto || '',
        horario_atencion: t.horario_atencion || '',
        mensaje_bienvenida: t.mensaje_bienvenida || '',
        notas_internas: t.notas_internas || '',
      });
      const ov = {};
      LIMITES_LABELS.forEach(({ key }) => {
        const val = data.limites_override?.[key];
        ov[key] = val !== null && val !== undefined ? String(val) : '';
      });
      setOverrides(ov);
      setPrecios({
        precio_bn_pagina: String(data.precios?.precio_bn_pagina ?? 25),
        precio_color_pagina: String(data.precios?.precio_color_pagina ?? 60),
        recargo_a3: String(data.precios?.recargo_a3 ?? 1.6),
        recargo_oficio: String(data.precios?.recargo_oficio ?? 1.15),
        descuento_doble_faz: String(data.precios?.descuento_doble_faz ?? 1.0),
        ofrece_a3: data.precios?.ofrece_a3 !== false,
        ofrece_oficio: data.precios?.ofrece_oficio !== false,
      });
    } catch (e) {
      setErr(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    cargarDetalle();
  }, [tenantId]);

  const notify = (texto) => {
    setMsg(texto);
    setTimeout(() => setMsg(''), 3500);
  };

  const ejecutarConStepUp = async (fn) => {
    setErr('');
    try {
      await fn();
    } catch (e) {
      if (e.codigo === 'stepup_requerido' && onRequireStepUp) {
        onRequireStepUp(async () => {
          await fn();
        });
      } else {
        setErr(e.message);
      }
    }
  };

  const handleGuardarConfig = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      const ovPayload = {};
      LIMITES_LABELS.forEach(({ key }) => {
        const raw = (overrides[key] || '').trim();
        ovPayload[key] = raw === '' ? null : Number(raw);
      });
      const updated = await saFetch(`/tenants/${tenantId}`, {
        method: 'PATCH',
        body: JSON.stringify({ ...cfg, limites_override: ovPayload }),
      });
      setDetalle(updated);
      notify('Configuración, plan y límites actualizados.');
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setSaving(false);
    }
  };

  const handleGuardarCobros = async (payload) => {
    setSaving(true);
    setErr('');
    try {
      await saFetch(`/tenants/${tenantId}/cobros`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      await cargarDetalle();
      notify('Cobros y alias guardados para este comercio.');
    } catch (e) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleGuardarPrecios = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      await saFetch(`/tenants/${tenantId}/precios`, {
        method: 'PUT',
        body: JSON.stringify({
          precio_bn_pagina: Number(precios.precio_bn_pagina),
          precio_color_pagina: Number(precios.precio_color_pagina),
          recargo_a3: Number(precios.recargo_a3),
          recargo_oficio: Number(precios.recargo_oficio),
          descuento_doble_faz: Number(precios.descuento_doble_faz),
          ofrece_a3: Boolean(precios.ofrece_a3),
          ofrece_oficio: Boolean(precios.ofrece_oficio),
        }),
      });
      await cargarDetalle();
      notify('Tarifas actualizadas.');
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setSaving(false);
    }
  };

  const handleAdminResetLink = async () => {
    setErr('');
    try {
      const data = await saFetch(`/tenants/${tenantId}/admin-reset-link`, { method: 'POST' });
      setAdminResetLink(data);
      notify('Enlace de acceso único generado.');
    } catch (e) {
      setErr(e.message);
    }
  };

  if (loading && !detalle) {
    return <div className="form-card">Cargando negocio...</div>;
  }
  if (!detalle) {
    return (
      <div className="form-card">
        <button className="btn" onClick={onBack}>← Volver</button>
        <p style={{ color: '#991B1B', marginTop: 12 }}>{err || 'No encontrado'}</p>
      </div>
    );
  }

  const t = detalle.tenant;
  const fmt = (n) => '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={onBack}>← Volver a negocios</button>
          <div>
            <h2 style={{ margin: 0, color: 'var(--paper)' }}>
              {t.nombre_negocio}{' '}
              <span style={{ fontSize: 13, fontWeight: 500, color: '#94A3B8' }}>({t.subdominio})</span>
            </h2>
            <div style={{ fontSize: 12, color: '#94A3B8' }}>
              Plan: <b>{t.plan}</b> · Estado: <b>{t.estado}</b> ·{' '}
              <a
                href={isLocalAccessHost() ? getTenantUrl(t.subdominio) : t.url_publica}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#93C5FD', fontWeight: 600 }}
              >
                🌐 Abrir tienda ({isLocalAccessHost() ? `/?tenant=${t.subdominio}` : t.url_publica}) ↗
              </a>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {t.estado === 'activo' && (
            <button
              type="button"
              className="btn"
              style={{ background: '#FEF3C7', color: '#92400E', borderColor: '#FCD34D' }}
              onClick={async () => {
                try {
                  await saFetch(`/tenants/${tenantId}/suspender`, {
                    method: 'POST',
                    body: JSON.stringify({ motivo: motivoSusp || 'Suspendido por operador' }),
                  });
                  await cargarDetalle();
                  notify('Negocio suspendido.');
                } catch (e) {
                  setErr(e.message);
                }
              }}
            >
              ⏸ Suspender
            </button>
          )}
          {t.estado === 'suspendido' && (
            <button
              type="button"
              className="btn btn-listo"
              onClick={async () => {
                try {
                  await saFetch(`/tenants/${tenantId}/reactivar`, { method: 'POST' });
                  await cargarDetalle();
                  notify('Negocio reactivado.');
                } catch (e) {
                  setErr(e.message);
                }
              }}
            >
              ▶ Reactivar
            </button>
          )}
          <button type="button" className="btn" onClick={handleAdminResetLink}>
            🔑 Reset link Admin
          </button>
        </div>
      </div>

      {msg && (
        <div style={{ padding: 12, marginBottom: 14, background: '#DCFCE7', color: '#166534', borderRadius: 6, fontSize: 13.5 }}>
          ✓ {msg}
        </div>
      )}
      {err && (
        <div style={{ padding: 12, marginBottom: 14, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 13.5 }}>
          ⚠️ {err}
        </div>
      )}

      {adminResetLink && (
        <div className="form-card" style={{ marginBottom: 16, background: '#EFF6FF', borderColor: '#93C5FD' }}>
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Enlace de activación/recupero para {adminResetLink.email}:</div>
          <code style={{ display: 'block', background: '#fff', padding: 8, borderRadius: 4, fontSize: 12.5, overflowWrap: 'anywhere' }}>
            {toLocalActivationUrl(adminResetLink.enlace_activacion, t.subdominio)}
          </code>
          <div style={{ marginTop: 8 }}>
            <a
              href={toLocalActivationUrl(adminResetLink.enlace_activacion, t.subdominio)}
              target="_blank"
              rel="noopener noreferrer"
              className="btn primary"
              style={{ fontSize: 12, padding: '5px 12px', textDecoration: 'none' }}
            >
              🔑 Abrir activación local ↗
            </a>
          </div>
        </div>
      )}

      <div className="tabs" style={{ marginBottom: 16, overflowX: 'auto', display: 'flex', gap: 6 }}>
        <button className={tab === 'resumen' ? 'active' : ''} onClick={() => setTab('resumen')}>Resumen y Pedidos</button>
        <button className={tab === 'config' ? 'active' : ''} onClick={() => setTab('config')}>Plan, Perfil y Límites</button>
        <button className={tab === 'cobros' ? 'active' : ''} onClick={() => setTab('cobros')}>Cobros y Alias ({detalle.cobros?.cuentas_cobro?.length || 0})</button>
        <button className={tab === 'tarifas' ? 'active' : ''} onClick={() => setTab('tarifas')}>Tarifas</button>
        <button className={tab === 'equipo' ? 'active' : ''} onClick={() => setTab('equipo')}>Sucursales y Equipo</button>
        <button className={tab === 'riesgo' ? 'active' : ''} onClick={() => setTab('riesgo')}>Zona de Riesgo</button>
      </div>

      {tab === 'resumen' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            <div className="form-card" style={{ flex: '1 1 160px', padding: 16 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Pedidos Totales</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4 }}>{detalle.stats.total_pedidos}</div>
            </div>
            <div className="form-card" style={{ flex: '1 1 160px', padding: 16 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Facturación Entregada</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4, color: 'var(--stamp)' }}>{fmt(detalle.stats.facturacion_entregada)}</div>
            </div>
            <div className="form-card" style={{ flex: '1 1 160px', padding: 16 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Pagos por Verificar</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4 }}>{detalle.stats.pagos_por_verificar}</div>
            </div>
            <div className="form-card" style={{ flex: '1 1 160px', padding: 16 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Clientes Registrados</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4 }}>{detalle.stats.total_clientes}</div>
            </div>
          </div>

          <div className="form-card">
            <h3 style={{ margin: '0 0 12px' }}>Últimos 15 pedidos del comercio</h3>
            {detalle.pedidos_recientes.length === 0 ? (
              <div className="empty">Este negocio aún no recibió pedidos.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--line)' }}>
                      <th style={{ padding: '8px 6px' }}>Código</th>
                      <th style={{ padding: '8px 6px' }}>Estado</th>
                      <th style={{ padding: '8px 6px' }}>Pago</th>
                      <th style={{ padding: '8px 6px' }}>Total</th>
                      <th style={{ padding: '8px 6px' }}>A transferir</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detalle.pedidos_recientes.map((p) => (
                      <tr key={p.id} style={{ borderBottom: '1px solid var(--paper-dim)' }}>
                        <td style={{ padding: '8px 6px', fontFamily: 'monospace', fontWeight: 700 }}>{p.codigo}</td>
                        <td style={{ padding: '8px 6px' }}>{p.estado}</td>
                        <td style={{ padding: '8px 6px' }}>{p.estado_pago}</td>
                        <td style={{ padding: '8px 6px' }}>{fmt(p.precio_estimado)}</td>
                        <td style={{ padding: '8px 6px' }}>{fmt(p.monto_a_transferir)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'config' && (
        <div className="form-card">
          <h3 style={{ margin: '0 0 14px' }}>Perfil del Negocio, Plan y Cuotas Personalizadas</h3>
          <form onSubmit={handleGuardarConfig}>
            <div className="grid2">
              <div className="field">
                <label>Nombre comercial</label>
                <input required value={cfg.nombre_negocio || ''} onChange={(e) => setCfg({ ...cfg, nombre_negocio: e.target.value })} />
              </div>
              <div className="field">
                <label>Plan contratado</label>
                <select value={cfg.plan || 'inicial'} onChange={(e) => setCfg({ ...cfg, plan: e.target.value })}>
                  <option value="inicial">Inicial</option>
                  <option value="pro">Pro</option>
                </select>
              </div>
            </div>

            <div className="grid2">
              <div className="field">
                <label>Color de marca (Hex)</label>
                <input value={cfg.color_marca || ''} onChange={(e) => setCfg({ ...cfg, color_marca: e.target.value })} />
              </div>
              <div className="field">
                <label>URL de logo</label>
                <input value={cfg.logo_url || ''} onChange={(e) => setCfg({ ...cfg, logo_url: e.target.value })} />
              </div>
            </div>

            <div className="grid2">
              <div className="field">
                <label>WhatsApp de contacto</label>
                <input value={cfg.whatsapp_contacto || ''} onChange={(e) => setCfg({ ...cfg, whatsapp_contacto: e.target.value })} />
              </div>
              <div className="field">
                <label>Horario de atención</label>
                <input value={cfg.horario_atencion || ''} onChange={(e) => setCfg({ ...cfg, horario_atencion: e.target.value })} />
              </div>
            </div>

            <div className="field">
              <label>Mensaje de bienvenida</label>
              <textarea rows={2} value={cfg.mensaje_bienvenida || ''} onChange={(e) => setCfg({ ...cfg, mensaje_bienvenida: e.target.value })} />
            </div>

            <div className="field">
              <label>Notas internas de plataforma (solo visibles en Superadmin)</label>
              <textarea rows={2} value={cfg.notas_internas || ''} onChange={(e) => setCfg({ ...cfg, notas_internas: e.target.value })} />
            </div>

            <h4 style={{ margin: '18px 0 8px' }}>Sobrescritura de límites (vacío = valor del plan {cfg.plan})</h4>
            <div className="grid2">
              {LIMITES_LABELS.map(({ key, label }) => (
                <div className="field" key={key}>
                  <label>{label}</label>
                  <input
                    type="number"
                    min="1"
                    placeholder={`Default plan: ${detalle.limites_plan?.[key] ?? ''}`}
                    value={overrides[key] ?? ''}
                    onChange={(e) => setOverrides({ ...overrides, [key]: e.target.value })}
                  />
                </div>
              ))}
            </div>

            <button type="submit" className="btn primary" disabled={saving} style={{ width: '100%' }}>
              {saving ? 'Guardando...' : 'Guardar Cambios del Negocio'}
            </button>
          </form>
        </div>
      )}

      {tab === 'cobros' && (
        <div className="form-card">
          <h3 style={{ margin: '0 0 12px' }}>Cobros y Alias del Comercio</h3>
          <CobrosEditor
            cobros={detalle.cobros}
            sucursales={detalle.sucursales}
            saving={saving}
            onSave={handleGuardarCobros}
          />
        </div>
      )}

      {tab === 'tarifas' && (
        <div className="form-card">
          <h3 style={{ margin: '0 0 14px' }}>Tarifas Base de Impresión</h3>
          <form onSubmit={handleGuardarPrecios}>
            <div className="grid2">
              <div className="field">
                <label>Pág. B/N ($)</label>
                <input type="number" step="0.5" min="0.1" value={precios.precio_bn_pagina ?? ''} onChange={(e) => setPrecios({ ...precios, precio_bn_pagina: e.target.value })} />
              </div>
              <div className="field">
                <label>Pág. Color ($)</label>
                <input type="number" step="0.5" min="0.1" value={precios.precio_color_pagina ?? ''} onChange={(e) => setPrecios({ ...precios, precio_color_pagina: e.target.value })} />
              </div>
            </div>
            <div className="grid2">
              <div className="field">
                <label>Recargo A3</label>
                <input type="number" step="0.05" min="0.5" value={precios.recargo_a3 ?? ''} onChange={(e) => setPrecios({ ...precios, recargo_a3: e.target.value })} />
              </div>
              <div className="field">
                <label>Recargo Oficio</label>
                <input type="number" step="0.05" min="0.5" value={precios.recargo_oficio ?? ''} onChange={(e) => setPrecios({ ...precios, recargo_oficio: e.target.value })} />
              </div>
            </div>
            <div className="field">
              <label>Multiplicador doble faz</label>
              <input type="number" step="0.05" min="0.1" max="2" value={precios.descuento_doble_faz ?? ''} onChange={(e) => setPrecios({ ...precios, descuento_doble_faz: e.target.value })} />
            </div>
            <button type="submit" className="btn primary" disabled={saving} style={{ width: '100%' }}>
              {saving ? 'Guardando tarifas...' : 'Guardar Tarifas'}
            </button>
          </form>
        </div>
      )}

      {tab === 'equipo' && (
        <div style={{ display: 'grid', gap: 18 }}>
          <div className="form-card">
            <SucursalesEditor
              sucursales={detalle.sucursales}
              maxSucursales={null}
              onCreate={async (payload) => {
                await saFetch(`/tenants/${tenantId}/sucursales`, { method: 'POST', body: JSON.stringify(payload) });
                await cargarDetalle();
                notify('Sucursal agregada.');
              }}
              onUpdate={async (sid, payload) => {
                await saFetch(`/tenants/${tenantId}/sucursales/${sid}`, { method: 'PATCH', body: JSON.stringify(payload) });
                await cargarDetalle();
                notify('Sucursal actualizada.');
              }}
            />
          </div>

          <div className="form-card">
            <OperadoresEditor
              operadores={detalle.staff}
              maxOperadores={null}
              canEdit={true}
              subdominio={t.subdominio}
              onCreate={async (payload) => {
                const res = await saFetch(`/tenants/${tenantId}/operadores`, { method: 'POST', body: JSON.stringify(payload) });
                await cargarDetalle();
                notify('Integrante creado.');
                return res;
              }}
              onUpdate={async (uid, payload) => {
                await saFetch(`/tenants/${tenantId}/operadores/${uid}`, { method: 'PATCH', body: JSON.stringify(payload) });
                await cargarDetalle();
                notify('Integrante actualizado.');
              }}
              onResetLink={async (uid) => {
                const res = await saFetch(`/tenants/${tenantId}/operadores/${uid}/enlace-reset`, { method: 'POST' });
                notify('Enlace de activación generado.');
                return res;
              }}
            />
          </div>
        </div>
      )}

      {tab === 'riesgo' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="form-card">
            <h3 style={{ margin: '0 0 8px' }}>Renombrar Subdominio (requiere TOTP reciente)</h3>
            <p className="hint" style={{ marginTop: 0 }}>
              El subdominio actual <b>{t.subdominio}</b> redirigirá 301 durante 30 días al nuevo subdominio.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                placeholder="nuevo-subdominio"
                value={nuevoSub}
                onChange={(e) => setNuevoSub(e.target.value)}
                style={{ flex: 1, minWidth: 200 }}
              />
              <button
                type="button"
                className="btn primary"
                disabled={!nuevoSub.trim()}
                onClick={() =>
                  ejecutarConStepUp(async () => {
                    await saFetch(`/tenants/${tenantId}/subdominio`, {
                      method: 'POST',
                      body: JSON.stringify({ nuevo_subdominio: nuevoSub }),
                    });
                    setNuevoSub('');
                    await cargarDetalle();
                    notify('Subdominio renombrado con redirección 301.');
                  })
                }
              >
                Renombrar subdominio
              </button>
            </div>
          </div>

          <div className="form-card">
            <h3 style={{ margin: '0 0 8px' }}>Suspensión con Motivo</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                placeholder="Motivo de suspensión"
                value={motivoSusp}
                onChange={(e) => setMotivoSusp(e.target.value)}
                style={{ flex: 1, minWidth: 220 }}
              />
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  try {
                    await saFetch(`/tenants/${tenantId}/suspender`, {
                      method: 'POST',
                      body: JSON.stringify({ motivo: motivoSusp }),
                    });
                    await cargarDetalle();
                    notify('Negocio suspendido.');
                  } catch (e) {
                    setErr(e.message);
                  }
                }}
              >
                Suspender negocio
              </button>
            </div>
          </div>

          <div className="form-card" style={{ borderColor: '#FCA5A5', background: '#FEF2F2' }}>
            <h3 style={{ margin: '0 0 8px', color: '#991B1B' }}>Eliminación en Dos Pasos (Step-Up TOTP)</h3>
            {t.estado !== 'pendiente_borrado' ? (
              <>
                <p style={{ fontSize: 13, color: '#7F1D1D', marginTop: 0 }}>
                  Escribí exactamente <b>{t.subdominio}</b> y el motivo para programar el borrado (retención de gracia antes de purgar).
                </p>
                <div className="grid2">
                  <input
                    placeholder={`Confirmar: ${t.subdominio}`}
                    value={delConfirm}
                    onChange={(e) => setDelConfirm(e.target.value)}
                  />
                  <input
                    placeholder="Motivo del borrado (mín. 3 chars)"
                    value={delMotivo}
                    onChange={(e) => setDelMotivo(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ marginTop: 10, background: '#991B1B', color: '#fff' }}
                  disabled={!delConfirm.trim() || delMotivo.trim().length < 3}
                  onClick={() =>
                    ejecutarConStepUp(async () => {
                      await saFetch(`/tenants/${tenantId}`, {
                        method: 'DELETE',
                        body: JSON.stringify({ confirmacion_subdominio: delConfirm, motivo: delMotivo }),
                      });
                      await cargarDetalle();
                      notify('Borrado programado.');
                    })
                  }
                >
                  Programar borrado del negocio
                </button>
              </>
            ) : (
              <div>
                <p style={{ fontSize: 13, color: '#991B1B', marginTop: 0 }}>
                  Este negocio está en <b>pendiente_borrado</b> (programado para {t.borrado_programado_en}).
                </p>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() =>
                      ejecutarConStepUp(async () => {
                        await saFetch(`/tenants/${tenantId}/cancelar-borrado`, { method: 'POST' });
                        await cargarDetalle();
                        notify('Borrado cancelado; negocio reactivado.');
                      })
                    }
                  >
                    Cancelar borrado y restaurar
                  </button>
                  <input
                    placeholder={`Confirmar purga: ${t.subdominio}`}
                    value={delConfirm}
                    onChange={(e) => setDelConfirm(e.target.value)}
                    style={{ maxWidth: 220 }}
                  />
                  <button
                    type="button"
                    className="btn"
                    style={{ background: '#7F1D1D', color: '#fff' }}
                    disabled={delConfirm.trim().toLowerCase() !== t.subdominio.toLowerCase()}
                    onClick={() =>
                      ejecutarConStepUp(async () => {
                        await saFetch(`/tenants/${tenantId}/purgar`, {
                          method: 'POST',
                          body: JSON.stringify({ confirmacion_subdominio: delConfirm }),
                        });
                        onBack();
                      })
                    }
                  >
                    Purgar definitivamente
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default TenantDetalle;

import { useEffect, useState } from 'react';
import { saFetch } from './api';
import { getTenantUrl, toLocalActivationUrl } from '../utils';
import LoginSuperadmin from './LoginSuperadmin';
import TenantDetalle from './TenantDetalle';

function AdminApp() {
  const [checking, setChecking] = useState(true);
  const [admin, setAdmin] = useState(null);
  const [tab, setTab] = useState('dashboard'); // dashboard | tenants | auditoria
  const [selectedTenantId, setSelectedTenantId] = useState(null);

  const [dashboard, setDashboard] = useState(null);
  const [tenants, setTenants] = useState([]);
  const [filtroQ, setFiltroQ] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');
  const [auditoria, setAuditoria] = useState([]);

  // Modal nuevo negocio
  const [modalCrear, setModalCrear] = useState(false);
  const [nuevoNegocio, setNuevoNegocio] = useState({
    subdominio: '',
    nombre_negocio: '',
    plan: 'inicial',
    admin_nombre: '',
    admin_email: '',
  });
  const [enlaceCreado, setEnlaceCreado] = useState(null);
  const [formErr, setFormErr] = useState('');
  const [creando, setCreando] = useState(false);

  // Modal Step-Up TOTP
  const [stepupModal, setStepupModal] = useState(false);
  const [stepupCode, setStepupCode] = useState('');
  const [stepupErr, setStepupErr] = useState('');
  const [pendingAction, setPendingAction] = useState(null);

  const cargarMe = async () => {
    try {
      const data = await saFetch('/auth/me');
      setAdmin(data.admin);
    } catch {
      setAdmin(null);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    cargarMe();
  }, []);

  const cargarDashboard = async () => {
    try {
      setDashboard(await saFetch('/dashboard'));
    } catch {
      // handled
    }
  };

  const cargarTenants = async () => {
    try {
      const params = new URLSearchParams();
      if (filtroQ.trim()) params.set('q', filtroQ.trim());
      if (filtroEstado) params.set('estado', filtroEstado);
      const data = await saFetch(`/tenants?${params.toString()}`);
      setTenants(data.items || []);
    } catch {
      // handled
    }
  };

  const cargarAuditoria = async () => {
    try {
      const data = await saFetch('/auditoria?limit=80');
      setAuditoria(data.items || []);
    } catch {
      // handled
    }
  };

  useEffect(() => {
    if (!admin) return;
    if (tab === 'dashboard') cargarDashboard();
    if (tab === 'tenants' && !selectedTenantId) cargarTenants();
    if (tab === 'auditoria') cargarAuditoria();
  }, [admin, tab, selectedTenantId, filtroEstado]);

  const handleLogout = async () => {
    try {
      await saFetch('/auth/logout', { method: 'POST' });
    } finally {
      setAdmin(null);
      setSelectedTenantId(null);
    }
  };

  const handleCrearTenant = async (e) => {
    e.preventDefault();
    setFormErr('');
    setCreando(true);
    try {
      const data = await saFetch('/tenants', {
        method: 'POST',
        body: JSON.stringify(nuevoNegocio),
      });
      setEnlaceCreado({
        url: data.enlace_activacion,
        subdominio: data.tenant?.subdominio || nuevoNegocio.subdominio,
      });
      setNuevoNegocio({ subdominio: '', nombre_negocio: '', plan: 'inicial', admin_nombre: '', admin_email: '' });
      cargarTenants();
    } catch (err) {
      setFormErr(err.message);
    } finally {
      setCreando(false);
    }
  };

  const requestStepUp = (retryFn) => {
    setPendingAction(() => retryFn);
    setStepupCode('');
    setStepupErr('');
    setStepupModal(true);
  };

  const handleConfirmStepUp = async (e) => {
    e.preventDefault();
    setStepupErr('');
    try {
      const res = await saFetch('/auth/stepup', {
        method: 'POST',
        body: JSON.stringify({ codigo: stepupCode }),
      });
      setAdmin((prev) => (prev ? { ...prev, stepup_activo: true, stepup_hasta: res.stepup_hasta } : prev));
      setStepupModal(false);
      if (pendingAction) {
        const fn = pendingAction;
        setPendingAction(null);
        await fn();
      }
    } catch (err) {
      setStepupErr(err.message);
    }
  };

  if (checking) {
    return <div style={{ padding: 40, textAlign: 'center', color: 'var(--paper)' }}>Verificando sesión de plataforma...</div>;
  }

  if (!admin) {
    return <LoginSuperadmin onSuccess={(adm) => setAdmin(adm)} />;
  }

  const fmt = (n) => '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  return (
    <>
      <header>
        <div className="brand" style={{ cursor: 'pointer' }} onClick={() => { setSelectedTenantId(null); setTab('dashboard'); }}>
          <div className="mark">SA</div>
          <div>
            <h1>Printly Superadmin</h1>
            <span>{admin.email}</span>
          </div>
        </div>
        <nav style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            className={tab === 'dashboard' && !selectedTenantId ? 'active' : ''}
            onClick={() => { setSelectedTenantId(null); setTab('dashboard'); }}
          >
            Dashboard
          </button>
          <button
            className={tab === 'tenants' || selectedTenantId ? 'active' : ''}
            onClick={() => { setSelectedTenantId(null); setTab('tenants'); }}
          >
            Negocios
          </button>
          <button
            className={tab === 'auditoria' && !selectedTenantId ? 'active' : ''}
            onClick={() => { setSelectedTenantId(null); setTab('auditoria'); }}
          >
            Auditoría
          </button>
          <button
            onClick={() => requestStepUp(null)}
            title="Renovar confirmación TOTP para acciones críticas"
            style={{
              fontSize: 12,
              background: admin.stepup_activo ? '#14532D' : '#7C2D12',
              color: '#fff',
              borderRadius: 999,
              padding: '5px 10px',
            }}
          >
            {admin.stepup_activo ? '🔐 Step-up activo' : '🔓 Confirmar TOTP'}
          </button>
          <button onClick={handleLogout}>Salir</button>
        </nav>
      </header>

      <main style={{ maxWidth: 1120, margin: '0 auto', padding: '24px 16px 60px' }}>
        {selectedTenantId ? (
          <TenantDetalle
            tenantId={selectedTenantId}
            onBack={() => { setSelectedTenantId(null); setTab('tenants'); }}
            onRequireStepUp={requestStepUp}
          />
        ) : tab === 'dashboard' ? (
          <div>
            <h2 className="section">Estado Global de la Plataforma</h2>
            {!dashboard ? (
              <div className="form-card">Cargando métricas globales...</div>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 20 }}>
                  <div className="form-card" style={{ flex: '1 1 170px', padding: 16 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Negocios Activos</div>
                    <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{dashboard.kpis.tenants_activos} / {dashboard.kpis.total_tenants}</div>
                  </div>
                  <div className="form-card" style={{ flex: '1 1 170px', padding: 16 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Pedidos Plataforma</div>
                    <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{dashboard.kpis.total_pedidos}</div>
                  </div>
                  <div className="form-card" style={{ flex: '1 1 170px', padding: 16 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Pagos por Verificar</div>
                    <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4, color: '#92400E' }}>{dashboard.kpis.pagos_por_verificar}</div>
                  </div>
                  <div className="form-card" style={{ flex: '1 1 170px', padding: 16 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Volumen Entregado</div>
                    <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4, color: 'var(--stamp)' }}>{fmt(dashboard.kpis.volumen_entregado)}</div>
                  </div>
                  <div className="form-card" style={{ flex: '1 1 170px', padding: 16 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--text-dim)', textTransform: 'uppercase' }}>Sucursales / Staff</div>
                    <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>{dashboard.kpis.sucursales_activas} / {dashboard.kpis.staff_activo}</div>
                  </div>
                </div>

                <div className="form-card">
                  <h3 style={{ margin: '0 0 12px' }}>Últimos eventos de auditoría</h3>
                  {dashboard.ultimos_eventos.map((ev) => (
                    <div key={ev.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--paper-dim)', fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                      <span>
                        <b>{ev.accion}</b> {ev.objetivo ? `· ${ev.objetivo}` : ''}
                      </span>
                      <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>
                        {ev.actor_email || 'CLI'} · {new Date(ev.ts).toLocaleString('es-AR')}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : tab === 'tenants' ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
              <h2 className="section" style={{ margin: 0 }}>Negocios y Locales</h2>
              <button
                className="btn stamp"
                onClick={() => { setEnlaceCreado(null); setFormErr(''); setModalCrear((v) => !v); }}
              >
                {modalCrear ? 'Cerrar formulario' : '+ Provisionar Nuevo Negocio'}
              </button>
            </div>

            {modalCrear && (
              <div className="form-card" style={{ marginBottom: 18 }}>
                <h3 style={{ margin: '0 0 12px' }}>Alta atómica de nuevo negocio</h3>
                {formErr && <div style={{ padding: 10, marginBottom: 12, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 13 }}>⚠️ {formErr}</div>}
                {enlaceCreado && (
                  <div style={{ padding: 12, marginBottom: 14, background: '#DCFCE7', border: '1px solid #86EFAC', borderRadius: 6, fontSize: 13 }}>
                    <b>✓ Negocio creado!</b> Enlace único de activación para el dueño (7 días):
                    <code style={{ display: 'block', marginTop: 6, padding: 8, background: '#fff', borderRadius: 4, overflowWrap: 'anywhere' }}>
                      {toLocalActivationUrl(enlaceCreado.url, enlaceCreado.subdominio)}
                    </code>
                    <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                      <a
                        href={toLocalActivationUrl(enlaceCreado.url, enlaceCreado.subdominio)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn primary"
                        style={{ fontSize: 12, padding: '5px 12px', textDecoration: 'none' }}
                      >
                        🔑 Activar contraseña del dueño ahora ↗
                      </a>
                      <a
                        href={getTenantUrl(enlaceCreado.subdominio)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn"
                        style={{ fontSize: 12, padding: '5px 12px', textDecoration: 'none' }}
                      >
                        🌐 Abrir tienda ↗
                      </a>
                    </div>
                  </div>
                )}
                <form onSubmit={handleCrearTenant}>
                  <div className="grid2">
                    <div className="field">
                      <label>Subdominio (3-32 chars, minúsculas/guiones)</label>
                      <input required placeholder="ej: copisteria-belgrano" value={nuevoNegocio.subdominio} onChange={(e) => setNuevoNegocio({ ...nuevoNegocio, subdominio: e.target.value })} />
                    </div>
                    <div className="field">
                      <label>Nombre comercial</label>
                      <input required placeholder="Ej: Copistería Belgrano" value={nuevoNegocio.nombre_negocio} onChange={(e) => setNuevoNegocio({ ...nuevoNegocio, nombre_negocio: e.target.value })} />
                    </div>
                  </div>
                  <div className="grid2">
                    <div className="field">
                      <label>Nombre del administrador inicial</label>
                      <input required value={nuevoNegocio.admin_nombre} onChange={(e) => setNuevoNegocio({ ...nuevoNegocio, admin_nombre: e.target.value })} />
                    </div>
                    <div className="field">
                      <label>Email del administrador</label>
                      <input required type="email" value={nuevoNegocio.admin_email} onChange={(e) => setNuevoNegocio({ ...nuevoNegocio, admin_email: e.target.value })} />
                    </div>
                  </div>
                  <div className="field">
                    <label>Plan inicial</label>
                    <select value={nuevoNegocio.plan} onChange={(e) => setNuevoNegocio({ ...nuevoNegocio, plan: e.target.value })}>
                      <option value="inicial">Inicial</option>
                      <option value="pro">Pro</option>
                    </select>
                  </div>
                  <button type="submit" className="btn primary" disabled={creando}>
                    {creando ? 'Provisionando...' : 'Crear Negocio y Generar Link'}
                  </button>
                </form>
              </div>
            )}

            <div className="form-card" style={{ marginBottom: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                placeholder="Buscar subdominio o nombre..."
                value={filtroQ}
                onChange={(e) => setFiltroQ(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && cargarTenants()}
                style={{ flex: 1, minWidth: 200 }}
              />
              <select value={filtroEstado} onChange={(e) => setFiltroEstado(e.target.value)} style={{ width: 'auto' }}>
                <option value="">Todos los estados</option>
                <option value="activo">Activos</option>
                <option value="suspendido">Suspendidos</option>
                <option value="pendiente_borrado">Pendiente de borrado</option>
              </select>
              <button type="button" className="btn" onClick={cargarTenants}>Buscar</button>
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              {tenants.map((t) => (
                <div key={t.id} className="form-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 16 }}>{t.nombre_negocio}</strong>
                      <code style={{ fontSize: 12.5, background: 'var(--paper-dim)', padding: '2px 7px', borderRadius: 4 }}>{t.subdominio}</code>
                      <span style={{ fontSize: 11.5, padding: '2px 8px', borderRadius: 999, background: t.estado === 'activo' ? '#DCFCE7' : t.estado === 'suspendido' ? '#FEF3C7' : '#FEE2E2', color: '#1E293B', fontWeight: 600 }}>
                        {t.estado} · {t.plan}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-dim)', marginTop: 4 }}>
                      {t.sucursales_count} suc. · {t.operadores_count} staff · {t.pedidos_count} pedidos · Alias cobro: {t.cantidad_alias}
                      {t.pagos_pendientes > 0 && ` · ${t.pagos_pendientes} pagos por verificar`}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <a
                      href={getTenantUrl(t.subdominio)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn"
                      style={{ textDecoration: 'none' }}
                    >
                      🌐 Abrir tienda ↗
                    </a>
                    <button type="button" className="btn primary" onClick={() => setSelectedTenantId(t.id)}>
                      Administrar →
                    </button>
                  </div>
                </div>
              ))}
              {tenants.length === 0 && <div className="form-card empty">No hay negocios que coincidan con el filtro.</div>}
            </div>
          </div>
        ) : (
          <div className="form-card">
            <h2 style={{ marginTop: 0 }}>Bitácora de Auditoría</h2>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--line)' }}>
                    <th style={{ padding: '8px 6px' }}>Fecha</th>
                    <th style={{ padding: '8px 6px' }}>Actor</th>
                    <th style={{ padding: '8px 6px' }}>Acción</th>
                    <th style={{ padding: '8px 6px' }}>Objetivo</th>
                    <th style={{ padding: '8px 6px' }}>IP</th>
                  </tr>
                </thead>
                <tbody>
                  {auditoria.map((a) => (
                    <tr key={a.id} style={{ borderBottom: '1px solid var(--paper-dim)' }}>
                      <td style={{ padding: '8px 6px', whiteSpace: 'nowrap' }}>{new Date(a.ts).toLocaleString('es-AR')}</td>
                      <td style={{ padding: '8px 6px' }}>{a.actor_email || 'CLI'}</td>
                      <td style={{ padding: '8px 6px', fontFamily: 'monospace', fontWeight: 600 }}>{a.accion}</td>
                      <td style={{ padding: '8px 6px' }}>{a.objetivo || '-'}</td>
                      <td style={{ padding: '8px 6px' }}>{a.ip || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {stepupModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: 16 }}>
          <div className="form-card" style={{ width: '100%', maxWidth: 380 }}>
            <h3 style={{ margin: '0 0 8px' }}>Confirmación de seguridad (TOTP)</h3>
            <p style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 0 }}>
              Ingresá tu código actual de 6 dígitos para habilitar operaciones críticas por 10 minutos.
            </p>
            {stepupErr && <div style={{ padding: 8, marginBottom: 10, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 12.5 }}>⚠️ {stepupErr}</div>}
            <form onSubmit={handleConfirmStepUp}>
              <div className="field">
                <label>Código TOTP</label>
                <input
                  required
                  autoFocus
                  value={stepupCode}
                  onChange={(e) => setStepupCode(e.target.value)}
                  placeholder="000000"
                  style={{ fontFamily: 'monospace', fontSize: 16, letterSpacing: '0.1em' }}
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="btn primary" style={{ flex: 1 }}>Confirmar</button>
                <button type="button" className="btn" onClick={() => { setStepupModal(false); setPendingAction(null); }}>Cancelar</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

export default AdminApp;

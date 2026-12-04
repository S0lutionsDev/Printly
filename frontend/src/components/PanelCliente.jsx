import { Fragment, useEffect, useState } from 'react';
import { apiFetch, formatOpcionElegida } from '../utils';
import { useAuth } from '../context/AuthContext';
import ClienteForm from './ClienteForm';
import ClienteConfirm from './ClienteConfirm';

const ESTADO_UI = {
  recibido: { label: '🕒 Recibido', bg: '#FEF3C7', color: '#9A5B13', border: '#FCD34D' },
  en_cola: { label: '🕒 En cola', bg: '#FEF3C7', color: '#9A5B13', border: '#FCD34D' },
  imprimiendo: { label: '↻ Imprimiendo', bg: '#E3F6F5', color: '#3E6D9C', border: '#A7E0DB' },
  listo: { label: '✓ Listo', bg: '#E8F5E9', color: '#2E7D32', border: '#A5D6A7' },
  entregado: { label: '📦 Entregado', bg: '#E3F6F5', color: '#2A2F63', border: '#5FB0C9' },
  cancelado: { label: '✕ Cancelado', bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5' },
  expirado: { label: '✕ Expirado', bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5' },
};

function esPedidoPagado(p) {
  return p.estado_pago === 'aprobado' || (p.estado_pago === 'pago_en_local' && p.estado === 'entregado');
}

function PanelCliente() {
  const { user, token, logout, updateUser } = useAuth();
  const [pedidos, setPedidos] = useState([]);
  const [view, setView] = useState('list'); // list | new | confirm | perfil
  const [pedidoConfirmado, setPedidoConfirmado] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [loadingRepetir, setLoadingRepetir] = useState(null);
  const [filtroCliente, setFiltroCliente] = useState('activos'); // activos | listos | todos
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [sortField, setSortField] = useState('fecha'); // pedido | archivos | total | estado | pago | fecha
  const [sortDir, setSortDir] = useState('desc');

  // Estado de perfil del usuario recurrente
  const [perfilForm, setPerfilForm] = useState({
    nombre: user?.nombre || '',
    apellido: user?.apellido || '',
    telefono: user?.telefono || ''
  });
  const [perfilMsg, setPerfilMsg] = useState(null);
  const [savingPerfil, setSavingPerfil] = useState(false);

  const [passForm, setPassForm] = useState({ actual: '', nueva: '', confirmar: '' });
  const [passMsg, setPassMsg] = useState(null);
  const [savingPass, setSavingPass] = useState(false);

  useEffect(() => {
    if (user) {
      setPerfilForm({
        nombre: user.nombre || '',
        apellido: user.apellido || '',
        telefono: user.telefono || ''
      });
    }
  }, [user]);

  const fetchPedidos = async () => {
    try {
      const res = await apiFetch('/api/pedidos/mis-pedidos', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setPedidos(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    if (view === 'list') fetchPedidos();
  }, [view]);

  const handleRepetir = async (id) => {
    setErrorMsg(null);
    setLoadingRepetir(id);
    try {
      const res = await apiFetch(`/api/pedidos/${id}/repetir`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || 'Error al repetir el pedido');
      }
      setPedidoConfirmado(data);
      setView('confirm');
    } catch (e) {
      setErrorMsg(e.message);
      setTimeout(() => setErrorMsg(null), 5000);
    } finally {
      setLoadingRepetir(null);
    }
  };

  const fmt = (n) => '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  const handleSavePerfil = async (e) => {
    e.preventDefault();
    setPerfilMsg(null);
    setSavingPerfil(true);
    try {
      const res = await apiFetch('/api/auth/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(perfilForm)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'No se pudo actualizar tu perfil');
      if (updateUser) updateUser(data);
      setPerfilMsg({ type: 'ok', text: 'Datos actualizados correctamente.' });
    } catch (err) {
      setPerfilMsg({ type: 'error', text: err.message });
    } finally {
      setSavingPerfil(false);
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPassMsg(null);
    if (passForm.nueva !== passForm.confirmar) {
      setPassMsg({ type: 'error', text: 'Las contraseñas nuevas no coinciden.' });
      return;
    }
    setSavingPass(true);
    try {
      const res = await apiFetch('/api/auth/cambiar-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          password_actual: passForm.actual,
          password_nueva: passForm.nueva
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || 'No se pudo cambiar la contraseña');
      setPassMsg({ type: 'ok', text: data.message || 'Contraseña actualizada.' });
      setPassForm({ actual: '', nueva: '', confirmar: '' });
    } catch (err) {
      setPassMsg({ type: 'error', text: err.message });
    } finally {
      setSavingPass(false);
    }
  };

  if (view === 'perfil') {
    return (
      <div id="panelCliente" style={{ maxWidth: 680, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 18 }}>
          <div>
            <h2 className="section" style={{ margin: 0 }}>Mi Perfil</h2>
            <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 2 }}>
              Información completa de tu cuenta y datos de contacto para tus pedidos.
            </div>
          </div>
          <button className="btn" onClick={() => setView('list')}>
            ← Volver a mis pedidos
          </button>
        </div>

        <div style={{ background: '#fff', border: '1px solid var(--line, #A7E0DB)', borderRadius: 14, padding: '20px 22px', marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16, paddingBottom: 14, borderBottom: '1px solid var(--paper-dim, #E3F6F5)' }}>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--ink, #2A2F63)' }}>
                {user.nombre} {user.apellido}
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-dim, #3E6D9C)' }}>{user.email}</div>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, padding: '4px 10px', borderRadius: 999, background: user.email_verificado ? '#E8F5E9' : '#FEF3C7', color: user.email_verificado ? '#2E7D32' : '#9A5B13', border: `1px solid ${user.email_verificado ? '#A5D6A7' : '#FCD34D'}` }}>
                {user.email_verificado ? '✓ Email verificado' : 'Pendiente de verificación'}
              </span>
              <span style={{ fontSize: 11.5, fontWeight: 700, padding: '4px 10px', borderRadius: 999, background: 'var(--paper-dim, #E3F6F5)', color: 'var(--ink, #2A2F63)', border: '1px solid var(--line, #A7E0DB)' }}>
                Usuario recurrente
              </span>
            </div>
          </div>

          {perfilMsg && (
            <div style={{ padding: '10px 12px', marginBottom: 14, background: perfilMsg.type === 'ok' ? '#E8F5E9' : '#FEE2E2', color: perfilMsg.type === 'ok' ? '#2E7D32' : '#991B1B', border: `1px solid ${perfilMsg.type === 'ok' ? '#A5D6A7' : '#FCA5A5'}`, borderRadius: 8, fontSize: 13 }}>
              {perfilMsg.text}
            </div>
          )}

          <form onSubmit={handleSavePerfil}>
            <div className="grid2">
              <div className="field">
                <label htmlFor="perfil-nombre">Nombre</label>
                <input
                  id="perfil-nombre"
                  required
                  type="text"
                  value={perfilForm.nombre}
                  onChange={e => setPerfilForm({ ...perfilForm, nombre: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="perfil-apellido">Apellido</label>
                <input
                  id="perfil-apellido"
                  type="text"
                  value={perfilForm.apellido}
                  onChange={e => setPerfilForm({ ...perfilForm, apellido: e.target.value })}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="perfil-telefono">Teléfono</label>
              <input
                id="perfil-telefono"
                type="text"
                value={perfilForm.telefono}
                onChange={e => setPerfilForm({ ...perfilForm, telefono: e.target.value })}
                placeholder="Ej: 11 5555-0101"
              />
            </div>
            <button type="submit" className="btn primary" disabled={savingPerfil}>
              {savingPerfil ? 'Guardando...' : 'Guardar cambios'}
            </button>
          </form>
        </div>

        <div style={{ background: '#fff', border: '1px solid var(--line, #A7E0DB)', borderRadius: 14, padding: '20px 22px' }}>
          <h3 style={{ margin: '0 0 12px', fontSize: 15.5, color: 'var(--ink, #2A2F63)' }}>Cambiar contraseña</h3>
          {passMsg && (
            <div style={{ padding: '10px 12px', marginBottom: 14, background: passMsg.type === 'ok' ? '#E8F5E9' : '#FEE2E2', color: passMsg.type === 'ok' ? '#2E7D32' : '#991B1B', border: `1px solid ${passMsg.type === 'ok' ? '#A5D6A7' : '#FCA5A5'}`, borderRadius: 8, fontSize: 13 }}>
              {passMsg.text}
            </div>
          )}
          <form onSubmit={handleChangePassword}>
            <div className="field">
              <label htmlFor="pass-actual">Contraseña actual</label>
              <input
                id="pass-actual"
                required
                type="password"
                value={passForm.actual}
                onChange={e => setPassForm({ ...passForm, actual: e.target.value })}
              />
            </div>
            <div className="grid2">
              <div className="field">
                <label htmlFor="pass-nueva">Nueva contraseña (mín. 8)</label>
                <input
                  id="pass-nueva"
                  required
                  minLength={8}
                  type="password"
                  value={passForm.nueva}
                  onChange={e => setPassForm({ ...passForm, nueva: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="pass-conf">Confirmar nueva contraseña</label>
                <input
                  id="pass-conf"
                  required
                  minLength={8}
                  type="password"
                  value={passForm.confirmar}
                  onChange={e => setPassForm({ ...passForm, confirmar: e.target.value })}
                />
              </div>
            </div>
            <button type="submit" className="btn" disabled={savingPass}>
              {savingPass ? 'Actualizando...' : 'Actualizar contraseña'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (view === 'new') {
    return (
      <div>
        <button className="btn" onClick={() => setView('list')} style={{ marginBottom: 16 }}>
          ← Volver a mis pedidos
        </button>
        <ClienteForm
          onConfirm={(data) => {
            setPedidoConfirmado(data);
            setView('confirm');
          }}
        />
      </div>
    );
  }

  if (view === 'confirm') {
    return (
      <ClienteConfirm
        pedidoData={pedidoConfirmado}
        onNew={() => setView('list')}
        onVerSeguimiento={(tok) => {
          window.location.href = `/seguimiento/${tok}`;
        }}
      />
    );
  }

  const enCursoCount = pedidos.filter((p) => ['recibido', 'en_cola', 'imprimiendo', 'listo'].includes(p.estado)).length;
  const listosCount = pedidos.filter((p) => p.estado === 'listo').length;

  const q = searchQuery.trim().toLowerCase();
  const filtrados = pedidos.filter((p) => {
    if (filtroCliente === 'activos' && !['recibido', 'en_cola', 'imprimiendo', 'listo'].includes(p.estado)) {
      return false;
    }
    if (filtroCliente === 'listos' && p.estado !== 'listo') {
      return false;
    }
    if (!q) return true;
    const enCodigo = String(p.codigo || '').toLowerCase().includes(q);
    const enDesc = String(p.desc || '').toLowerCase().includes(q);
    const enArchivo = (p.archivos || []).some((a) => String(a.nombre || '').toLowerCase().includes(q));
    return enCodigo || enDesc || enArchivo;
  });

  const toggleSort = (campo) => {
    if (sortField === campo) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    const descDefaults = new Set(['fecha', 'total', 'archivos', 'pago']);
    setSortField(campo);
    setSortDir(descDefaults.has(campo) ? 'desc' : 'asc');
  };

  const ordenados = [...filtrados].sort((a, b) => {
    const dir = sortDir === 'asc' ? 1 : -1;
    switch (sortField) {
      case 'pedido':
        return dir * String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es', { numeric: true });
      case 'archivos':
        return dir * (((a.archivos || []).length) - ((b.archivos || []).length));
      case 'total':
        return dir * (Number(a.precio || 0) - Number(b.precio || 0));
      case 'estado':
        return dir * String(a.estado || '').localeCompare(String(b.estado || ''), 'es');
      case 'pago': {
        const rA = esPedidoPagado(a) ? 2 : a.estado_pago === 'comprobante_enviado' ? 1 : 0;
        const rB = esPedidoPagado(b) ? 2 : b.estado_pago === 'comprobante_enviado' ? 1 : 0;
        return dir * (rA - rB);
      }
      case 'fecha':
      default: {
        const tA = a.creado ? new Date(a.creado).getTime() : 0;
        const tB = b.creado ? new Date(b.creado).getTime() : 0;
        return dir * (tA - tB);
      }
    }
  });

  const renderSortTh = (campo, label) => {
    const activo = sortField === campo;
    const flecha = activo ? (sortDir === 'asc' ? '↑' : '↓') : '↕';
    return (
      <th>
        <button
          type="button"
          className={`orders-sort-btn ${activo ? 'active' : ''}`}
          onClick={() => toggleSort(campo)}
        >
          <span>{label}</span>
          <span className="orders-sort-arrow" aria-hidden="true">{flecha}</span>
        </button>
      </th>
    );
  };

  return (
    <div id="panelCliente">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
        <div>
          <h2 className="section" style={{ margin: 0 }}>Mis Pedidos</h2>
          <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 2 }}>
            Hola <b>{user.nombre}</b>, tocá cualquier fila para ver el detalle, subir comprobante o repetir.
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={() => setView('new')}>+ Nuevo pedido</button>
          <button className="btn" onClick={() => setView('perfil')}>Mi perfil</button>
          <button className="btn" onClick={logout}>Cerrar sesión</button>
        </div>
      </div>

      {errorMsg && (
        <div style={{ padding: 12, marginBottom: 14, background: '#FEE2E2', color: '#991B1B', borderRadius: 8, fontSize: 13.5, border: '1px solid #FCA5A5' }}>
          ⚠️ {errorMsg}
        </div>
      )}

      {/* Tarjetas resumen clicables */}
      <div className="orders-kpi-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        {[
          { key: 'activos', label: 'En curso', count: enCursoCount, icon: '🔄', bg: '#E3F6F5', fg: '#3E6D9C' },
          { key: 'listos', label: 'Listos para retirar', count: listosCount, icon: '✅', bg: '#E8F5E9', fg: '#2E7D32' },
          { key: 'todos', label: 'Historial total', count: pedidos.length, icon: '📦', bg: '#A7E0DB', fg: '#2A2F63' },
        ].map((card) => (
          <button
            key={card.key}
            type="button"
            className={`orders-kpi-card ${filtroCliente === card.key ? 'active' : ''}`}
            onClick={() => setFiltroCliente(card.key)}
          >
            <span className="orders-kpi-icon" style={{ background: card.bg, color: card.fg }}>
              {card.icon}
            </span>
            <div>
              <div className="orders-kpi-num">{card.count}</div>
              <div className="orders-kpi-label">{card.label}</div>
            </div>
          </button>
        ))}
      </div>

      <div className="orders-shell">
        <div className="orders-toolbar">
          <div className="orders-search-wrap">
            <span className="orders-search-icon" aria-hidden="true">🔍</span>
            <input
              type="text"
              className="orders-search-input"
              placeholder="Buscar por código o nombre de archivo..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <select
            className="orders-select"
            value={filtroCliente}
            onChange={(e) => setFiltroCliente(e.target.value)}
          >
            <option value="activos">En curso ({enCursoCount})</option>
            <option value="listos">Listos para retirar ({listosCount})</option>
            <option value="todos">Historial completo ({pedidos.length})</option>
          </select>
        </div>

        {ordenados.length === 0 ? (
          <div className="empty" style={{ padding: 36 }}>
            {searchQuery ? 'No hay pedidos que coincidan con tu búsqueda.' : 'Aún no tenés pedidos en esta vista.'}
          </div>
        ) : (
          <div className="orders-table-wrap">
            <table className="orders-table">
              <thead>
                <tr>
                  {renderSortTh('pedido', 'Pedido')}
                  {renderSortTh('archivos', 'Archivos')}
                  {renderSortTh('total', 'Total')}
                  {renderSortTh('estado', 'Estado')}
                  {renderSortTh('pago', 'Pago')}
                  {renderSortTh('fecha', 'Fecha')}
                  <th style={{ width: 32 }}></th>
                </tr>
              </thead>
              <tbody>
                {ordenados.map((p) => {
                  const isExpanded = expandedId === p.id;
                  const cantArch = (p.archivos && p.archivos.length) || 0;
                  const est = ESTADO_UI[p.estado] || { label: p.estado, bg: '#E3F6F5', color: '#2A2F63', border: '#A7E0DB' };
                  const pagado = esPedidoPagado(p);
                  const pagoUi = pagado
                    ? { label: '✓ Sí', bg: '#E8F5E9', color: '#2E7D32', border: '#A5D6A7' }
                    : p.estado_pago === 'comprobante_enviado'
                    ? { label: '⏳ Revisar', bg: '#E3F6F5', color: '#3E6D9C', border: '#5FB0C9' }
                    : p.estado_pago === 'rechazado'
                    ? { label: '✕ No (Rech.)', bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5' }
                    : { label: '✕ No', bg: '#F4F7FB', color: '#3E6D9C', border: '#A7E0DB' };
                  const fechaStr = p.creado
                    ? new Date(p.creado).toLocaleString('es-AR', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '—';
                  const tok = p.token_seguimiento || p.token;

                  return (
                    <Fragment key={p.id}>
                      <tr
                        className={`orders-row ${isExpanded ? 'expanded' : ''}`}
                        onClick={() => setExpandedId(isExpanded ? null : p.id)}
                      >
                        <td>
                          <div className="orders-code-cell">
                            <span className="orders-doc-badge" aria-hidden="true">📄</span>
                            <div>
                              <strong style={{ fontFamily: 'monospace', fontSize: 13.5 }}>#{p.codigo}</strong>
                              {p.desc && (
                                <div style={{ fontSize: 11.5, color: 'var(--text-dim)', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {p.desc}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {cantArch > 0 ? `${cantArch} ${cantArch === 1 ? 'archivo' : 'archivos'}` : (p.fileName || '1 archivo')}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{fmt(p.precio)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span className="orders-status-pill" style={{ background: est.bg, color: est.color, border: `1px solid ${est.border}` }}>
                            {est.label}
                          </span>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span className="orders-status-pill" style={{ background: pagoUi.bg, color: pagoUi.color, border: `1px solid ${pagoUi.border}` }}>
                            {pagoUi.label}
                          </span>
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 12.5, color: 'var(--text-dim)' }}>{fechaStr}</td>
                        <td style={{ textAlign: 'right', color: 'var(--slate-muted)', fontSize: 18, fontWeight: 600 }}>
                          <span style={{ display: 'inline-block', transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>
                            ›
                          </span>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr>
                          <td colSpan={7} className="orders-expand-cell">
                            <div style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 10, padding: 14 }}>
                              {p.archivos && p.archivos.length > 0 && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                                  {p.archivos.map((a, i) => (
                                    <div key={i} style={{ fontSize: 12.5, color: 'var(--text)', padding: '6px 10px', background: '#F4FBFB', borderRadius: 6, border: '1px solid #E3F6F5' }}>
                                      📄 <b>{a.nombre}</b> · {a.paginas} pág. · {a.copias} cop. · {a.color ? 'Color' : 'B/N'} · {a.tamano} {a.dobleFaz ? '· Doble faz' : ''}
                                      {Array.isArray(a.opciones) && a.opciones.length > 0 && (
                                        <span style={{ marginLeft: 8, color: 'var(--stamp)', fontWeight: 600 }}>
                                          [{a.opciones.map(formatOpcionElegida).join(' · ')}]
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}

                              {p.motivo_rechazo_pago && (
                                <div style={{ padding: '8px 10px', marginBottom: 10, background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#991B1B', borderRadius: 6, fontSize: 12.5 }}>
                                  <b>Motivo de rechazo del pago:</b> {p.motivo_rechazo_pago}
                                </div>
                              )}

                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                                <div style={{ fontSize: 12.5, color: 'var(--text-dim)' }}>
                                  {p.copias} {p.copias === 1 ? 'juego' : 'juegos'} · {p.paginas} pág. · Total <b>{fmt(p.precio)}</b>
                                </div>
                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn"
                                    style={{ fontSize: 12, padding: '6px 12px', minHeight: 34 }}
                                    onClick={() => handleRepetir(p.id)}
                                    disabled={loadingRepetir === p.id}
                                  >
                                    {loadingRepetir === p.id ? 'Repitiendo...' : '🔁 Repetir pedido'}
                                  </button>
                                  {tok && (
                                    <a
                                      href={`/seguimiento/${tok}`}
                                      className="btn stamp"
                                      style={{ fontSize: 12, padding: '6px 12px', minHeight: 34, textDecoration: 'none' }}
                                    >
                                      {p.estado_pago === 'pendiente' || p.estado_pago === 'rechazado'
                                        ? '💳 Subir comprobante / Ver estado'
                                        : 'Ver seguimiento en vivo →'}
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default PanelCliente;

import { Fragment, useState, useEffect, useRef } from 'react';
import { apiFetch } from '../utils';
import { useAuth } from '../context/AuthContext';
import Ticket from './Ticket';
import Dashboard from './Dashboard';
import ConfiguracionNegocio from './ConfiguracionNegocio';

function NegocioPanel() {
  const { user, login, logout } = useAuth();
  const [activeTab, setActiveTab] = useState('cola'); // cola | dashboard | config

  const [pedidos, setPedidos] = useState([]);
  const [sucursales, setSucursales] = useState([]);
  const [fetchError, setFetchError] = useState(null);
  const [actionError, setActionError] = useState(null);
  
  const [currentFilter, setCurrentFilter] = useState('todos'); // todos | pendientes | pendientes_cola | imprimiendo | por_verificar | listo | entregado | cancelado
  const [sucursalFilter, setSucursalFilter] = useState('todas');
  const [searchQuery, setSearchQuery] = useState('');
  const [ocultarFinalizados, setOcultarFinalizados] = useState(false);
  const [hiddenIds, setHiddenIds] = useState(new Set());
  const [sonidoActivo, setSonidoActivo] = useState(true);
  const [nuevoPedidoAviso, setNuevoPedidoAviso] = useState(null);
  const [viewMode, setViewMode] = useState('table'); // table | cards
  const [expandedId, setExpandedId] = useState(null);
  const [sortField, setSortField] = useState('fecha'); // pedido | cliente | archivos | total | estado | pago | fecha
  const [sortDir, setSortDir] = useState('desc'); // asc | desc
  const knownIdsRef = useRef(null);
  const mutatingIdsRef = useRef(new Set());

  // Login de operador
  const [opEmail, setOpEmail] = useState('');
  const [opPassword, setOpPassword] = useState('');
  const [loginError, setLoginError] = useState(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const isOperador = user && (user.rol === 'operador' || user.rol === 'admin');

  const handleOpLogin = async (e) => {
    e.preventDefault();
    setLoginError(null);
    setIsLoggingIn(true);
    const formData = new URLSearchParams();
    formData.append('username', opEmail);
    formData.append('password', opPassword);

    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        let msg = 'Error al iniciar sesión';
        if (typeof data.detail === 'string') msg = data.detail;
        else if (Array.isArray(data.detail)) msg = data.detail.map(d => d.msg).join(', ');
        throw new Error(msg);
      }
      if (data.usuario && data.usuario.rol !== 'operador' && data.usuario.rol !== 'admin') {
        throw new Error('Esta cuenta no tiene permisos de operador ni administrador');
      }
      login(data.access_token);
    } catch (err) {
      setLoginError(err.message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const playNewOrderChime = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [587.33, 880].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.12);
        gain.gain.setValueAtTime(0.12, now + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.12);
        osc.stop(now + i * 0.12 + 0.26);
      });
    } catch {
      // Ignorar si el navegador bloquea autoplay sin interacción previa
    }
  };

  const fetchPedidos = async () => {
    if (!isOperador) return;
    try {
      const res = await apiFetch('/api/pedidos');
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setFetchError('Sesión expirada o no autorizada');
          return;
        }
        throw new Error('Error al obtener pedidos');
      }
      const data = await res.json();
      const incomingIds = new Set(data.map(p => p.id));
      if (knownIdsRef.current !== null) {
        const nuevos = data.filter(p => !knownIdsRef.current.has(p.id));
        if (nuevos.length > 0) {
          if (sonidoActivo) playNewOrderChime();
          const codigos = nuevos.map(n => `#${n.codigo}`).join(', ');
          setNuevoPedidoAviso(`Nuevo pedido recibido: ${codigos}`);
          setTimeout(() => setNuevoPedidoAviso(null), 6000);
        }
      }
      knownIdsRef.current = incomingIds;
      setPedidos(prev => {
        if (mutatingIdsRef.current.size === 0) return data;
        const prevMap = new Map(prev.map(p => [p.id, p]));
        return data.map(p => (mutatingIdsRef.current.has(p.id) && prevMap.has(p.id) ? prevMap.get(p.id) : p));
      });
      setFetchError(null);
    } catch (err) {
      console.error('Error al obtener pedidos:', err);
      setFetchError('Error de conexión al cargar la cola de pedidos.');
    }
  };

  const fetchTenant = async () => {
    try {
      const res = await apiFetch('/api/tenant/info');
      const data = await res.json();
      setSucursales(data.sucursales || []);
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    if (isOperador) {
      fetchTenant();
      fetchPedidos();
      const timer = setInterval(fetchPedidos, 5000);
      return () => clearInterval(timer);
    }
  }, [isOperador, sonidoActivo]);

  // BUG-13: Reversión de estado optimista ante fallos de red o rechazos de transición (BUG-07)
  const updateEstado = async (id, nuevoEstado) => {
    const prevPedidos = [...pedidos];
    mutatingIdsRef.current.add(id);
    setPedidos(prev => prev.map(p => p.id === id ? { ...p, estado: nuevoEstado } : p));
    setActionError(null);

    try {
      const res = await apiFetch(`/api/pedidos/${id}/estado`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado: nuevoEstado })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        let msg = `Error ${res.status} al actualizar estado`;
        if (typeof data.detail === 'string') msg = data.detail;
        throw new Error(msg);
      }
      return true;
    } catch (err) {
      console.error('Error al actualizar estado:', err);
      setPedidos(prevPedidos); // Revertir actualización optimista
      setActionError(`Error: ${err.message}`);
      setTimeout(() => setActionError(null), 5000);
      return false;
    } finally {
      mutatingIdsRef.current.delete(id);
    }
  };

  const updatePago = async (id, estadoPago, motivoRechazo = null) => {
    setActionError(null);
    try {
      const res = await apiFetch(`/api/pedidos/${id}/pago`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado_pago: estadoPago, motivo_rechazo: motivoRechazo }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.detail === 'string' ? data.detail : 'No se pudo actualizar el pago.');
      }
      setPedidos((prev) => prev.map((p) => (p.id === id ? { ...p, ...data } : p)));
    } catch (err) {
      setActionError(`Error: ${err.message}`);
      setTimeout(() => setActionError(null), 4000);
    }
  };

  if (!isOperador) {
    return (
      <section id="viewNegocio" className="view active">
        <div className="form-card" style={{ maxWidth: 400, margin: '40px auto' }}>
          <h2 style={{ marginTop: 0 }}>Acceso al Panel del Negocio</h2>
          <p style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 16 }}>
            El panel de gestión y cola de producción es exclusivo para operadores y administradores.
          </p>
          {loginError && (
            <div style={{ padding: 10, marginBottom: 15, background: '#FAD4D4', color: '#D32F2F', borderRadius: 4, fontSize: 13 }}>
              {loginError}
            </div>
          )}
          <form onSubmit={handleOpLogin}>
            <div className="field">
              <label htmlFor="op-email">Email de operador</label>
              <input 
                id="op-email"
                required 
                type="email" 
                placeholder="operador@printly.ar"
                value={opEmail} 
                onChange={e => setOpEmail(e.target.value)} 
              />
            </div>
            <div className="field">
              <label htmlFor="op-pass">Contraseña</label>
              <input 
                id="op-pass"
                required 
                type="password" 
                value={opPassword} 
                onChange={e => setOpPassword(e.target.value)} 
              />
            </div>
            <button 
              type="submit" 
              className="btn primary" 
              disabled={isLoggingIn}
              style={{ width: '100%', marginTop: 10 }}
            >
              {isLoggingIn ? 'Ingresando...' : 'Ingresar al Panel'}
            </button>
          </form>
        </div>
      </section>
    );
  }

  const handleOcultar = (id) => {
    setHiddenIds(prev => new Set([...prev, id]));
  };

  const handleRestablecerOcultos = () => {
    setHiddenIds(new Set());
  };

  // Contadores dinámicos por estado
  const counts = {
    pendientes: pedidos.filter(p => ['recibido', 'en_cola', 'imprimiendo'].includes(p.estado) && !hiddenIds.has(p.id)).length,
    pendientes_cola: pedidos.filter(p => ['recibido', 'en_cola'].includes(p.estado) && !hiddenIds.has(p.id)).length,
    imprimiendo: pedidos.filter(p => p.estado === 'imprimiendo' && !hiddenIds.has(p.id)).length,
    por_verificar: pedidos.filter(p => p.estado_pago === 'comprobante_enviado' && !['cancelado', 'expirado'].includes(p.estado) && !hiddenIds.has(p.id)).length,
    listo: pedidos.filter(p => p.estado === 'listo' && !hiddenIds.has(p.id)).length,
    entregado: pedidos.filter(p => p.estado === 'entregado' && !hiddenIds.has(p.id)).length,
    cancelado: pedidos.filter(p => ['cancelado', 'expirado'].includes(p.estado) && !hiddenIds.has(p.id)).length,
    todos: pedidos.filter(p => !hiddenIds.has(p.id)).length
  };

  // F-16: Búsqueda y filtrado multidimensional
  const query = searchQuery.trim().toLowerCase();
  const visibles = pedidos.filter(p => {
    if (hiddenIds.has(p.id)) return false;

    if (ocultarFinalizados && ['entregado', 'cancelado', 'expirado'].includes(p.estado)) {
      return false;
    }

    let matchStatus = true;
    if (currentFilter === 'pendientes') {
      matchStatus = ['recibido', 'en_cola', 'imprimiendo'].includes(p.estado);
    } else if (currentFilter === 'pendientes_cola') {
      matchStatus = ['recibido', 'en_cola'].includes(p.estado);
    } else if (currentFilter === 'por_verificar') {
      matchStatus = p.estado_pago === 'comprobante_enviado' && !['cancelado', 'expirado'].includes(p.estado);
    } else if (currentFilter === 'cancelado') {
      matchStatus = ['cancelado', 'expirado'].includes(p.estado);
    } else if (currentFilter !== 'todos') {
      matchStatus = p.estado === currentFilter;
    }

    const matchSucursal = sucursalFilter === 'todas' || p.sucursal_id === parseInt(sucursalFilter, 10);
    const matchSearch = !query || 
      (p.codigo && p.codigo.toLowerCase().includes(query)) ||
      (p.nombre && p.nombre.toLowerCase().includes(query)) ||
      (p.contacto && p.contacto.toLowerCase().includes(query));

    return matchStatus && matchSucursal && matchSearch;
  });

  const esPedidoPagado = (p) =>
    p.estado_pago === 'aprobado' || (p.estado_pago === 'pago_en_local' && p.estado === 'entregado');

  const pagoRank = (p) => (esPedidoPagado(p) ? 2 : p.estado_pago === 'comprobante_enviado' ? 1 : 0);

  const estadoOrden = {
    recibido: 1,
    en_cola: 2,
    imprimiendo: 3,
    listo: 4,
    entregado: 5,
    cancelado: 6,
    expirado: 7,
  };

  const toggleSort = (campo) => {
    if (sortField === campo) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    const descPorDefecto = new Set(['fecha', 'total', 'archivos', 'pago']);
    setSortField(campo);
    setSortDir(descPorDefecto.has(campo) ? 'desc' : 'asc');
  };

  const visiblesOrdenados = [...visibles].sort((a, b) => {
    const dir = sortDir === 'asc' ? 1 : -1;
    switch (sortField) {
      case 'pedido':
        return dir * String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es', { numeric: true });
      case 'cliente':
        return dir * String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es', { sensitivity: 'base' });
      case 'archivos': {
        const lenA = (a.archivos && a.archivos.length) || 0;
        const lenB = (b.archivos && b.archivos.length) || 0;
        return dir * (lenA - lenB);
      }
      case 'total':
        return dir * (Number(a.precio || 0) - Number(b.precio || 0));
      case 'estado':
        return dir * ((estadoOrden[a.estado] || 99) - (estadoOrden[b.estado] || 99));
      case 'pago':
        return dir * (pagoRank(a) - pagoRank(b));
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
          title={`Ordenar por ${label.toLowerCase()}`}
        >
          <span>{label}</span>
          <span className="orders-sort-arrow" aria-hidden="true">{flecha}</span>
        </button>
      </th>
    );
  };

  return (
    <section id="viewNegocio" className="view active">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 10 }}>
        <div className="tabs">
          <button className={activeTab === 'cola' ? 'active' : ''} onClick={() => setActiveTab('cola')}>
            Cola de Pedidos ({pedidos.length})
          </button>
          <button className={activeTab === 'dashboard' ? 'active' : ''} onClick={() => setActiveTab('dashboard')}>
            Dashboard Estadísticas
          </button>
          <button className={activeTab === 'config' ? 'active' : ''} onClick={() => setActiveTab('config')}>
            Configuración & Precios
          </button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="btn"
            style={{ padding: '3px 8px', fontSize: 11 }}
            onClick={() => setSonidoActivo(v => !v)}
            title={sonidoActivo ? 'Silenciar alertas de pedidos nuevos' : 'Activar alertas sonoras'}
          >
            {sonidoActivo ? '🔔 Alertas ON' : '🔕 Silenciado'}
          </button>
          <span>Operador: <b>{user.nombre}</b> ({user.rol})</span>
          <button className="btn" style={{ padding: '3px 8px', fontSize: 11 }} onClick={logout}>Salir</button>
        </div>
      </div>

      {nuevoPedidoAviso && (
        <div
          onClick={() => { setActiveTab('cola'); setNuevoPedidoAviso(null); }}
          style={{
            padding: '10px 14px',
            marginBottom: 15,
            background: '#DCFCE7',
            color: '#166534',
            borderRadius: 8,
            fontSize: 13.5,
            fontWeight: 600,
            border: '1px solid #86EFAC',
            cursor: 'pointer',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <span>🔔 {nuevoPedidoAviso}</span>
          <span style={{ fontSize: 12, textDecoration: 'underline' }}>Ver en Cola →</span>
        </div>
      )}

      {actionError && (
        <div style={{ padding: 12, marginBottom: 15, background: '#FEE2E2', color: '#991B1B', borderRadius: 6, fontSize: 13.5, border: '1px solid #FCA5A5' }}>
          ⚠️ {actionError}
        </div>
      )}

      {fetchError && (
        <div style={{ padding: 12, marginBottom: 15, background: '#FAD4D4', color: '#D32F2F', borderRadius: 4 }}>
          {fetchError}
        </div>
      )}

      {activeTab === 'cola' && (
        <>
          {/* Cards KPI superiores estilo dashboard limpio */}
          <div className="orders-kpi-grid">
            {[
              { key: 'todos', label: 'Total pedidos', count: counts.todos, icon: '📦', bg: '#E3F6F5', fg: '#2A2F63' },
              { key: 'pendientes_cola', label: 'Pendientes', count: counts.pendientes_cola, icon: '🕒', bg: '#FEF3C7', fg: '#9A5B13' },
              { key: 'imprimiendo', label: 'En proceso', count: counts.imprimiendo, icon: '🔄', bg: '#A7E0DB', fg: '#2A2F63' },
              { key: 'listo', label: 'Listos', count: counts.listo, icon: '✅', bg: '#E8F5E9', fg: '#2E7D32' },
            ].map(card => {
              const active = currentFilter === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  className={`orders-kpi-card ${active ? 'active' : ''}`}
                  onClick={() => setCurrentFilter(card.key)}
                >
                  <span className="orders-kpi-icon" style={{ background: card.bg, color: card.fg }}>
                    {card.icon}
                  </span>
                  <div>
                    <div className="orders-kpi-num">{card.count}</div>
                    <div className="orders-kpi-label">{card.label}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {counts.por_verificar > 0 && (
            <div style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderRadius: 10, background: '#FFFFFF', border: '1px solid var(--line)', fontSize: 13 }}>
              <span>
                💳 Tenés <b>{counts.por_verificar}</b> {counts.por_verificar === 1 ? 'comprobante de transferencia' : 'comprobantes de transferencia'} por verificar.
              </span>
              <button
                type="button"
                className="btn stamp"
                style={{ padding: '5px 12px', minHeight: 32, fontSize: 12 }}
                onClick={() => setCurrentFilter('por_verificar')}
              >
                Ver pagos pendientes
              </button>
            </div>
          )}

          <div className="orders-shell">
            {/* Barra de búsqueda y filtros */}
            <div className="orders-toolbar">
              <div className="orders-search-wrap">
                <span className="orders-search-icon" aria-hidden="true">🔍</span>
                <input
                  type="text"
                  className="orders-search-input"
                  placeholder="Buscar por nombre, contacto o código..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
              </div>

              <select
                className="orders-select"
                aria-label="Filtrar por estado"
                value={currentFilter}
                onChange={e => setCurrentFilter(e.target.value)}
              >
                <option value="todos">Todos los estados ({counts.todos})</option>
                <option value="pendientes">En producción ({counts.pendientes})</option>
                <option value="pendientes_cola">Pendientes ({counts.pendientes_cola})</option>
                <option value="imprimiendo">En proceso ({counts.imprimiendo})</option>
                <option value="por_verificar">Por verificar pago ({counts.por_verificar})</option>
                <option value="listo">Listos ({counts.listo})</option>
                <option value="entregado">Entregados ({counts.entregado})</option>
                <option value="cancelado">Cancelados ({counts.cancelado})</option>
              </select>

              {sucursales.length > 1 && (
                <select
                  className="orders-select"
                  aria-label="Filtrar por sucursal"
                  value={sucursalFilter}
                  onChange={e => setSucursalFilter(e.target.value)}
                >
                  <option value="todas">Todas las sucursales</option>
                  {sucursales.map(s => (
                    <option key={s.id} value={s.id}>{s.nombre}</option>
                  ))}
                </select>
              )}

              <div style={{ display: 'inline-flex', border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  style={{
                    border: 'none',
                    padding: '7px 12px',
                    fontSize: 12,
                    fontWeight: viewMode === 'table' ? 700 : 500,
                    cursor: 'pointer',
                    background: viewMode === 'table' ? 'var(--ink)' : 'transparent',
                    color: viewMode === 'table' ? '#fff' : 'var(--text-dim)'
                  }}
                >
                  Lista
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  style={{
                    border: 'none',
                    borderLeft: '1px solid var(--line)',
                    padding: '7px 12px',
                    fontSize: 12,
                    fontWeight: viewMode === 'cards' ? 700 : 500,
                    cursor: 'pointer',
                    background: viewMode === 'cards' ? 'var(--ink)' : 'transparent',
                    color: viewMode === 'cards' ? '#fff' : 'var(--text-dim)'
                  }}
                >
                  Tarjetas
                </button>
              </div>
            </div>

            <div id="queueList">
              {visiblesOrdenados.length === 0 ? (
                <div className="empty" style={{ padding: 36 }}>
                  {searchQuery ? 'No se encontraron pedidos con ese criterio de búsqueda.' : 'No hay pedidos en este estado para la sucursal seleccionada.'}
                </div>
              ) : viewMode === 'table' ? (
                <div className="orders-table-wrap">
                  <table className="orders-table">
                    <thead>
                      <tr>
                        {renderSortTh('pedido', 'Pedido')}
                        {renderSortTh('cliente', 'Cliente')}
                        {renderSortTh('archivos', 'Archivos')}
                        {renderSortTh('total', 'Total')}
                        {renderSortTh('estado', 'Estado')}
                        {renderSortTh('pago', 'Pago')}
                        {renderSortTh('fecha', 'Fecha')}
                        <th style={{ width: 32 }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {visiblesOrdenados.map(p => {
                        const cantArch = (p.archivos && p.archivos.length) || 0;
                        const isExpanded = expandedId === p.id;
                        const pagado = esPedidoPagado(p);
                        const telMatch = (p.contacto || '').match(/\+?\d[\d\s-]{6,}/);
                        const waNum = telMatch ? telMatch[0].replace(/\D/g, '') : '';
                        const fechaStr = p.creado
                          ? new Date(p.creado).toLocaleString('es-AR', {
                              day: 'numeric',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '—';

                        const estadoUi =
                          p.estado === 'listo'
                            ? { label: '✓ Listo', bg: '#E8F5E9', color: '#2E7D32', border: '#A5D6A7' }
                            : p.estado === 'imprimiendo'
                            ? { label: '↻ Procesando', bg: '#E3F6F5', color: '#3E6D9C', border: '#A7E0DB' }
                            : p.estado === 'entregado'
                            ? { label: '📦 Entregado', bg: '#E3F6F5', color: '#2A2F63', border: '#5FB0C9' }
                            : p.estado === 'cancelado' || p.estado === 'expirado'
                            ? { label: '✕ Cancelado', bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5' }
                            : { label: '🕒 Pendiente', bg: '#FEF3C7', color: '#9A5B13', border: '#FCD34D' };

                        const pagoUi = pagado
                          ? { label: '✓ Sí', bg: '#E8F5E9', color: '#2E7D32', border: '#A5D6A7' }
                          : p.estado_pago === 'comprobante_enviado'
                          ? { label: '⏳ Revisar', bg: '#E3F6F5', color: '#3E6D9C', border: '#5FB0C9' }
                          : p.estado_pago === 'rechazado'
                          ? { label: '✕ No (Rech.)', bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5' }
                          : { label: '✕ No', bg: '#F4F7FB', color: '#3E6D9C', border: '#A7E0DB' };

                        return (
                          <Fragment key={p.id}>
                            <tr
                              className={`orders-row ${isExpanded ? 'expanded' : ''}`}
                              onClick={() => setExpandedId(isExpanded ? null : p.id)}
                            >
                              <td>
                                <div className="orders-code-cell">
                                  <span className="orders-doc-badge" aria-hidden="true">📄</span>
                                  <strong style={{ fontFamily: 'monospace', fontSize: 13.5 }}>#{p.codigo}</strong>
                                </div>
                              </td>
                              <td>
                                <div style={{ fontWeight: 600, color: 'var(--text)' }}>{p.nombre}</div>
                                {p.contacto && (
                                  <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 1 }}>
                                    {p.contacto}
                                    {waNum && (
                                      <a
                                        href={`https://wa.me/${waNum}`}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={e => e.stopPropagation()}
                                        style={{ marginLeft: 6, color: '#2E7D32', fontWeight: 600, textDecoration: 'none' }}
                                      >
                                        WhatsApp ↗
                                      </a>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td style={{ whiteSpace: 'nowrap', color: 'var(--text)' }}>
                                {cantArch > 0
                                  ? `${cantArch} ${cantArch === 1 ? 'archivo' : 'archivos'}`
                                  : 'Enlace externo'}
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <div style={{ fontWeight: 700, color: 'var(--text)' }}>
                                  ${Number(p.precio || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </div>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <span
                                  className="orders-status-pill"
                                  style={{
                                    background: estadoUi.bg,
                                    color: estadoUi.color,
                                    border: `1px solid ${estadoUi.border}`,
                                  }}
                                >
                                  {estadoUi.label}
                                </span>
                              </td>
                              <td style={{ whiteSpace: 'nowrap' }}>
                                <span
                                  className="orders-status-pill"
                                  style={{
                                    background: pagoUi.bg,
                                    color: pagoUi.color,
                                    border: `1px solid ${pagoUi.border}`,
                                  }}
                                >
                                  {pagoUi.label}
                                </span>
                              </td>
                              <td style={{ whiteSpace: 'nowrap', fontSize: 12.5, color: 'var(--text-dim)' }}>
                                {fechaStr}
                              </td>
                              <td style={{ textAlign: 'right', color: 'var(--slate-muted)', fontSize: 18, fontWeight: 600 }}>
                                <span style={{ display: 'inline-block', transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>
                                  ›
                                </span>
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr>
                                <td colSpan={8} className="orders-expand-cell">
                                  <Ticket
                                    pedido={p}
                                    onUpdateEstado={updateEstado}
                                    onUpdatePago={updatePago}
                                    onOcultar={handleOcultar}
                                  />
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ padding: 14 }}>
                  {visiblesOrdenados.map(p => (
                    <Ticket key={p.id} pedido={p} onUpdateEstado={updateEstado} onUpdatePago={updatePago} onOcultar={handleOcultar} />
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 16px', background: '#F8FAFD', borderTop: '1px solid var(--paper-dim)', flexWrap: 'wrap', gap: 10 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer', color: 'var(--text-dim)', userSelect: 'none', margin: 0, textTransform: 'none' }}>
                <input
                  type="checkbox"
                  checked={ocultarFinalizados}
                  onChange={e => setOcultarFinalizados(e.target.checked)}
                />
                <span>Ocultar entregados y cancelados</span>
              </label>

              {hiddenIds.size > 0 && (
                <button
                  className="btn"
                  style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 30 }}
                  onClick={handleRestablecerOcultos}
                >
                  👁️ Mostrar {hiddenIds.size} {hiddenIds.size === 1 ? 'oculto' : 'ocultos'}
                </button>
              )}
            </div>
          </div>
          <iframe id="printFrame" style={{ position: 'fixed', top: '-10000px', left: '-10000px', width: '210mm', height: '297mm', border: 0 }} title="Print Frame" />
        </>
      )}

      {activeTab === 'dashboard' && <Dashboard />}

      {activeTab === 'config' && <ConfiguracionNegocio />}

    </section>
  );
}

export default NegocioPanel;

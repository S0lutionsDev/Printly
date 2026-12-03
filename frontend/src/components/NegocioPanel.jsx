import { useState, useEffect, useRef } from 'react';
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
  
  const [currentFilter, setCurrentFilter] = useState('pendientes'); // pendientes | listo | entregado | cancelado | todos
  const [sucursalFilter, setSucursalFilter] = useState('todas');
  const [searchQuery, setSearchQuery] = useState('');
  const [ocultarFinalizados, setOcultarFinalizados] = useState(false);
  const [hiddenIds, setHiddenIds] = useState(new Set());
  const [sonidoActivo, setSonidoActivo] = useState(true);
  const [nuevoPedidoAviso, setNuevoPedidoAviso] = useState(null);
  const knownIdsRef = useRef(null);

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
      setPedidos(data);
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
    setPedidos(pedidos.map(p => p.id === id ? { ...p, estado: nuevoEstado } : p));
    setActionError(null);

    try {
      const res = await apiFetch(`/api/pedidos/${id}/estado`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado: nuevoEstado })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        let msg = 'Transición rechazada por el servidor';
        if (typeof data.detail === 'string') msg = data.detail;
        throw new Error(msg);
      }
    } catch (err) {
      console.error('Error al actualizar estado:', err);
      setPedidos(prevPedidos); // Revertir actualización optimista
      setActionError(`Error: ${err.message}`);
      setTimeout(() => setActionError(null), 4000);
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
            <h2 className="section" style={{ margin: 0 }}>Cola Operativa</h2>
            
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              {/* F-16: Búsqueda instantánea de pedidos por código o cliente */}
              <input 
                type="text" 
                placeholder="🔍 Buscar código o cliente..." 
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                style={{ width: 220, padding: '5px 10px', fontSize: 13, borderRadius: 4, border: '1px solid var(--line)' }}
              />

              {sucursales.length > 1 && (
                <select 
                  value={sucursalFilter} 
                  onChange={e => setSucursalFilter(e.target.value)}
                  style={{ width: 'auto', padding: '5px 8px', fontSize: 13, borderRadius: 4, border: '1px solid var(--line)' }}
                >
                  <option value="todas">Todas las sucursales</option>
                  {sucursales.map(s => (
                    <option key={s.id} value={s.id}>{s.nombre}</option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Pestañas de estado con contadores dinámicos */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}>
            <div className="tabs" id="filterTabs" style={{ margin: 0, overflowX: 'auto', display: 'flex', gap: 6 }}>
              <button 
                className={currentFilter === 'pendientes' ? 'active' : ''} 
                onClick={() => setCurrentFilter('pendientes')}
                style={{ fontSize: 12.5, padding: '5px 12px', whiteSpace: 'nowrap' }}
              >
                ⚡ En Producción ({counts.pendientes})
              </button>
              <button 
                className={currentFilter === 'por_verificar' ? 'active' : ''} 
                onClick={() => setCurrentFilter('por_verificar')}
                style={{ fontSize: 12.5, padding: '5px 12px', whiteSpace: 'nowrap' }}
              >
                💳 Verificar pagos ({counts.por_verificar})
              </button>
              <button 
                className={currentFilter === 'listo' ? 'active' : ''} 
                onClick={() => setCurrentFilter('listo')}
                style={{ fontSize: 12.5, padding: '5px 12px', whiteSpace: 'nowrap' }}
              >
                ✅ Listos ({counts.listo})
              </button>
              <button 
                className={currentFilter === 'entregado' ? 'active' : ''} 
                onClick={() => setCurrentFilter('entregado')}
                style={{ fontSize: 12.5, padding: '5px 12px', whiteSpace: 'nowrap' }}
              >
                📦 Entregados ({counts.entregado})
              </button>
              <button 
                className={currentFilter === 'cancelado' ? 'active' : ''} 
                onClick={() => setCurrentFilter('cancelado')}
                style={{ fontSize: 12.5, padding: '5px 12px', whiteSpace: 'nowrap' }}
              >
                ❌ Cancelados ({counts.cancelado})
              </button>
              <button 
                className={currentFilter === 'todos' ? 'active' : ''} 
                onClick={() => setCurrentFilter('todos')}
                style={{ fontSize: 12.5, padding: '5px 12px', whiteSpace: 'nowrap' }}
              >
                Todos ({counts.todos})
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer', color: 'var(--text-dim)', userSelect: 'none' }}>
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
                  style={{ fontSize: 11, padding: '4px 8px' }}
                  onClick={handleRestablecerOcultos}
                  title="Volver a mostrar los pedidos ocultados individualmente"
                >
                  👁️ Mostrar {hiddenIds.size} {hiddenIds.size === 1 ? 'oculto' : 'ocultos'}
                </button>
              )}
            </div>
          </div>
          
          <div id="queueList">
            {visibles.length === 0 ? (
              <div className="empty">
                {searchQuery ? 'No se encontraron pedidos con ese criterio de búsqueda.' : 'No hay pedidos en este estado para la sucursal seleccionada.'}
              </div>
            ) : (
              visibles.map(p => (
                <Ticket key={p.id} pedido={p} onUpdateEstado={updateEstado} onUpdatePago={updatePago} onOcultar={handleOcultar} />
              ))
            )}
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

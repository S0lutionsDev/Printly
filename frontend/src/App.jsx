import { useState, useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { apiFetch, getTenantHost, getTenantSubdomain, getBrandName, isLandingHost } from './utils';
import HomePage from './components/HomePage';
import ClienteForm from './components/ClienteForm';
import ClienteConfirm from './components/ClienteConfirm';
import NegocioPanel from './components/NegocioPanel';
import Registro from './components/auth/Registro';
import Login from './components/auth/Login';
import VerificarEmail from './components/auth/VerificarEmail';
import ActivarCuenta from './components/auth/ActivarCuenta';
import PanelCliente from './components/PanelCliente';
import SeguimientoPedido, { playBellChime, dispararNotificacionPedido } from './components/SeguimientoPedido';
import './index.css';

const WATCH_TRACKING_KEY = 'printly_watch_tracking';
const NOTIFIED_KEY = 'printly_notified_tokens';

function AppContent() {
  const { user, isGuest, loading, logout, exitGuest } = useAuth();
  const baseBrand = getBrandName();
  const [tenantMeta, setTenantMeta] = useState(null);
  const [view, setView] = useState('Auth'); // Auth | Cliente | Negocio | MiPanel | Seguimiento
  const [authMode, setAuthMode] = useState('login'); // login | registro | verificar | activar
  const [pedidoConfirmado, setPedidoConfirmado] = useState(null);
  const [seguimientoToken, setSeguimientoToken] = useState(null);
  const [watchToken, setWatchToken] = useState(() => {
    try {
      return localStorage.getItem(WATCH_TRACKING_KEY) || null;
    } catch {
      return null;
    }
  });
  const [readyToast, setReadyToast] = useState(null); // { codigo, token }

  const brandName = tenantMeta?.nombre_negocio || baseBrand;
  const isStaff = Boolean(user && (user.rol === 'admin' || user.rol === 'operador'));

  useEffect(() => {
    let cancelado = false;
    apiFetch('/api/tenant/info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelado || !data) return;
        setTenantMeta(data);
        if (data.color_marca) {
          document.documentElement.style.setProperty('--stamp', data.color_marca);
          document.documentElement.style.setProperty('--stamp-dim', `${data.color_marca}28`);
        }
      })
      .catch(() => {});
    return () => {
      cancelado = true;
    };
  }, [view]);

  useEffect(() => {
    document.title = `${brandName} — Impresiones Online`;
  }, [brandName]);

  // Vigilancia global en segundo plano del último pedido para sonar tipo notificación sin estar en la pestaña de seguimiento
  useEffect(() => {
    if (!watchToken || view === 'Seguimiento' || isStaff) return;

    const yaNotificado = (tok) => {
      try {
        const list = JSON.parse(localStorage.getItem(NOTIFIED_KEY) || '[]');
        return Array.isArray(list) && list.includes(tok);
      } catch {
        return false;
      }
    };

    const marcarNotificado = (tok) => {
      try {
        const list = JSON.parse(localStorage.getItem(NOTIFIED_KEY) || '[]');
        const next = Array.isArray(list) ? [...new Set([...list, tok])].slice(-20) : [tok];
        localStorage.setItem(NOTIFIED_KEY, JSON.stringify(next));
      } catch {}
    };

    let cancelado = false;
    const checkEstado = async () => {
      if (yaNotificado(watchToken)) return;
      try {
        const res = await apiFetch(`/api/pedidos/seguimiento/${watchToken}`);
        if (!res.ok || cancelado) return;
        const data = await res.json();
        if (cancelado) return;
        if (data.estado === 'listo') {
          marcarNotificado(watchToken);
          playBellChime();
          dispararNotificacionPedido(data.codigo);
          setReadyToast({ codigo: data.codigo, token: watchToken });
          if (document.hidden) {
            document.title = `🔔 ¡Pedido #${data.codigo} listo! - ${brandName}`;
          }
        } else if (['entregado', 'cancelado', 'expirado'].includes(data.estado)) {
          try {
            localStorage.removeItem(WATCH_TRACKING_KEY);
          } catch {}
          setWatchToken(null);
        }
      } catch {
        // Ignorar errores transitorios de red en polling en segundo plano
      }
    };

    checkEstado();
    const timer = setInterval(checkEstado, 10000);
    return () => {
      cancelado = true;
      clearInterval(timer);
    };
  }, [watchToken, view, isStaff, brandName]);

  useEffect(() => {
    const handleLocationChange = () => {
      const urlPath = window.location.pathname;
      if (urlPath.startsWith('/verificar/')) {
        setView('Auth');
        setAuthMode('verificar');
      } else if (urlPath.startsWith('/activar/')) {
        setView('Auth');
        setAuthMode('activar');
      } else if (urlPath.startsWith('/seguimiento/')) {
        const token = urlPath.split('/')[2];
        if (token) {
          setSeguimientoToken(token);
          setView('Seguimiento');
        }
      } else if (urlPath === '/' || urlPath === '') {
        // BUG-12: El botón 'Atrás' del navegador vuelve a la vista inicial según sesión
        setPedidoConfirmado(null);
        setSeguimientoToken(null);
        if (user) {
          setView(user.rol === 'admin' || user.rol === 'operador' ? 'Negocio' : 'MiPanel');
        } else if (isGuest) {
          setView('Cliente');
        } else {
          setView('Auth');
          setAuthMode('login');
        }
      }
    };

    handleLocationChange();
    window.addEventListener('popstate', handleLocationChange);
    return () => window.removeEventListener('popstate', handleLocationChange);
  }, [user, isGuest]);

  useEffect(() => {
    if (loading) return;
    const urlPath = window.location.pathname;
    if (urlPath.startsWith('/verificar/') || urlPath.startsWith('/activar/') || urlPath.startsWith('/seguimiento/')) {
      return;
    }
    if (user) {
      setView(prev => {
        if (prev === 'Auth') {
          return user.rol === 'admin' || user.rol === 'operador' ? 'Negocio' : 'MiPanel';
        }
        return prev;
      });
    } else if (isGuest) {
      setView(prev => (prev === 'Auth' || prev === 'MiPanel' || prev === 'Negocio' ? 'Cliente' : prev));
    } else {
      setView('Auth');
    }
  }, [user, isGuest, loading]);

  const handleConfirm = (data) => {
    setPedidoConfirmado(data);
    if (data?.tracking_token) {
      try {
        localStorage.setItem(WATCH_TRACKING_KEY, data.tracking_token);
      } catch {}
      setWatchToken(data.tracking_token);
    }
  };

  const handleNewOrder = () => {
    setPedidoConfirmado(null);
    setSeguimientoToken(null);
    window.history.pushState({}, '', '/');
    setView('Cliente');
  };

  const navigateTo = (newView) => {
    if (newView === 'Cliente') {
      window.history.pushState({}, '', '/');
    }
    setView(newView);
  };

  if (loading) return <div style={{padding:40, textAlign:'center'}}>Cargando...</div>;

  return (
    <>
      <header>
        <div
          className="brand"
          onClick={() => {
            if (!user && !isGuest) navigateTo('Auth');
            else if (isStaff) navigateTo('Negocio');
            else navigateTo('Cliente');
          }}
          style={{ cursor: 'pointer' }}
        >
          {tenantMeta?.logo_url ? (
            <img
              src={tenantMeta.logo_url}
              alt={brandName}
              style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'cover', border: '1px solid rgba(255,255,255,0.2)' }}
            />
          ) : (
            <div className="mark">{brandName.slice(0, 2).toUpperCase()}</div>
          )}
          <div>
            <h1>{brandName}</h1>
            <span>{getTenantHost()} · {tenantMeta?.subdominio || getTenantSubdomain()}</span>
          </div>
        </div>
        <nav>
          {!user && !isGuest && (
            <button
              className={view === 'Auth' ? 'active' : ''}
              onClick={() => { setView('Auth'); setAuthMode('login'); }}
            >
              Acceso
            </button>
          )}

          {!user && isGuest && (
            <>
              <button
                className={view === 'Cliente' ? 'active' : ''}
                onClick={() => navigateTo('Cliente')}
              >
                Hacer pedido
              </button>
              <button
                onClick={() => {
                  exitGuest();
                  setAuthMode('login');
                  navigateTo('Auth');
                }}
              >
                Iniciar sesión
              </button>
            </>
          )}

          {user && !isStaff && (
            <>
              <button
                className={view === 'Cliente' ? 'active' : ''}
                onClick={() => navigateTo('Cliente')}
              >
                Hacer pedido
              </button>
              <button
                className={view === 'MiPanel' ? 'active' : ''}
                onClick={() => navigateTo('MiPanel')}
              >
                Mis pedidos
              </button>
              <button
                onClick={() => {
                  logout();
                  setAuthMode('login');
                  setView('Auth');
                }}
              >
                Salir
              </button>
            </>
          )}

          {isStaff && (
            <>
              <button
                className={view === 'Negocio' ? 'active' : ''}
                onClick={() => navigateTo('Negocio')}
              >
                Admin
              </button>
              <button
                className={view === 'Cliente' ? 'active' : ''}
                onClick={() => navigateTo('Cliente')}
              >
                Hacer pedido
              </button>
              <button
                onClick={() => {
                  logout();
                  setAuthMode('login');
                  setView('Auth');
                }}
              >
                Salir
              </button>
            </>
          )}
        </nav>
      </header>

      <main>
        {view === 'Cliente' && (
          <section id="viewCliente" className="view active">
            {!pedidoConfirmado ? (
              <ClienteForm onConfirm={handleConfirm} />
            ) : (
              <ClienteConfirm 
                pedidoData={pedidoConfirmado} 
                onNew={handleNewOrder}
                onVerSeguimiento={(token) => {
                  setSeguimientoToken(token);
                  window.history.pushState({}, '', `/seguimiento/${token}`);
                  setView('Seguimiento');
                }}
              />
            )}
          </section>
        )}

        {view === 'Seguimiento' && (
          <section id="viewSeguimiento" className="view active">
            <SeguimientoPedido token={seguimientoToken} onVolver={handleNewOrder} />
          </section>
        )}

        {view === 'Auth' && (
          <section className="view active">
            {authMode === 'login' && (
              <Login
                brandName={brandName}
                onSwitchRegistro={() => setAuthMode('registro')}
                onEnterGuest={() => navigateTo('Cliente')}
                onLoginSuccess={(loggedUser) => {
                  const rol = loggedUser?.rol;
                  setView(rol === 'admin' || rol === 'operador' ? 'Negocio' : 'MiPanel');
                }}
              />
            )}
            {authMode === 'registro' && (
              <Registro
                brandName={brandName}
                onSwitchLogin={() => setAuthMode('login')}
                onEnterGuest={() => navigateTo('Cliente')}
              />
            )}
            {authMode === 'verificar' && (
              <VerificarEmail 
                token={window.location.pathname.split('/')[2]} 
                onGoToLogin={()=>{
                  window.history.replaceState({}, '', '/');
                  setAuthMode('login');
                }}
              />
            )}
            {authMode === 'activar' && (
              <ActivarCuenta 
                token={window.location.pathname.split('/')[2]} 
                onGoToLogin={()=>{
                  window.history.replaceState({}, '', '/');
                  setAuthMode('login');
                }}
              />
            )}
          </section>
        )}

        {view === 'MiPanel' && user && (
          <section className="view active">
            <PanelCliente />
          </section>
        )}

        {view === 'Negocio' && <NegocioPanel />}
      </main>

      {readyToast && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            right: 18,
            bottom: 18,
            zIndex: 9999,
            maxWidth: 340,
            background: '#fff',
            border: '1px solid #5FB0C9',
            borderRadius: 14,
            padding: '14px 16px',
            boxShadow: '0 12px 32px rgba(42, 47, 99, 0.18)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  background: '#E3F6F5',
                  color: '#2A2F63',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 17,
                  flexShrink: 0
                }}
              >
                🔔
              </span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#2A2F63' }}>
                  ¡Tu pedido está listo!
                </div>
                <div style={{ fontSize: 12.5, color: '#3E6D9C' }}>
                  Código #{readyToast.codigo} disponible para retirar.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReadyToast(null)}
              aria-label="Cerrar notificación"
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: 15, padding: 2 }}
            >
              ✕
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              style={{ fontSize: 12, padding: '5px 10px' }}
              onClick={() => setReadyToast(null)}
            >
              Cerrar
            </button>
            <button
              type="button"
              className="btn primary"
              style={{ fontSize: 12, padding: '5px 12px' }}
              onClick={() => {
                const tok = readyToast.token;
                setReadyToast(null);
                setSeguimientoToken(tok);
                window.history.pushState({}, '', `/seguimiento/${tok}`);
                setView('Seguimiento');
              }}
            >
              Ver seguimiento
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function App() {
  if (isLandingHost()) {
    return <HomePage />;
  }
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}

export default App;

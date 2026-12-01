import { useEffect, useState } from 'react';
import { apiFetch } from '../../utils';

function VerificarEmail({ token, onGoToLogin }) {
  const [status, setStatus] = useState('verificando'); // verificando | ok | error
  const [msg, setMsg] = useState('');

  useEffect(() => {
    async function doVerify() {
      if (!token) {
        setStatus('error');
        setMsg('Token de verificación no proporcionado.');
        return;
      }
      try {
        // BUG-03: Usar apiFetch con ruta relativa dinámica y POST
        const res = await apiFetch(`/api/auth/verificar/${token}`, {
          method: 'POST'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const errMsg = typeof data.detail === 'string' ? data.detail : 'Error al verificar la cuenta';
          throw new Error(errMsg);
        }
        setStatus('ok');
        setMsg(data.message || 'Tu email ha sido verificado con éxito.');
      } catch (err) {
        setStatus('error');
        setMsg(err.message);
      }
    }
    doVerify();
  }, [token]);

  return (
    <div className="form-card" style={{ maxWidth: 400, margin: '40px auto', textAlign: 'center' }}>
      <h2 style={{ marginTop: 0 }}>Verificación de cuenta</h2>
      <div style={{ margin: '20px 0', fontSize: 32 }}>
        {status === 'verificando' && '⏳'}
        {status === 'ok' && '✅'}
        {status === 'error' && '❌'}
      </div>
      <p style={{ fontSize: 14, color: status === 'error' ? 'var(--stamp, #d32f2f)' : 'var(--text-dim)', lineHeight: 1.5 }}>
        {status === 'verificando' && 'Validando token de seguridad...'}
        {status === 'ok' && msg}
        {status === 'error' && msg}
      </p>
      {status !== 'verificando' && (
        <button className="btn primary" onClick={onGoToLogin} style={{ marginTop: 12 }}>
          Ir a iniciar sesión
        </button>
      )}
    </div>
  );
}

export default VerificarEmail;

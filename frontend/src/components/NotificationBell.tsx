import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { fetchAlerts } from '../api/alerts';
import { useAuth } from '../context/AuthContext';

function claveVisto(usuarioId?: number): string {
  return `alertas-vistas-desde:${usuarioId ?? 'anon'}`;
}

// La primera vez (sin nada guardado todavía) hay que persistir el "ahora" calculado, no
// solo devolverlo: si no se guarda, cada recarga de página (antes de la primera visita
// real a Alertas) recalcula un "ahora" nuevo y pierde cualquier alerta generada desde el
// login hasta esa recarga.
function obtenerOInicializarDesde(clave: string): string {
  try {
    const guardado = localStorage.getItem(clave);
    if (guardado) return guardado;
    const ahora = new Date().toISOString();
    localStorage.setItem(clave, ahora);
    return ahora;
  } catch {
    return new Date().toISOString();
  }
}

// El contador de la campana es independiente del estado PENDIENTE/LEIDA de cada alerta
// (que se marca a mano una por una en la sección Alertas): acá se cuentan las alertas
// generadas después de la última vez que el usuario entró a esa sección — sube de a una
// por cada alerta nueva y vuelve a 0 apenas visita "Alertas", como una notificación típica.
export function NotificationBell() {
  const { usuario } = useAuth();
  const location = useLocation();
  const clave = claveVisto(usuario?.id);

  const [desde, setDesde] = useState<string>(() => obtenerOInicializarDesde(clave));

  useEffect(() => {
    if (location.pathname !== '/alertas') return;
    const ahora = new Date().toISOString();
    setDesde(ahora);
    try {
      localStorage.setItem(clave, ahora);
    } catch {
      /* localStorage no disponible (modo privado, cuota excedida, etc.); se ignora */
    }
  }, [location.pathname, clave]);

  const { data: nuevas = [] } = useQuery({
    queryKey: ['alertas-nuevas', clave, desde],
    queryFn: () => fetchAlerts({ fechaDesde: desde }),
    enabled: !!usuario,
    refetchInterval: 30000,
  });

  const cantidad = nuevas.length;

  return (
    <Link
      to="/alertas"
      aria-label={cantidad > 0 ? `${cantidad} alerta(s) nueva(s)` : 'Alertas'}
      style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}
    >
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 4a4.5 4.5 0 0 0-4.5 4.5c0 5-2 6-2 6.5h13c0-.5-2-1.5-2-6.5A4.5 4.5 0 0 0 12 4Z" />
        <path d="M10.3 18.5a1.8 1.8 0 0 0 3.4 0" />
      </svg>
      {cantidad > 0 && (
        <span
          style={{
            position: 'absolute', top: -4, right: -6, minWidth: 16, height: 16, padding: '0 4px',
            borderRadius: 999, background: 'var(--color-critical)', color: '#fff', fontSize: 10, fontWeight: 700,
            display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
          }}
        >
          {cantidad > 99 ? '99+' : cantidad}
        </span>
      )}
    </Link>
  );
}

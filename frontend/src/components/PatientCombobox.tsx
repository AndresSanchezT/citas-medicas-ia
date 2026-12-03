import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchPatients, type Patient } from '../api/patients';
import * as ui from './ui';

interface PatientComboboxProps {
  onChange: (patientId: number) => void;
}

// Con miles de pacientes, un <select> con todos cargados de una vez era impráctico (había
// que scrollear uno por uno para encontrar a alguien). Esto busca en el backend por nombre
// o DNI a medida que se escribe — el mismo filtro que ya usa la búsqueda de Pacientes —
// en vez de traer la lista completa.
export function PatientCombobox({ onChange }: PatientComboboxProps) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [abierto, setAbierto] = useState(false);
  const contenedorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const { data: resultados = [], isFetching } = useQuery({
    queryKey: ['patients-busqueda', debouncedQuery],
    queryFn: () => fetchPatients(debouncedQuery, 1, 20).then((r) => r.data),
    enabled: debouncedQuery.length >= 2,
  });

  useEffect(() => {
    function alHacerClicFuera(e: MouseEvent) {
      if (contenedorRef.current && !contenedorRef.current.contains(e.target as Node)) {
        setAbierto(false);
      }
    }
    document.addEventListener('mousedown', alHacerClicFuera);
    return () => document.removeEventListener('mousedown', alHacerClicFuera);
  }, []);

  function elegir(p: Patient) {
    setQuery(`${p.nombres} ${p.apellidos}`);
    setAbierto(false);
    onChange(p.id);
  }

  const mostrarPanel = abierto && debouncedQuery.length >= 2;

  return (
    <div ref={contenedorRef} style={{ position: 'relative', marginBottom: 12 }}>
      <input
        type="text"
        value={query}
        placeholder="Escribe un nombre o DNI..."
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => setAbierto(true)}
        style={{ ...ui.input, marginBottom: 0 }}
        autoComplete="off"
      />
      {mostrarPanel && (
        <div
          style={{
            position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20, marginTop: 2,
            background: 'var(--surface)', border: '1px solid var(--border-strong)',
            borderRadius: 'var(--radius-sm)', boxShadow: 'var(--shadow-sm)',
            maxHeight: 230, overflowY: 'auto',
          }}
        >
          {isFetching && (
            <div style={{ padding: '0.55rem 0.75rem', fontSize: 13, color: 'var(--text-muted)' }}>Buscando...</div>
          )}
          {!isFetching && resultados.length === 0 && (
            <div style={{ padding: '0.55rem 0.75rem', fontSize: 13, color: 'var(--text-muted)' }}>
              Sin resultados para "{debouncedQuery}".
            </div>
          )}
          {!isFetching &&
            resultados.map((p) => (
              <button
                type="button"
                key={p.id}
                onClick={() => elegir(p)}
                style={{
                  display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none',
                  borderBottom: '1px solid var(--border)', cursor: 'pointer', padding: '0.5rem 0.75rem', fontSize: 13.5,
                  color: 'var(--text)',
                }}
              >
                <div style={{ fontWeight: 600 }}>{p.nombres} {p.apellidos}</div>
                <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>{p.tipoDocumento}: {p.documentoIdentidad}</div>
              </button>
            ))}
        </div>
      )}
      {abierto && query.length > 0 && query.length < 2 && (
        <small style={{ color: 'var(--text-muted)' }}>Escribe al menos 2 caracteres para buscar.</small>
      )}
    </div>
  );
}

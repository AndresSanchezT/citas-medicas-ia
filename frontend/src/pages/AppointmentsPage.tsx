import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { createAppointment, fetchAppointmentEstadoCounts, fetchAppointments, type Appointment } from '../api/appointments';
import { fetchDoctors } from '../api/doctors';
import { fetchSpecialties } from '../api/specialties';
import { fetchSlots } from '../api/schedules';
import { AlertaModal } from '../components/AlertaModal';
import { Modal } from '../components/Modal';
import { PatientCombobox } from '../components/PatientCombobox';
import { TriageModal } from '../components/TriageModal';
import { ReagendarModal } from '../components/ReagendarModal';
import { ResultadoPoliticaModal } from '../components/ResultadoPoliticaModal';
import { SlotCalendarPicker } from '../components/SlotCalendarPicker';
import { AppointmentActions, ESTADO_LABEL } from '../components/AppointmentActions';
import { useAppointmentMutations } from '../hooks/useAppointmentMutations';
import { useAuth } from '../context/AuthContext';
import * as ui from '../components/ui';

// Fecha local (no UTC): a diferencia de `new Date().toISOString()`, esto no salta al día
// siguiente cuando ya es de noche en un huso horario detrás de UTC (ej. Perú, UTC-5).
function hoyISO(): string {
  const hoy = new Date();
  const mes = String(hoy.getMonth() + 1).padStart(2, '0');
  const dia = String(hoy.getDate()).padStart(2, '0');
  return `${hoy.getFullYear()}-${mes}-${dia}`;
}

interface NewAppointmentForm {
  patientId: number;
  doctorId: number;
  slotId: number;
  motivoConsulta?: string;
  pagado?: boolean;
  monto?: string;
}

export function AppointmentsPage() {
  const queryClient = useQueryClient();
  const { usuario } = useAuth();
  const [filtroEstado, setFiltroEstado] = useState('');
  const [filtroDoctor, setFiltroDoctor] = useState('');
  const [filtroEspecialidad, setFiltroEspecialidad] = useState('');
  // Por defecto se filtra al día de hoy (todas las citas, cualquier estado): es lo que
  // recepción necesita ver primero al entrar. El filtro de fechas permite navegar a
  // otros días; "Limpiar filtros" lo deja en blanco para ver todas las fechas.
  const [filtroFechaDesde, setFiltroFechaDesde] = useState(hoyISO());
  const [filtroFechaHasta, setFiltroFechaHasta] = useState(hoyISO());
  const [page, setPage] = useState(1);
  const pageSize = 10;
  const [showForm, setShowForm] = useState(false);
  const [nuevaCitaEspecialidadId, setNuevaCitaEspecialidadId] = useState('');
  const [selectedDoctorId, setSelectedDoctorId] = useState<number | null>(null);
  const [triageAppointment, setTriageAppointment] = useState<Appointment | null>(null);
  const [reagendarAppointment, setReagendarAppointment] = useState<Appointment | null>(null);

  const { data: appointmentsResponse, isLoading } = useQuery({
    queryKey: ['appointments', filtroEstado, filtroDoctor, filtroEspecialidad, filtroFechaDesde, filtroFechaHasta, page],
    queryFn: () =>
      fetchAppointments({
        estado: filtroEstado || undefined,
        doctorId: filtroDoctor ? Number(filtroDoctor) : undefined,
        specialtyId: filtroEspecialidad ? Number(filtroEspecialidad) : undefined,
        fechaDesde: filtroFechaDesde || undefined,
        fechaHasta: filtroFechaHasta || undefined,
        page,
        pageSize,
      }),
    placeholderData: (previous) => previous,
  });
  const appointments = appointmentsResponse?.data ?? [];
  const total = appointmentsResponse?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // Conteos para los cuadros de métricas: el total real de cada estado en todo el
  // sistema, sin importar los filtros de la tabla (fecha, médico, especialidad, página).
  const { data: estadoCounts = {} } = useQuery({
    queryKey: ['appointments-estado-counts'],
    queryFn: fetchAppointmentEstadoCounts,
  });

  // Cualquier cambio de filtro invalida la página actual: siempre se vuelve a la primera.
  function actualizarFiltro(setter: (value: string) => void) {
    return (value: string) => {
      setter(value);
      setPage(1);
    };
  }

  const { data: doctors = [] } = useQuery({ queryKey: ['doctors'], queryFn: () => fetchDoctors(), select: (r) => r.data });
  const { data: specialties = [] } = useQuery({ queryKey: ['specialties'], queryFn: fetchSpecialties });
  const { data: availableSlots = [] } = useQuery({
    queryKey: ['available-slots', selectedDoctorId],
    queryFn: () => fetchSlots(selectedDoctorId!),
    enabled: !!selectedDoctorId,
  });

  const { register, handleSubmit, reset, watch, setValue } = useForm<NewAppointmentForm>();
  const watchedDoctorId = watch('doctorId');
  const watchedPagado = watch('pagado');
  const watchedSlotId = watch('slotId');

  // Precio de consulta de la especialidad elegida: se usa para autocompletar el monto
  // pagado apenas se marca la casilla (el usuario todavía puede editarlo a mano).
  const precioEspecialidadSeleccionada = nuevaCitaEspecialidadId
    ? specialties.find((s) => s.id === Number(nuevaCitaEspecialidadId))?.precioConsulta ?? null
    : null;

  const appointmentActions = useAppointmentMutations(['appointments']);
  const createMutation = useMutation({
    mutationFn: createAppointment,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['appointments'] });
      queryClient.invalidateQueries({ queryKey: ['appointments-estado-counts'] });
      queryClient.invalidateQueries({ queryKey: ['available-slots'] });
      closeForm();
    },
  });

  function openCreate() {
    reset({ patientId: undefined, doctorId: undefined, slotId: undefined, motivoConsulta: '', pagado: false, monto: '' });
    setNuevaCitaEspecialidadId('');
    setSelectedDoctorId(null);
    setShowForm(true);
  }
  function closeForm() {
    setShowForm(false);
  }

  function handleNuevaCitaEspecialidadChange(value: string) {
    setNuevaCitaEspecialidadId(value);
    // El médico (y el cupo elegido) quedan obsoletos si cambia la especialidad.
    setValue('doctorId', '' as unknown as number);
    setValue('slotId', '' as unknown as number);
    setSelectedDoctorId(null);
    if (watch('pagado')) {
      const precio = specialties.find((s) => s.id === Number(value))?.precioConsulta;
      setValue('monto', precio != null ? String(precio) : '');
    }
  }

  const doctoresPorEspecialidad = nuevaCitaEspecialidadId
    ? doctors.filter((d) => d.specialtyId === Number(nuevaCitaEspecialidadId))
    : doctors;
  const disponibles = availableSlots.filter((s) => s.estado === 'DISPONIBLE');

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <h1>Citas</h1>
        <button style={ui.primaryButton} onClick={openCreate}>
          + Nueva cita
        </button>
      </div>

      <div style={{ display: 'flex', gap: 12, marginBottom: '1rem', flexWrap: 'wrap' }}>
        {[
          { label: 'Pendientes', estado: 'PENDIENTE' as const, color: 'var(--color-warning)' },
          { label: 'En check-in', estado: 'CONFIRMADA' as const, color: 'var(--color-primary-dark)' },
          { label: 'Completadas', estado: 'COMPLETADA' as const, color: 'var(--color-good)' },
          { label: 'Reprogramadas', estado: 'REPROGRAMADA' as const, color: 'var(--color-primary-dark)' },
        ].map((m) => (
          <div key={m.estado} style={{ ...ui.card, padding: '0.9rem 1.25rem', flex: '1 1 160px', minWidth: 160 }}>
            <div style={{ fontSize: 26, fontWeight: 700, color: m.color, lineHeight: 1.2 }}>{estadoCounts[m.estado] ?? 0}</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>{m.label}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 12, marginBottom: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <select value={filtroEstado} onChange={(e) => actualizarFiltro(setFiltroEstado)(e.target.value)} style={{ ...ui.input, marginBottom: 0, width: 200 }}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADO_LABEL).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <select value={filtroEspecialidad} onChange={(e) => actualizarFiltro(setFiltroEspecialidad)(e.target.value)} style={{ ...ui.input, marginBottom: 0, width: 200 }}>
          <option value="">Todas las especialidades</option>
          {specialties.map((s) => (
            <option key={s.id} value={s.id}>{s.nombre}</option>
          ))}
        </select>
        <select value={filtroDoctor} onChange={(e) => actualizarFiltro(setFiltroDoctor)(e.target.value)} style={{ ...ui.input, marginBottom: 0, width: 200 }}>
          <option value="">Todos los médicos</option>
          {doctors.map((d) => (
            <option key={d.id} value={d.id}>{d.nombres} {d.apellidos}</option>
          ))}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          Desde
          <input
            type="date"
            value={filtroFechaDesde}
            onChange={(e) => actualizarFiltro(setFiltroFechaDesde)(e.target.value)}
            style={{ ...ui.input, marginBottom: 0, width: 160 }}
          />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          Hasta
          <input
            type="date"
            value={filtroFechaHasta}
            onChange={(e) => actualizarFiltro(setFiltroFechaHasta)(e.target.value)}
            style={{ ...ui.input, marginBottom: 0, width: 160 }}
          />
        </label>
        {(filtroEstado || filtroDoctor || filtroEspecialidad || filtroFechaDesde || filtroFechaHasta) && (
          <button
            style={ui.secondaryButton}
            onClick={() => {
              setFiltroEstado('');
              setFiltroDoctor('');
              setFiltroEspecialidad('');
              setFiltroFechaDesde('');
              setFiltroFechaHasta('');
              setPage(1);
            }}
          >
            Limpiar filtros
          </button>
        )}
      </div>

      <div style={ui.card}>
        <table style={ui.table}>
          <thead>
            <tr>
              <th style={ui.th}>Paciente</th>
              <th style={ui.th}>Médico</th>
              <th style={ui.th}>Especialidad</th>
              <th style={ui.th}>Fecha</th>
              <th style={ui.th}>Hora</th>
              <th style={ui.th}>Estado</th>
              <th style={ui.th}>Pago</th>
              <th style={ui.th}>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr><td style={ui.td} colSpan={8}>Cargando...</td></tr>
            )}
            {!isLoading && appointments.length === 0 && (
              <tr><td style={ui.td} colSpan={8}>Sin citas registradas.</td></tr>
            )}
            {appointments.map((a) => (
              <tr key={a.id}>
                <td style={ui.td}>{a.patient?.nombres} {a.patient?.apellidos}</td>
                <td style={ui.td}>{a.doctor?.nombres} {a.doctor?.apellidos}</td>
                <td style={ui.td}>{a.doctor?.specialty?.nombre ?? '—'}</td>
                <td style={ui.td}>{a.fecha.split('T')[0]}</td>
                <td style={ui.td}>{a.horaInicio}</td>
                <td style={ui.td}><span style={ui.badgeColor(a.estado)}>{ESTADO_LABEL[a.estado]}</span></td>
                <td style={ui.td}>
                  <span style={ui.badgeColor(a.pagado ? 'PAGADO' : 'DEBE')}>
                    {a.pagado ? `Pagado${a.monto ? ` S/ ${a.monto}` : ''}` : 'Debe'}
                  </span>
                </td>
                <td style={ui.td}>
                  <AppointmentActions
                    appointment={a}
                    rol={usuario!.rol}
                    onTriage={setTriageAppointment}
                    onReschedule={setReagendarAppointment}
                    {...appointmentActions}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {total > 0 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
          <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            {total} cita{total === 1 ? '' : 's'} — página {page} de {totalPages}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              style={ui.secondaryButton}
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              ← Anterior
            </button>
            <button
              style={ui.secondaryButton}
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Siguiente →
            </button>
          </div>
        </div>
      )}

      {showForm && (
        <Modal title="Nueva cita" onClose={closeForm}>
          <form onSubmit={handleSubmit((values) => createMutation.mutate({
            ...values,
            patientId: Number(values.patientId),
            doctorId: Number(values.doctorId),
            slotId: Number(values.slotId),
            monto: values.pagado && values.monto ? Number(values.monto) : undefined,
          }))}>
            <label>Paciente</label>
            <input type="hidden" {...register('patientId', { required: true })} />
            <PatientCombobox onChange={(id) => setValue('patientId', id, { shouldValidate: true })} />

            <label>Especialidad</label>
            <select
              value={nuevaCitaEspecialidadId}
              onChange={(e) => handleNuevaCitaEspecialidadChange(e.target.value)}
              style={ui.input}
            >
              <option value="">Todas las especialidades</option>
              {specialties.map((s) => (
                <option key={s.id} value={s.id}>{s.nombre}</option>
              ))}
            </select>

            <label>Médico</label>
            <select
              {...register('doctorId', { required: true, onChange: (e) => setSelectedDoctorId(Number(e.target.value)) })}
              style={ui.input}
              defaultValue=""
            >
              <option value="" disabled>
                {nuevaCitaEspecialidadId && doctoresPorEspecialidad.length === 0
                  ? 'Sin médicos en esta especialidad'
                  : 'Seleccionar...'}
              </option>
              {doctoresPorEspecialidad.map((d) => (
                <option key={d.id} value={d.id}>{d.nombres} {d.apellidos} ({d.specialty?.nombre})</option>
              ))}
            </select>

            <label>Fecha y hora del cupo</label>
            <input type="hidden" {...register('slotId', { required: true })} />
            {watchedDoctorId ? (
              <SlotCalendarPicker
                slots={disponibles}
                value={watchedSlotId || null}
                onChange={(id) => setValue('slotId', id, { shouldValidate: true })}
              />
            ) : (
              <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 12 }}>Selecciona un médico primero.</p>
            )}

            <label>Motivo de consulta</label>
            <input {...register('motivoConsulta')} placeholder="Ej. Dolor de cabeza, control rutinario..." style={ui.input} />

            <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: watchedPagado ? 4 : 12 }}>
              <input
                type="checkbox"
                {...register('pagado', {
                  onChange: (e) => {
                    if (e.target.checked) {
                      setValue('monto', precioEspecialidadSeleccionada != null ? String(precioEspecialidadSeleccionada) : '');
                    }
                  },
                })}
                style={{ width: 'auto', marginBottom: 0 }}
              />
              El paciente ya pagó la cita
            </label>
            {watchedPagado && (
              <>
                <label>Monto pagado (S/)</label>
                <input
                  type="number"
                  readOnly
                  placeholder="Selecciona una especialidad con precio definido"
                  {...register('monto')}
                  style={{ ...ui.input, background: 'var(--surface-sunken)', color: 'var(--text-secondary)', cursor: 'not-allowed' }}
                />
                {precioEspecialidadSeleccionada != null ? (
                  <small style={{ color: 'var(--text-muted)', display: 'block', marginTop: -8, marginBottom: 8 }}>
                    Monto automático: precio de consulta de {specialties.find((s) => s.id === Number(nuevaCitaEspecialidadId))?.nombre} (S/ {precioEspecialidadSeleccionada}). No se puede editar manualmente.
                  </small>
                ) : (
                  <small style={{ color: 'var(--color-critical)', display: 'block', marginTop: -8, marginBottom: 8 }}>
                    Esta especialidad no tiene un precio de consulta definido. Configúralo en "Especialidades" para poder registrar el pago.
                  </small>
                )}
                <small style={{ color: 'var(--text-muted)', display: 'block', marginBottom: 12 }}>
                  Política: la primera vez que se reprograma o cancela esta cita, el pago queda a salvo; una segunda cancelación lo pierde.
                </small>
              </>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" style={{ ...ui.secondaryButton, flex: 1 }} onClick={closeForm}>
                Cancelar
              </button>
              <button type="submit" disabled={createMutation.isPending} style={{ ...ui.primaryButton, flex: 1 }}>
                Confirmar cita
              </button>
            </div>
          </form>
        </Modal>
      )}

      {triageAppointment && (
        <TriageModal appointment={triageAppointment} onClose={() => setTriageAppointment(null)} />
      )}

      {reagendarAppointment && (
        <ReagendarModal appointment={reagendarAppointment} onClose={() => setReagendarAppointment(null)} />
      )}

      {appointmentActions.resultadoPolitica && (
        <ResultadoPoliticaModal
          appointment={appointmentActions.resultadoPolitica}
          onClose={appointmentActions.limpiarResultadoPolitica}
        />
      )}

      {appointmentActions.accionError && (
        <AlertaModal
          titulo="Acción no permitida"
          mensaje={appointmentActions.accionError}
          onClose={appointmentActions.limpiarAccionError}
        />
      )}
    </div>
  );
}

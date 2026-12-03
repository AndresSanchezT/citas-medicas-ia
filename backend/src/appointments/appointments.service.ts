import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Role } from '../../generated/prisma/enums';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { EmailService } from '../common/email.service';
import { citaConfirmadaHtml } from '../common/email-templates';
import { PrismaService } from '../prisma/prisma.service';
import { CompleteAppointmentDto } from './dto/complete-appointment.dto';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { CreateTriageDto } from './dto/create-triage.dto';
import { RescheduleAppointmentDto } from './dto/reschedule-appointment.dto';
import { StartConsultationDto } from './dto/start-consultation.dto';
import { UpdatePagoDto } from './dto/update-pago.dto';

// Un médico solo puede cancelar o marcar no-asistió en sus propias citas; los demás
// roles (ADMIN, RECEPCIONISTA) gestionan la agenda de cualquier médico.
function verificarPropiaCita(
  appointment: { doctorId: number },
  user: AuthenticatedUser,
) {
  if (user.rol === Role.MEDICO && appointment.doctorId !== user.doctorId) {
    throw new ForbiddenException('Solo puedes gestionar tus propias citas');
  }
}

// La clínica opera en hora de Perú (America/Lima, UTC-5 todo el año, sin horario de
// verano), pero el servidor puede estar corriendo en cualquier huso horario — en un
// droplet el sistema operativo casi siempre viene en UTC por defecto. `new Date().getHours()`
// / `getMinutes()` leen el reloj DEL SERVIDOR, no el de Perú: en desarrollo local coincidía
// por casualidad (el Windows del equipo estaba en hora de Lima), pero en producción no, y
// eso hacía que a las 2:30pm (hora Perú) el servidor —pensando que eran las 19:30 UTC—
// rechazara una cita de las 3:00pm como si ya hubiera pasado. Por eso acá se pide la hora
// explícitamente en el huso de Perú con Intl.DateTimeFormat, que no depende de cómo esté
// configurado el reloj del sistema operativo.
function ahoraEnPeru(): { fecha: string; hora: string } {
  const formateador = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const partes = formateador.formatToParts(new Date());
  const valor = (tipo: string) => partes.find((p) => p.type === tipo)!.value;
  return {
    fecha: `${valor('year')}-${valor('month')}-${valor('day')}`,
    hora: `${valor('hour')}:${valor('minute')}`,
  };
}

// El calendario del frontend ya oculta los cupos de días anteriores a hoy (y los de hoy
// cuya hora ya pasó), pero esto es la validación real: sin ella, alguien podría
// agendar/reprogramar a un cupo pasado con una lista de cupos desactualizada en caché o
// llamando a la API directamente.
function esCupoPasado(fecha: Date, horaInicio: string): boolean {
  const { fecha: hoy, hora: horaActual } = ahoraEnPeru();
  // `fecha` es @db.Date: Prisma la devuelve como medianoche UTC, así que toISOString()
  // recupera el día calendario tal cual se guardó, sin desfase (no tiene componente de hora
  // que se mueva con el huso horario) — el desfase solo aparecía al calcular "hoy".
  const fechaSlot = fecha.toISOString().split('T')[0];
  if (fechaSlot !== hoy) return fechaSlot < hoy;
  return horaInicio < horaActual;
}

function franjaHorariaFrom(horaInicio: string): string {
  const hour = Number(horaInicio.split(':')[0]);
  return `${hour.toString().padStart(2, '0')}:00-${(hour + 1).toString().padStart(2, '0')}:00`;
}

// Se emite cuando un cupo vuelve a DISPONIBLE por una acción del personal (cancelación o
// no-asistencia) — en ambos casos hay que avisarle a quien esté primero en la lista de espera.
export interface AppointmentSlotFreedEvent {
  appointmentId: number;
  doctorId: number;
  slotId: number | null;
  fecha: Date;
  horaInicio: string;
}

export interface AppointmentNoShowEvent {
  appointmentId: number;
  patientId: number;
  doctorId: number;
  patientNombre: string;
  doctorNombre: string;
  especialidad: string;
  fecha: Date;
  horaInicio: string;
}

// Se emite en cada cancelación puntual (no solo cuando se detecta un patrón), para dejar
// registro inmediato de quién, cuándo y con qué médico — no depende de que se junte un
// umbral de inasistencias como la alerta de INASISTENCIA_FRECUENTE.
export interface AppointmentCancelledEvent {
  appointmentId: number;
  patientId: number;
  patientNombre: string;
  doctorId: number;
  doctorNombre: string;
  especialidad: string;
  fecha: Date;
  horaInicio: string;
}

// Se emite cuando el cron cierra solo una consulta EN_CURSO porque ya pasó su hora de fin
// programada y el médico nunca apretó "Completar" — para avisarle que esa cita quedó
// cerrada y puede pasar a la siguiente.
export interface AppointmentAutoCompletedEvent {
  appointmentId: number;
  doctorId: number;
  patientNombre: string;
  especialidad: string;
  fecha: Date;
  horaInicio: string;
  horaFin: string;
}

@Injectable()
export class AppointmentsService {
  private readonly logger = new Logger(AppointmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
    private readonly emailService: EmailService,
  ) {}

  async create(dto: CreateAppointmentDto) {
    const slot = await this.prisma.appointmentSlot.findUnique({
      where: { id: dto.slotId },
    });
    if (!slot) {
      throw new NotFoundException(`Cupo ${dto.slotId} no encontrado`);
    }
    if (slot.estado !== 'DISPONIBLE') {
      throw new BadRequestException(
        'El cupo seleccionado ya no está disponible',
      );
    }
    if (slot.doctorId !== dto.doctorId) {
      throw new BadRequestException(
        'El cupo no corresponde al médico indicado',
      );
    }
    if (esCupoPasado(slot.fecha, slot.horaInicio)) {
      throw new BadRequestException(
        'No se puede agendar una cita en una fecha u hora que ya pasó',
      );
    }

    const appointment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.appointment.create({
        data: {
          patientId: dto.patientId,
          doctorId: dto.doctorId,
          slotId: dto.slotId,
          fecha: slot.fecha,
          horaInicio: slot.horaInicio,
          horaFin: slot.horaFin,
          motivoConsulta: dto.motivoConsulta,
          notas: dto.notas,
          estado: 'PENDIENTE',
          pagado: dto.pagado ?? false,
          monto: dto.pagado ? dto.monto : undefined,
        },
      });
      await tx.appointmentSlot.update({
        where: { id: slot.id },
        data: { estado: 'RESERVADO' },
      });
      return created;
    });

    const [patient, doctor] = await Promise.all([
      this.prisma.patient.findUnique({ where: { id: dto.patientId } }),
      this.prisma.doctor.findUnique({
        where: { id: dto.doctorId },
        include: { specialty: true },
      }),
    ]);
    if (patient?.email && doctor) {
      const fecha = appointment.fecha.toISOString().split('T')[0];
      await this.emailService.send(
        patient.email,
        'Confirmación de tu cita — Clínica Amazonas',
        `Hola ${patient.nombres}, tu cita con ${doctor.nombres} ${doctor.apellidos} quedó agendada para el ${fecha} a las ${appointment.horaInicio}. ` +
          `${dto.motivoConsulta ? `Motivo: ${dto.motivoConsulta}. ` : ''}Si necesitas cancelarla o reprogramarla, comunícate con recepción. ` +
          'Importante: si faltas o cancelas esta cita, tienes un máximo de 24 horas desde ese momento para reprogramarla sin perder tu pago; ' +
          'pasado ese plazo (o si vuelve a ocurrir una segunda vez), el pago ya no se puede recuperar.',
        citaConfirmadaHtml({
          paciente: patient.nombres,
          medico: `${doctor.nombres} ${doctor.apellidos}`,
          especialidad: doctor.specialty.nombre,
          fecha,
          hora: appointment.horaInicio,
          motivo: dto.motivoConsulta,
          monto:
            appointment.pagado && appointment.monto != null
              ? Number(appointment.monto)
              : null,
        }),
      );
    }

    return appointment;
  }

  async findAll(filters: {
    doctorId?: number;
    patientId?: number;
    specialtyId?: number;
    fecha?: string;
    fechaDesde?: string;
    fechaHasta?: string;
    estado?: string;
    page?: number;
    pageSize?: number;
  }) {
    const fechaFiltro = filters.fecha
      ? { fecha: new Date(filters.fecha) }
      : filters.fechaDesde || filters.fechaHasta
        ? {
            fecha: {
              ...(filters.fechaDesde
                ? { gte: new Date(filters.fechaDesde) }
                : {}),
              ...(filters.fechaHasta
                ? { lte: new Date(filters.fechaHasta) }
                : {}),
            },
          }
        : {};

    const where = {
      ...(filters.doctorId ? { doctorId: filters.doctorId } : {}),
      ...(filters.patientId ? { patientId: filters.patientId } : {}),
      ...(filters.specialtyId
        ? { doctor: { specialtyId: filters.specialtyId } }
        : {}),
      ...fechaFiltro,
      ...(filters.estado ? { estado: filters.estado as any } : {}),
    };

    // pageSize por defecto alto: las pantallas que no paginan (Mi agenda del día,
    // historial de un paciente) siguen trayendo todo en una sola página.
    const page = filters.page && filters.page > 0 ? filters.page : 1;
    const pageSize =
      filters.pageSize && filters.pageSize > 0 ? filters.pageSize : 1000;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.appointment.findMany({
        where,
        include: {
          patient: true,
          doctor: { include: { specialty: true } },
          waitTimeHistory: true,
          triage: true,
        },
        orderBy: [{ fecha: 'asc' }, { horaInicio: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.appointment.count({ where }),
    ]);

    return { data, total, page, pageSize };
  }

  // Cuenta el total real por estado (no una página ni un rango de fechas) para los
  // cuadros de métricas de la pantalla de Citas.
  async countByEstado(doctorId?: number) {
    const counts = await this.prisma.appointment.groupBy({
      by: ['estado'],
      where: doctorId ? { doctorId } : {},
      _count: { _all: true },
    });
    const resultado: Record<string, number> = {};
    for (const c of counts) resultado[c.estado] = c._count._all;
    return resultado;
  }

  async findOne(id: number) {
    const appointment = await this.prisma.appointment.findUnique({
      where: { id },
      include: {
        patient: true,
        doctor: { include: { specialty: true } },
        triage: true,
      },
    });
    if (!appointment) {
      throw new NotFoundException(`Cita ${id} no encontrada`);
    }
    return appointment;
  }

  // Permite corregir el pago cuando se creó la cita sin marcar la casilla por error. No se
  // permite en citas ya canceladas/no-asistidas/reprogramadas porque esos estados ya
  // resolvieron el pago mediante resolverPoliticaFalla (reembolso/pérdida), y tocarlo acá
  // rompería esa resolución.
  async actualizarPago(id: number, dto: UpdatePagoDto) {
    const appointment = await this.findOne(id);
    if (
      ['CANCELADA', 'NO_ASISTIO', 'REPROGRAMADA'].includes(appointment.estado)
    ) {
      throw new BadRequestException(
        `No se puede modificar el pago de una cita en estado ${appointment.estado}`,
      );
    }
    return this.prisma.appointment.update({
      where: { id },
      data: {
        pagado: dto.pagado,
        monto: dto.pagado ? dto.monto : null,
      },
    });
  }

  async checkIn(id: number) {
    const appointment = await this.findOne(id);
    if (
      appointment.estado !== 'PENDIENTE' &&
      appointment.estado !== 'CONFIRMADA'
    ) {
      throw new BadRequestException(
        `No se puede hacer check-in de una cita en estado ${appointment.estado}`,
      );
    }
    // El check-in marca la llegada real del paciente, así que solo tiene sentido el día de
    // la cita — no antes (todavía no llega) ni después (ya se resolvió como no-asistió).
    const { fecha: hoy } = ahoraEnPeru();
    const fechaCita = appointment.fecha.toISOString().split('T')[0];
    if (fechaCita !== hoy) {
      const [anio, mes, dia] = fechaCita.split('-');
      throw new BadRequestException(
        `No se puede hacer check-in porque no es el día indicado. La cita está programada para el ${dia}/${mes}/${anio}.`,
      );
    }
    return this.prisma.appointment.update({
      where: { id },
      data: { horaLlegadaReal: new Date(), estado: 'CONFIRMADA' },
    });
  }

  async startConsultation(
    id: number,
    dto: StartConsultationDto = {},
    user: AuthenticatedUser,
  ) {
    const appointment = await this.findOne(id);
    verificarPropiaCita(appointment, user);
    if (!appointment.horaLlegadaReal) {
      throw new BadRequestException('El paciente aún no ha hecho check-in');
    }
    if (appointment.estado !== 'CONFIRMADA') {
      throw new BadRequestException(
        `No se puede iniciar la consulta desde el estado ${appointment.estado}`,
      );
    }
    // El médico puede asignar la hora real de inicio (ej. si empezó a atender unos
    // minutos antes/después de tocar el botón); si no la manda, se usa la hora actual.
    const horaAtencionInicioReal = dto.horaAtencionInicioReal
      ? new Date(dto.horaAtencionInicioReal)
      : new Date();
    return this.prisma.appointment.update({
      where: { id },
      data: { horaAtencionInicioReal, estado: 'EN_CURSO' },
    });
  }

  async complete(
    id: number,
    dto: CompleteAppointmentDto = {},
    user: AuthenticatedUser,
  ) {
    const appointment = await this.findOne(id);
    verificarPropiaCita(appointment, user);
    if (appointment.estado !== 'EN_CURSO') {
      throw new BadRequestException(
        `No se puede completar una cita en estado ${appointment.estado}`,
      );
    }
    if (!appointment.horaLlegadaReal || !appointment.horaAtencionInicioReal) {
      throw new BadRequestException(
        'Faltan los tiempos reales de llegada o inicio de atención',
      );
    }

    // El médico puede asignar la hora real de fin de la consulta; si no la manda, se usa
    // la hora actual (comportamiento anterior).
    const horaAtencionFinReal = dto.horaAtencionFinReal
      ? new Date(dto.horaAtencionFinReal)
      : new Date();
    const tiempoEsperaMinutosReal = Math.max(
      0,
      Math.round(
        (appointment.horaAtencionInicioReal.getTime() -
          appointment.horaLlegadaReal.getTime()) /
          60000,
      ),
    );

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.appointment.update({
        where: { id },
        data: { horaAtencionFinReal, estado: 'COMPLETADA' },
      });

      await tx.waitTimeHistory.create({
        data: {
          appointmentId: id,
          doctorId: appointment.doctorId,
          // .getUTCDay() (no .getDay()): las columnas @db.Date vuelven de Prisma como
          // medianoche UTC; usar el método local aquí desfasaría el día en zonas UTC-negativas.
          diaSemana: appointment.fecha.getUTCDay(),
          franjaHoraria: franjaHorariaFrom(appointment.horaInicio),
          tiempoEsperaMinutosReal,
          fechaRegistro: appointment.fecha,
        },
      });

      return updated;
    });
  }

  // Política "reprogramación única con plazo de 24h": se evalúa igual sea por cancelación
  // o por inasistencia, y aplica tanto a citas pagadas como no pagadas — toda cita tiene
  // derecho a una sola reprogramación de recuperación. Si todavía no había usado esa
  // oportunidad, esta falla la consume y se abre una ventana de 24h para reprogramar (ver
  // reschedule()); si está pagada, además el pago queda a salvo (reembolso). Si ya la había
  // usado (segunda falla, o el plazo anterior venció), ya no hay más ventana; si estaba
  // pagada, ahí sí se pierde el pago (en una no pagada no hay nada que perder).
  private resolverPoliticaFalla(appointment: {
    pagado: boolean;
    reprogramacionGratuitaUsada: boolean;
  }) {
    if (appointment.reprogramacionGratuitaUsada) {
      return {
        reembolso: appointment.pagado
          ? ('PERDIDO' as const)
          : ('NO_APLICA' as const),
        reprogramacionGratuitaUsada: true,
        plazoReprogramacionHasta: null as Date | null,
      };
    }
    return {
      reembolso: appointment.pagado
        ? ('REEMBOLSADO' as const)
        : ('NO_APLICA' as const),
      reprogramacionGratuitaUsada: true,
      plazoReprogramacionHasta: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
  }

  async cancel(id: number, user: AuthenticatedUser) {
    const appointment = await this.findOne(id);
    verificarPropiaCita(appointment, user);
    if (
      appointment.estado === 'COMPLETADA' ||
      appointment.estado === 'CANCELADA' ||
      appointment.estado === 'REPROGRAMADA'
    ) {
      throw new BadRequestException(
        `No se puede cancelar una cita en estado ${appointment.estado}`,
      );
    }

    const politica = this.resolverPoliticaFalla(appointment);

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.appointment.update({
        where: { id },
        data: { estado: 'CANCELADA', ...politica },
      });
      if (appointment.slotId) {
        await tx.appointmentSlot.update({
          where: { id: appointment.slotId },
          data: { estado: 'DISPONIBLE' },
        });
      }
      return result;
    });

    if (appointment.slotId) {
      this.eventEmitter.emit('appointment.slot_freed', {
        appointmentId: appointment.id,
        doctorId: appointment.doctorId,
        slotId: appointment.slotId,
        fecha: appointment.fecha,
        horaInicio: appointment.horaInicio,
      } satisfies AppointmentSlotFreedEvent);
    }

    this.eventEmitter.emit('appointment.cancelled', {
      appointmentId: appointment.id,
      patientId: appointment.patientId,
      patientNombre: `${appointment.patient.nombres} ${appointment.patient.apellidos}`,
      doctorId: appointment.doctorId,
      doctorNombre: `${appointment.doctor.nombres} ${appointment.doctor.apellidos}`,
      especialidad: appointment.doctor.specialty.nombre,
      fecha: appointment.fecha,
      horaInicio: appointment.horaInicio,
    } satisfies AppointmentCancelledEvent);

    return updated;
  }

  async markNoShow(id: number, user: AuthenticatedUser) {
    const appointment = await this.findOne(id);
    verificarPropiaCita(appointment, user);
    // Una vez que se hizo check-in (CONFIRMADA) el paciente ya llegó, así que "no-asistió"
    // deja de tener sentido — solo aplica mientras sigue PENDIENTE de check-in.
    if (appointment.estado !== 'PENDIENTE') {
      throw new BadRequestException(
        `No se puede marcar como no-asistió una cita en estado ${appointment.estado}`,
      );
    }
    // Solo tiene sentido declarar la inasistencia desde la fecha y hora programadas de la
    // cita en adelante — antes de eso el paciente todavía tiene tiempo de llegar.
    const { fecha: hoy, hora: horaActual } = ahoraEnPeru();
    const fechaCita = appointment.fecha.toISOString().split('T')[0];
    if (fechaCita !== hoy || horaActual < appointment.horaInicio) {
      const [anio, mes, dia] = fechaCita.split('-');
      throw new BadRequestException(
        `No se puede marcar como no-asistió antes de la fecha y hora programadas de la cita: ${dia}/${mes}/${anio} ${appointment.horaInicio}.`,
      );
    }

    const politica = this.resolverPoliticaFalla(appointment);

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.appointment.update({
        where: { id },
        data: { estado: 'NO_ASISTIO', ...politica },
      });
      if (appointment.slotId) {
        await tx.appointmentSlot.update({
          where: { id: appointment.slotId },
          data: { estado: 'DISPONIBLE' },
        });
      }
      return result;
    });

    this.eventEmitter.emit('appointment.no_show', {
      appointmentId: appointment.id,
      patientId: appointment.patientId,
      doctorId: appointment.doctorId,
      patientNombre: `${appointment.patient.nombres} ${appointment.patient.apellidos}`,
      doctorNombre: `${appointment.doctor.nombres} ${appointment.doctor.apellidos}`,
      especialidad: appointment.doctor.specialty.nombre,
      fecha: appointment.fecha,
      horaInicio: appointment.horaInicio,
    } satisfies AppointmentNoShowEvent);

    if (appointment.slotId) {
      this.eventEmitter.emit('appointment.slot_freed', {
        appointmentId: appointment.id,
        doctorId: appointment.doctorId,
        slotId: appointment.slotId,
        fecha: appointment.fecha,
        horaInicio: appointment.horaInicio,
      } satisfies AppointmentSlotFreedEvent);
    }

    return updated;
  }

  // Una cita ya cancelada/no-asistida solo puede "recuperarse" (reprogramarse de nuevo) si
  // la falla anterior le dejó el pago a salvo y todavía está dentro de su ventana de 24h.
  private tieneDerechoARecuperar(appointment: {
    estado: string;
    plazoReprogramacionHasta: Date | null;
  }): boolean {
    return (
      (appointment.estado === 'CANCELADA' ||
        appointment.estado === 'NO_ASISTIO') &&
      appointment.plazoReprogramacionHasta != null &&
      appointment.plazoReprogramacionHasta.getTime() >= Date.now()
    );
  }

  // Reagendar NUNCA muta la cita existente: la cancela (si corresponde) y crea una fila
  // nueva enlazada a ella, para que quede un historial de auditoría real de quién
  // reprogramó, cuándo y por qué. Dos casos:
  //  - Proactivo ("Derivar"): la cita todavía está Pendiente/Confirmada; es un movimiento
  //    administrativo (ej. el médico no va a estar disponible) y no consume la política.
  //  - De recuperación: la cita ya está Cancelada/No-asistió y el paciente todavía tiene
  //    su ventana de 24h vigente (ver resolverPoliticaFalla en cancel/markNoShow).
  async reschedule(
    id: number,
    dto: RescheduleAppointmentDto,
    user: AuthenticatedUser,
  ) {
    const appointment = await this.findOne(id);
    const esProactiva =
      appointment.estado === 'PENDIENTE' || appointment.estado === 'CONFIRMADA';
    const esRecuperacion =
      !esProactiva && this.tieneDerechoARecuperar(appointment);

    if (!esProactiva && !esRecuperacion) {
      if (
        appointment.estado === 'CANCELADA' ||
        appointment.estado === 'NO_ASISTIO'
      ) {
        throw new BadRequestException(
          appointment.reembolso === 'PERDIDO'
            ? 'Esta cita ya no tiene derecho a reprogramación: se perdió esa oportunidad.'
            : 'Esta cita ya no se puede reprogramar: ya se usó la única oportunidad, o el plazo de 24 horas venció.',
        );
      }
      throw new BadRequestException(
        `No se puede reagendar una cita en estado ${appointment.estado}`,
      );
    }

    const newSlot = await this.prisma.appointmentSlot.findUnique({
      where: { id: dto.newSlotId },
    });
    if (!newSlot) {
      throw new NotFoundException(`Cupo ${dto.newSlotId} no encontrado`);
    }
    if (newSlot.estado !== 'DISPONIBLE') {
      throw new BadRequestException(
        'El nuevo cupo seleccionado ya no está disponible',
      );
    }
    if (esCupoPasado(newSlot.fecha, newSlot.horaInicio)) {
      throw new BadRequestException(
        'No se puede reprogramar a una fecha u hora que ya pasó',
      );
    }

    const nuevaCita = await this.prisma.$transaction(async (tx) => {
      if (esProactiva) {
        // 1) Liberación inmediata: solo aplica acá — en la recuperación el cupo original
        //    ya se liberó cuando se canceló/faltó, y la cita ya quedó en estado terminal.
        if (appointment.slotId) {
          await tx.appointmentSlot.update({
            where: { id: appointment.slotId },
            data: { estado: 'DISPONIBLE' },
          });
        }
        // REPROGRAMADA (no CANCELADA): la cita no se canceló por sí sola, se movió a otro
        // horario/médico — dejarla como "Cancelada" confundía en la tabla de Citas.
        await tx.appointment.update({
          where: { id },
          data: { estado: 'REPROGRAMADA' },
        });
      } else if (esRecuperacion) {
        // Se consume el plazo: la cita original se queda en su estado real (Cancelada o
        // No asistió, para no falsear los reportes de inasistencias), pero ya no debe
        // volver a ofrecer "Reprogramar" — ni en la UI ni si alguien reintenta el mismo
        // llamado. No se toca `reembolso`: el pago sigue reflejando que se preservó.
        await tx.appointment.update({
          where: { id },
          data: { plazoReprogramacionHasta: null },
        });
      }

      // 2) Creación del nuevo registro: fila nueva con la fecha/hora elegida, en Pendiente.
      await tx.appointmentSlot.update({
        where: { id: newSlot.id },
        data: { estado: 'RESERVADO' },
      });
      return tx.appointment.create({
        data: {
          patientId: appointment.patientId,
          doctorId: newSlot.doctorId,
          slotId: newSlot.id,
          fecha: newSlot.fecha,
          horaInicio: newSlot.horaInicio,
          horaFin: newSlot.horaFin,
          motivoConsulta: appointment.motivoConsulta,
          estado: 'PENDIENTE',
          pagado: appointment.pagado,
          monto: appointment.monto,
          // La recuperación ya venía con reprogramacionGratuitaUsada=true (la puso el
          // cancel()/markNoShow() anterior); una derivación proactiva no cambia nada.
          reprogramacionGratuitaUsada: appointment.reprogramacionGratuitaUsada,
          // 3) Historial de auditoría: queda enlazada a la cita original, con quién y por qué.
          citaOrigenId: appointment.id,
          motivoReprogramacion: dto.motivo,
          reprogramadaPorUserId: user.userId,
        },
      });
    });

    if (esProactiva && appointment.slotId) {
      this.eventEmitter.emit('appointment.slot_freed', {
        appointmentId: appointment.id,
        doctorId: appointment.doctorId,
        slotId: appointment.slotId,
        fecha: appointment.fecha,
        horaInicio: appointment.horaInicio,
      } satisfies AppointmentSlotFreedEvent);
    }

    return this.findOne(nuevaCita.id);
  }

  // Si el paciente deja pasar las 24h sin reprogramar, pierde el derecho: el pago pasa de
  // "a salvo" a "perdido" automáticamente, sin que nadie tenga que intervenir a mano.
  @Cron(CronExpression.EVERY_HOUR)
  async handleVencimientoPlazoReprogramacion() {
    const vencidas = await this.prisma.appointment.updateMany({
      where: {
        reembolso: 'REEMBOLSADO',
        plazoReprogramacionHasta: { lt: new Date() },
      },
      data: { reembolso: 'PERDIDO' },
    });
    if (vencidas.count > 0) {
      this.logger.log(
        `${vencidas.count} cita(s) perdieron el reembolso por no reprogramarse dentro de las 24 horas.`,
      );
    }
  }

  // Si el médico se olvida de apretar "Completar" y ya pasó la hora de fin programada de
  // una consulta EN_CURSO, el sistema la cierra solo (como fin real usa la hora programada,
  // ya que no hay forma de saber la hora exacta real) y le avisa — para que no se quede
  // "atendiendo" en el sistema mientras en la práctica ya debería estar con el siguiente
  // paciente.
  @Cron(CronExpression.EVERY_10_MINUTES)
  async completarCitasEnCursoVencidas() {
    const { fecha: hoy, hora: horaActual } = ahoraEnPeru();
    const enCurso = await this.prisma.appointment.findMany({
      where: { estado: 'EN_CURSO' },
      include: { patient: true, doctor: { include: { specialty: true } } },
    });

    for (const cita of enCurso) {
      const fechaCita = cita.fecha.toISOString().split('T')[0];
      const vencida =
        fechaCita < hoy || (fechaCita === hoy && cita.horaFin <= horaActual);
      if (!vencida) continue;

      // appointment.fecha es @db.Date: Prisma la devuelve como medianoche UTC, por eso se
      // combina con setUTCHours (igual que en complete()/checkAppointmentReminders) en vez
      // de setHours, que la desfasaría según el huso horario del servidor.
      const horaAtencionFinReal = new Date(cita.fecha);
      const [h, m] = cita.horaFin.split(':').map(Number);
      horaAtencionFinReal.setUTCHours(h, m, 0, 0);

      const tiempoEsperaMinutosReal = Math.max(
        0,
        Math.round(
          (cita.horaAtencionInicioReal!.getTime() -
            cita.horaLlegadaReal!.getTime()) /
            60000,
        ),
      );

      await this.prisma.$transaction(async (tx) => {
        await tx.appointment.update({
          where: { id: cita.id },
          data: { horaAtencionFinReal, estado: 'COMPLETADA' },
        });
        await tx.waitTimeHistory.create({
          data: {
            appointmentId: cita.id,
            doctorId: cita.doctorId,
            diaSemana: cita.fecha.getUTCDay(),
            franjaHoraria: franjaHorariaFrom(cita.horaInicio),
            tiempoEsperaMinutosReal,
            fechaRegistro: cita.fecha,
          },
        });
      });

      this.eventEmitter.emit('appointment.auto_completed', {
        appointmentId: cita.id,
        doctorId: cita.doctorId,
        patientNombre: `${cita.patient.nombres} ${cita.patient.apellidos}`,
        especialidad: cita.doctor.specialty.nombre,
        fecha: cita.fecha,
        horaInicio: cita.horaInicio,
        horaFin: cita.horaFin,
      } satisfies AppointmentAutoCompletedEvent);

      this.logger.log(
        `Cita ${cita.id} completada automáticamente (venció su horario) y se notificó al médico ${cita.doctorId}.`,
      );
    }
  }

  // Se llama al apretar "Iniciar triaje": guarda la hora de inicio de una, aunque después
  // se cierre el modal sin guardar los signos vitales. A propósito NO toca finTriajeEn acá
  // (a diferencia de upsertTriage) — el fin solo se pone cuando se guardan los datos reales.
  async iniciarTriaje(appointmentId: number) {
    await this.findOne(appointmentId);
    const existing = await this.prisma.triage.findUnique({
      where: { appointmentId },
    });
    // Idempotente: si ya se había marcado un inicio (ej. doble clic, o reabrir el modal
    // sin haber terminado), se conserva el primero — no lo empujamos hacia adelante.
    if (existing?.inicioTriajeEn) return existing;
    return this.prisma.triage.upsert({
      where: { appointmentId },
      create: { appointmentId, inicioTriajeEn: new Date() },
      update: { inicioTriajeEn: new Date() },
    });
  }

  async upsertTriage(appointmentId: number, dto: CreateTriageDto) {
    await this.findOne(appointmentId);
    const existing = await this.prisma.triage.findUnique({
      where: { appointmentId },
    });
    const { inicioTriajeEn: inicioTriajeEnDto, ...datosTriaje } = dto;
    // El inicio queda fijo la primera vez que se marca (o se conserva el que ya había); el
    // fin siempre se pone con la hora del servidor al guardar, para que la duración del
    // triaje no dependa del reloj del navegador.
    const inicioTriajeEn = inicioTriajeEnDto
      ? new Date(inicioTriajeEnDto)
      : (existing?.inicioTriajeEn ?? undefined);
    const finTriajeEn = new Date();
    return this.prisma.triage.upsert({
      where: { appointmentId },
      create: { appointmentId, ...datosTriaje, inicioTriajeEn, finTriajeEn },
      update: { ...datosTriaje, inicioTriajeEn, finTriajeEn },
    });
  }
}

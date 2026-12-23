/**
 * Copias de seguridad diarias: el script scripts/respaldo-diario.sh (cron del
 * servidor) anota cada corrida en la tabla respaldos. Aqui se lee la ultima
 * para avisar en "Sofi te cuenta" (solo al rol TOTAL) si la copia no se hizo
 * o no esta llegando al PC de la oficina.
 */
import type { RowDataPacket } from "mysql2";
import { pool } from "./db";

/** Horas sin una copia buena para avisar (corre cada noche: 30 h da margen). */
export const HORAS_SIN_COPIA = 30;
/** Dias sin que una copia llegue al PC de la oficina para avisar. */
export const DIAS_SIN_ENVIO = 3;

/** Lo que se sabe de las copias. */
export interface EstadoCopias {
  /** Hay al menos una corrida anotada (si no, las copias no estan instaladas aqui). */
  instaladas: boolean;
  /** Ultima copia buena (fecha UTC). */
  ultimaBuena: Date | null;
  /** Ultima copia que llego al PC de la oficina (fecha UTC). */
  ultimaEnviada: Date | null;
  /** Mensaje de la ultima corrida (vacio si salio todo bien). */
  ultimoMensaje: string;
}

/** Aviso para "Sofi te cuenta" (null si todo esta bien). */
export interface AvisoCopias {
  nivel: "urgente" | "atencion";
  texto: string;
  detalle: string;
}

/** Decide si hay que avisar. Sin corridas anotadas no avisa (p. ej. en el equipo de desarrollo). */
export function avisoCopias(e: EstadoCopias, ahora: Date): AvisoCopias | null {
  if (!e.instaladas) return null;
  const horas = (d: Date) => (ahora.getTime() - d.getTime()) / 3_600_000;
  if (!e.ultimaBuena || horas(e.ultimaBuena) > HORAS_SIN_COPIA) {
    return {
      nivel: "urgente",
      texto: "La copia de seguridad diaria no se hizo",
      detalle: (e.ultimoMensaje || "Revisa el cron del servidor (DEPLOY.md, seccion 8).").slice(0, 200),
    };
  }
  if (!e.ultimaEnviada || horas(e.ultimaEnviada) > DIAS_SIN_ENVIO * 24) {
    return {
      nivel: "atencion",
      texto: "Las copias de seguridad no llegan al PC de la oficina",
      detalle: "Se estan guardando en el servidor. Revisa que servidor-lopez este prendido y con Tailscale conectado.",
    };
  }
  return null;
}

/** Lee el estado de las copias de la tabla respaldos. */
export async function estadoCopias(): Promise<EstadoCopias> {
  const [[r]] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n,
            MAX(CASE WHEN ok = 1 THEN fin END) AS ultimaBuena,
            MAX(CASE WHEN enviadoPc = 1 THEN fin END) AS ultimaEnviada,
            (SELECT mensaje FROM respaldos ORDER BY id DESC LIMIT 1) AS ultimoMensaje
       FROM respaldos`,
  );
  return {
    instaladas: Number(r?.n ?? 0) > 0,
    ultimaBuena: r?.ultimaBuena ? new Date(r.ultimaBuena) : null,
    ultimaEnviada: r?.ultimaEnviada ? new Date(r.ultimaEnviada) : null,
    ultimoMensaje: String(r?.ultimoMensaje ?? ""),
  };
}

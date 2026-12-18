import { describe, expect, it } from "vitest";
import { consultaUltima, estadoGps, leerUnidad, rumboDe, sitioCercano } from "./gps";

/** Unidad como la devuelve Satrack (formato real del 18/12/2026, valores de ejemplo). */
const unidad = (extra: Record<string, unknown> = {}) => ({
  serviceCode: "XJB207",
  latitude: 5.1210827,
  longitude: -75.7229385,
  address: "Aut Conexion Pacifico 3",
  town: "Viterbo",
  state: "Caldas",
  direction: "Sur-Occidente",
  generationDateEpochGMT: 1797590009,
  unifiedEventCode: "21",
  description: "Tiempo vehiculo encendido",
  speed: 8,
  odometer: 260542.296875,
  ignition: 1,
  vehicleStatus: "Movimiento",
  locationStatus: "Report",
  samePlaceMinutes: 0,
  ...extra,
});

describe("leerUnidad", () => {
  it("traduce la unidad y toma la fecha en UTC del epoch GMT", () => {
    const l = leerUnidad(unidad())!;
    expect(l.placa).toBe("XJB207");
    expect(l.fechaEvento).toBe("2026-12-18 10:33:29");
    expect(l.encendido).toBe(true);
    expect(l.velocidad).toBe(8);
    expect(l.ciudad).toBe("Viterbo");
  });

  it("quita guiones y espacios de la placa; la unidad de video conserva el sufijo", () => {
    expect(leerUnidad(unidad({ serviceCode: "xjb-207 " }))!.placa).toBe("XJB207");
    expect(leerUnidad(unidad({ serviceCode: "SZX826_VIDEO" }))!.placa).toBe("SZX826_VIDEO");
  });

  it("descarta unidades sin placa, sin coordenadas o sin fecha", () => {
    expect(leerUnidad(unidad({ serviceCode: "" }))).toBeNull();
    expect(leerUnidad(unidad({ latitude: null }))).toBeNull();
    expect(leerUnidad(unidad({ latitude: 0, longitude: 0 }))).toBeNull();
    expect(leerUnidad(unidad({ generationDateEpochGMT: 0 }))).toBeNull();
  });

  it("ignicion desconocida queda en null", () => {
    expect(leerUnidad(unidad({ ignition: null }))!.encendido).toBeNull();
    expect(leerUnidad(unidad({ ignition: 0 }))!.encendido).toBe(false);
  });
});

describe("estadoGps", () => {
  const ahora = new Date("2026-12-18T10:40:00Z");
  const base = { fechaEvento: "2026-12-18 10:33:29", velocidad: 0, encendido: false, estadoUnidad: "Report" };

  it("en movimiento, detenido con el motor encendido o apagado", () => {
    expect(estadoGps({ ...base, velocidad: 60, encendido: true }, ahora)).toBe("MOVIMIENTO");
    expect(estadoGps({ ...base, velocidad: 3, encendido: true }, ahora)).toBe("DETENIDO");
    expect(estadoGps(base, ahora)).toBe("APAGADO");
  });

  it("sin reporte si el ultimo evento tiene mas de 2 horas o la unidad lo dice", () => {
    expect(estadoGps({ ...base, fechaEvento: "2026-12-18 08:39:00" }, ahora)).toBe("SIN_REPORTE");
    expect(estadoGps({ ...base, fechaEvento: "2026-12-18 08:41:00" }, ahora)).toBe("APAGADO");
    expect(estadoGps({ ...base, estadoUnidad: "Sin Reporte" }, ahora)).toBe("SIN_REPORTE");
  });
});

describe("consultaUltima", () => {
  it("lista de placas vacia = toda la flota", () => {
    expect(consultaUltima([])).toMatch(/^\{last\(serviceCodes:\[\]\)\{serviceCode,/);
    expect(consultaUltima(["JTY221"])).toContain('serviceCodes:["JTY221"]');
  });
});

describe("rumboDe", () => {
  it("traduce el sentido de Satrack a grados", () => {
    expect(rumboDe("Norte")).toBe(0);
    expect(rumboDe("Nor-Oriente")).toBe(45);
    expect(rumboDe("Sur-Occidente")).toBe(225);
    expect(rumboDe("Occidente")).toBe(270);
    expect(rumboDe(null)).toBeNull();
    expect(rumboDe("Detenido")).toBeNull();
  });
});

describe("sitioCercano", () => {
  const sitios = [
    { id: 1, nombre: "Planta A", ciudad: "Itagui", latitud: 6.172, longitud: -75.611 },
    { id: 2, nombre: "Bodega B", ciudad: "Itagui", latitud: 6.1725, longitud: -75.6115 },
    { id: 3, nombre: "Lejos", ciudad: "Cali", latitud: 3.45, longitud: -76.53 },
  ];
  it("el mas cercano a menos de 1,5 km", () => {
    expect(sitioCercano([6.1726, -75.6116], sitios, null)).toEqual({ nombre: "Bodega B", metros: 16, papel: null });
    expect(sitioCercano([6.3, -75.6], sitios, null)).toBeNull();
  });
  it("gana el sitio de su viaje y dice si es cargue o descargue", () => {
    expect(sitioCercano([6.1726, -75.6116], sitios, { remitenteId: 1, destinatarioId: 3 })).toMatchObject({ nombre: "Planta A", papel: "CARGUE" });
    expect(sitioCercano([3.4501, -76.5301], sitios, { remitenteId: 1, destinatarioId: 3 })).toMatchObject({ nombre: "Lejos", papel: "DESCARGUE" });
  });
});

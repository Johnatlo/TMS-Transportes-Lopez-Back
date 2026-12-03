import { describe, expect, test } from "vitest";
import { liquidadoPorVehiculo } from "./calculoUtilidades";

describe("liquidado al dueno: solo las liquidaciones registradas", () => {
  const vehiculo = (placa: string) => ({ SZX880: 1, SZX826: 2 })[placa.replace("-", "")];

  test("lo pagado en una liquidacion se reparte entre sus carros segun el saldo de sus viajes", () => {
    const r = liquidadoPorVehiculo(
      [
        {
          pagado: 3_000_000,
          filas: [
            { placa: "SZX-880", saldo: 2_000_000 },
            { placa: "SZX-826", saldo: 1_000_000 },
            { placa: "SZX-880", saldo: 1_000_000 },
          ],
        },
      ],
      vehiculo,
    );
    expect(r.get(1)).toBe(2_250_000);
    expect(r.get(2)).toBe(750_000);
  });

  test("sin liquidaciones (o sin pago) no hay liquidado", () => {
    expect(liquidadoPorVehiculo([], vehiculo).size).toBe(0);
    expect(liquidadoPorVehiculo([{ pagado: 0, filas: [{ placa: "SZX-880", saldo: 5 }] }], vehiculo).size).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { bytes } from "./push";
import { pushMessage } from "./pushMessage";

describe("pushMessage", () => {
  it("says what the bell says", () => {
    const notice = { id: 7, kind: "download_done", title: "The Bear", data: { count: 8 } };
    expect(pushMessage({ language: "es", notice })).toEqual({ title: "The Bear", body: "8 descargas terminadas", tag: "notice-7", id: 7 });
    const failed = { id: 8, kind: "download_failed", title: "Dune", data: { error: "Sin espacio" } };
    expect(pushMessage({ language: "es", notice: failed }).body).toBe("Una descarga ha fallado\nSin espacio");
    expect(pushMessage({ language: "en", notice }).body).toBe("8 downloads finished");
  });

  it("always has something to show", () => {
    expect(pushMessage({ language: "es", count: 5 }).body).toBe("Tienes 5 avisos nuevos");
    expect(pushMessage({ language: "es", welcome: true }).title).toBe("Notificaciones activadas");
    expect(pushMessage(null).body).toBe("Tienes avisos nuevos");
  });
});

it("reads the key as the browser wants it", () => {
  expect([...bytes("-_8B")]).toEqual([251, 255, 1]);
});

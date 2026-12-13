import type { Ajv2020 } from "ajv/dist/2020.js";

/**
 * Ajv's 2020 class, loaded when first needed rather than with the runtime. Node gives the module's `Ajv2020` as a named
 * export; a bundle gives the CommonJS module as its `default`, with `Ajv2020` on it.
 *
 * @throws Error where the module holds the class in neither place.
 */
export async function ajvClass(): Promise<typeof Ajv2020> {
  const loaded: {
    Ajv2020?: typeof Ajv2020;
    default?: { Ajv2020?: typeof Ajv2020 };
  } = await import("ajv/dist/2020.js");
  const found = loaded.Ajv2020 ?? loaded.default?.Ajv2020;
  if (found === undefined)
    throw new Error(
      "ajv/dist/2020.js holds no Ajv2020 as a named export or on its default",
    );
  return found;
}

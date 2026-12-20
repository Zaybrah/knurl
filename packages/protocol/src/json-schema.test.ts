import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ClientMessageSchema, PROTOCOL_VERSION, ServerMessageSchema } from "./schemas";

/**
 * The published JSON Schemas (schema/*.json) are generated from the zod schemas. This test fails when they
 * drift; `pnpm --filter @knurl/protocol schema` writes them again.
 */
function jsonSchema(schema: z.ZodType, io: "input" | "output", title: string, file: string) {
  return {
    $id: `https://github.com/Zaybrah/knurl/blob/main/packages/protocol/schema/${file}`,
    title,
    description: `Knurl event protocol ${PROTOCOL_VERSION}. Generated from packages/protocol/src/schemas.ts; see docs/protocol.md.`,
    ...z.toJSONSchema(schema, { io, target: "draft-2020-12", unrepresentable: "any" }),
  };
}

const files = [
  // What a client may send: defaults are optional, as the server fills them in.
  [
    "client-message.schema.json",
    jsonSchema(ClientMessageSchema, "input", "Knurl client message", "client-message.schema.json"),
  ],
  // What the server sends.
  [
    "server-message.schema.json",
    jsonSchema(ServerMessageSchema, "output", "Knurl server message", "server-message.schema.json"),
  ],
] as const;

describe("published JSON Schemas", () => {
  for (const [file, schema] of files) {
    it(`schema/${file} matches the zod schemas`, async () => {
      await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot(`../schema/${file}`);
    });
  }
});
